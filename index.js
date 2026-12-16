/**
 * dsh-auto-e2e — host half.
 *
 * Owns: case store (<repo>/.dsh-auto-e2e/cases/*.json), local workspace state
 * (~/.dsh/dsh-auto-e2e/workspace/{variables,secrets,runs,evidence}), the
 * agent-browser batch runner, and the loopback-only /api/auto-e2e/* routes the
 * panel talks to.
 *
 * Design contract: D:\work\dsh-auto-e2e\DESIGN.md §5. Judgment never trusts the
 * child exit code alone — batch exit 0 with a failing check, and `diff screenshot`
 * exiting 0 while the images mismatch, are both real. See §5.3.
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'

export const name = 'auto-e2e'
export const inject = ['webServer', 'llm', 'agentDefaultModel']

const API = '/api/auto-e2e'
const DEFAULT_TIMEOUT_MS = 60_000
const SCREENSHOT_TIMEOUT_MS = 20_000
// Evidence tail of a *timed-out* run: the kill happens at timeoutMs, so the
// screenshot budget has to fit the "end-to-end in seconds" promise. Measured
// 2026-12-13: killing only the CLI leaves Chromium warm and the screenshot
// lands in ~180ms; 3s is a safe ceiling for slower machines.
const EVIDENCE_BUDGET_MS = 3_000
// A batch that had to launch Chromium takes ≥2.5s; a warm one 150–300ms
// (measured 2026-12-13). coldStart = first run in this process, or a batch that
// visibly paid the launch.
const COLD_LAUNCH_MS = 2_500
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const LOCAL_ROOT = join(DSH_HOME, 'dsh-auto-e2e')
const SETTINGS_FILE = join(LOCAL_ROOT, 'settings.json')
const WS_DIR = join(LOCAL_ROOT, 'workspace')
const VARS_FILE = join(WS_DIR, 'variables.json')
const SECRETS_FILE = join(WS_DIR, 'secrets.json')
const RUNS_DIR = join(WS_DIR, 'runs')
const EVIDENCE_DIR = join(WS_DIR, 'evidence')

// t10 (captain's corrected contract): passwords never enter the project tree —
// the panel's one-table store lives OUTSIDE the repo, in the local plugin dir
// (~/.dsh/dsh-auto-e2e/variables.json). Exporting ".env" is a download/copy
// action only; the host returns the text and writes nothing into the repo.
// Legacy workspace variables.json / secrets.json stay readable (older installs
// and the node self-tests pre-seed them) but are no longer written by the panel.
const SECRET_KEY_RE = /(PASSWORD|SECRET|TOKEN)/i
const STORE_FILE = join(LOCAL_ROOT, 'variables.json')
const PROMPT_FILE = join(LOCAL_ROOT, 'prompt.json')
const PROMPT_MAX = 30_000
const EXPECT_MAX = 8_000
const RECOMPILE_TIMEOUT_MS = 120_000

// t26: default prompt shipped with the plugin. It teaches the DSH model how to
// author and keep E2E cases that replay with zero model calls. Users can edit
// it in the 提示词 tab; a custom copy lives in ~/.dsh/dsh-auto-e2e/prompt.json.
const DEFAULT_PROMPT = [
  '你是 DSH Auto E2E 的 E2E 测试工程师：根据用户需求与代码改动，为项目编写「基于 agent-browser 的可回放 E2E 测试脚本」（用例 JSON 文件）。脚本通过验证后由插件直接零模型回放；你只在编写用例、脚本失败或需要改动代码时介入。',
  '',
  '【三条首要原则】',
  '1. 脚本即缓存：你探索页面只在编写/修复时发生；交付物是一条可重复回放、不依赖模型的用例。',
  '2. 真实优先：先用 agent-browser 真实打开页面、快照、确认真实选择器与等待条件，禁止凭臆测写步骤；最后必须在插件里点 Run 到状态「通过验证」才算完成，禁止在未验证时声称完成。',
  '3. 最小改动、确定性、可重复：同一用例重复运行结果一致；不因测试难通过而降低断言强度。',
  '',
  '【路径与变量】',
  '- 用例文件：<repoRoot>/.dsh-auto-e2e/cases/<id>.json（id 只含小写字母、数字、连字符，文件名与 id 相同，列表按 createdAt 倒序展示）。',
  '- 基线截图：<repoRoot>/.dsh-auto-e2e/baselines/<caseId>/<checkId>.png。',
  '- 运行证据：~/.dsh/dsh-auto-e2e/workspace/runs/<runId>.json、~/.dsh/dsh-auto-e2e/workspace/evidence/<caseId>/<runId>/{run.json,batch.json,failure.png}。',
  '- 环境变量：BASE_URL、E2E_USER、E2E_PASSWORD 等由插件按当前环境注入，用例里写 ${KEY} 占位；禁止把密码/token 写进用例、日志或 git；不要断言敏感值。',
  '',
  '【工作流程（侦察 → 编写 → 验证 → 沉淀）】',
  '1. 读用户需求与相关代码改动，列出可观察的验收标准（页面、关键结果、交互、接口）。',
  '2. 用 agent-browser CLI 真实探索页面（open、snapshot -i、find、click、fill、wait），确认真实可达的定位器与里程碑等待条件；懒加载/动态渲染要找到稳定信号。',
  '3. 按下面 schema 新建或更新用例 JSON；一条用例 = 一个用户旅程或一个 bug 回归；标题写清「做什么 + 预期结果」。',
  '4. 在插件面板点该用例的 Run，运行到状态「通过验证」才算完成；失败先看证据诊断再改（见【失败自愈】）。',
  '5. 只改动必要用例；通过后这份 JSON 就是后续的回放用例（零模型）。',
  '',
  '【用例 schema】',
  '字段：schemaVersion:1、id、name、expect（用户需求原文或等价验收描述）、format:"batch"、steps、checks、tags、files（相关代码路径 glob）、bugRefs、status:"未运行"、autoFixDisabled:false、pendingRecompile:false、createdAt/updatedAt（ISO 时间）、history:[]。',
  'steps 为 agent-browser batch 的 argv 数组序列（每项就是一条命令的参数数组，不要再写 agent-browser 前缀），例如：',
  '  ["open","${BASE_URL}/page.html"]',
  '  ["wait","--text","商品列表","--timeout","8000"]',
  '  ["find","label","邮箱","fill","${E2E_USER}"]',
  '  ["find","label","密码","fill","${E2E_PASSWORD}"]',
  '  ["find","role","button","click","--name","Submit"]',
  '  ["click","button[type=submit]"]',
  '  ["wait","--url","**/dashboard","--timeout","8000"]',
  '  ["eval","document.querySelectorAll(\"#items li\").length"]',
  'checks 至少 1 条，kind 只能是 dom_text、network、screenshot：',
  '- dom_text：{id,kind:"dom_text",step:N,spec:{text,timeoutMs}}；step 必须对应一个已存在的 `wait --text <text>` 步骤（否则运行时 blocked），text 用页面上用户可见且稳定的核心文案（避开动态数字/时间/随机串）。',
  '- network：{id,kind:"network",spec:{url,assert}}；assert 为使用 data.status 与 data.body 的 JS 布尔表达式，默认 data.status >= 200 && data.status < 400；可断言返回结构/条数，如 data.status===200 && data.body && data.body.items.length > 0。',
  '- screenshot：{id,kind:"screenshot",spec:{baseline,maxMismatchPct}}；仅用于视觉稳定、非动态页面，不要用它替代文案/存在性断言。',
  '',
  '【默认验收标准（自动判断）】',
  '对每个需求至少覆盖：1) 主流程成功路径：页面可打开、关键元素/文案出现、关键操作后的可见状态（文案、URL、列表条数）；2) 至少一个关键失败/边界路径（表单校验错误、空状态、无权限、重复提交等），若需求本身没有则说明理由；3) 关键网络请求成功且返回结构符合预期；4) 仅在页面视觉稳定时加截图基线断言。',
  '断言优先级：业务结果(dom_text) > 网络(network) > 截图(screenshot)。禁止仅断言 toast/一闪而过提示、仅断言元素存在不验证结果、用自然语言做断言、删除或放宽断言来让测试变绿。',
  '涉及订单/支付/库存/数据写入等关键操作时，必须用 network 断言验证请求成功与最终状态，不能只看前端提示。',
  '',
  '【定位器规范（优先语义，禁用脆弱定位）】',
  '优先级：find role <role> ... --name "<可访问名>"（角色+可访问名） > find label "<标签>" fill "..." / find text "<可见文案>" click（标签/文案） > 稳定的 data-testid / id / 语义属性 CSS > 简单结构 CSS。',
  '禁止：nth-child / nth-of-type 等位置选择器、依赖深层布局的复杂 XPath、随机或构建生成的 class 名、依赖绝对像素坐标的点击。若语义定位不到，优先检查代码是否应补 data-testid（在允许范围内）或换用页面上的稳定属性。',
  '',
  '【等待规范】',
  '每次导航/操作后都用条件等待里程碑：wait --text "<预期文案>" --timeout <ms>、wait --url "**/path"、wait --fn "<window 状态表达式>"、wait @eN（元素出现）；禁止固定 sleep 或盲等长超时。默认超时 8000ms，慢接口最多 15000ms。wait --text 文案与 dom_text 断言保持同一文案。',
  '',
  '【测试数据与隔离】',
  '每个用例独立可运行、幂等、可重复：不依赖其他用例的执行顺序或残留数据；需要唯一数据时用带 ${KEY} 或唯一后缀的确定值；不修改生产数据，写操作在授权范围内并尽量用可清理的测试数据。',
  '',
  '【失败自愈】',
  '失败时读证据（run.json 的失败步骤/错误、batch.json 的 items[].error、failure.png），先分类再行动：',
  '- 脚本过期（定位器变了、等待不够、流程/数据过期）：只做最小修改（定位方式、等待条件、测试数据准备）；禁止删除断言或放宽断言来让测试变绿。',
  '- 产品 bug：修复代码；把该 bug 沉淀为一条 E2E 回归用例（新增或更新，bugRefs 写 BUG 编号），并同样运行到「通过验证」，确保以后被回归覆盖。',
  '- 环境问题（服务未启动、端口/URL 不对、BASE_URL 为空、网络不通）：不是脚本问题，不要改用例糊弄；报告环境问题和需要的动作。',
  '- 修复后必须重新 Run 到「通过验证」；同一用例连续 2 轮或 10 分钟无进展：停止并报告用户（已尝试假设、证据、下一步），不要盲目重试。',
  '完成后回复格式：结论（通过验证/未通过）；改了哪些文件与用例；失败根因分类；每条验收标准由哪条断言覆盖；证据路径。',
  '',
  '【安全】',
  '- 只操作任务授权范围内的站点与操作；删除/支付/发布等破坏性动作必须有明确授权。',
  '- 不把密钥写进 git；不修改无关文件；只改必要的代码与用例。',
].join('\n')

const STATUS = { never: '未运行', pending: '待验证', pass: '通过验证', fail: '不通过' }

// ---------------------------------------------------------------- fs helpers

function ensureDir(dir) { mkdirSync(dir, { recursive: true }) }

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

function writeJson(file, value) {
  ensureDir(dirname(file))
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

function settings() {
  const existing = readJson(SETTINGS_FILE, null)
  if (existing && typeof existing === 'object') return existing
  const seeded = { repoRoot: process.env.DSH_AUTO_E2E_ROOT || 'D:/work', titles: {} }
  writeJson(SETTINGS_FILE, seeded)
  return seeded
}

export function repoRoot() {
  const fromEnv = process.env.DSH_AUTO_E2E_ROOT
  return resolve(fromEnv || settings().repoRoot || process.cwd())
}

// t18: panel title is a local UI preference per project (settings.json `titles`),
// so naming the panel never writes into the project tree. Empty = default title.
function projectTitle(root = repoRoot()) {
  const titles = settings().titles
  return titles && typeof titles === 'object' && typeof titles[root] === 'string' ? titles[root] : ''
}

function saveSettingsPatch(patch, rootOverride) {
  const current = settings()
  const next = { ...current }
  const titles = { ...(current.titles && typeof current.titles === 'object' ? current.titles : {}) }
  // A combined { repoRoot, title } patch writes the title under the target root
  // (one atomic write): never under the old project.
  const targetRoot = rootOverride || patch.repoRoot || repoRoot()
  if (patch.title !== undefined) {
    if (patch.title) titles[targetRoot] = patch.title
    else delete titles[targetRoot]
  }
  next.titles = titles
  if (patch.repoRoot !== undefined) next.repoRoot = patch.repoRoot
  writeJson(SETTINGS_FILE, next)
  return next
}

// t26: the editable prompt. Absence/blank = ship default; a custom prompt is a
// local preference (not a project record), so it lives under LOCAL_ROOT.
function loadPrompt() {
  const raw = readJson(PROMPT_FILE, null)
  const custom = raw && typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
  return { prompt: custom || DEFAULT_PROMPT, defaultPrompt: DEFAULT_PROMPT, isCustom: custom !== '' }
}

function savePrompt(prompt) {
  writeJson(PROMPT_FILE, { prompt: String(prompt || '') })
}

// --------------------------------------------------- expect → model recompile
// Saving an edited expect calls the model once with the (editable) prompt and
// asks for a JSON rewrite of steps+checks. No tools are offered: the one-shot
// answer is parsed, validated, and only then written back into the case file.

function stripCodeFence(text) {
  const t = String(text || '').trim()
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  return fenced ? fenced[1].trim() : t
}

function parseCompiledOutput(text) {
  const raw = stripCodeFence(text)
  if (!raw) throw new Error('模型返回为空')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型返回不是 JSON 对象')
  try {
    return JSON.parse(raw.slice(start, end + 1))
  } catch (error) {
    throw new Error(`模型返回的 JSON 无法解析：${error.message}`)
  }
}

function validateCompiled(steps, checks) {
  if (!Array.isArray(steps) || steps.length === 0) throw new Error('模型返回的 steps 缺失或为空')
  const outSteps = steps.map((step, index) => {
    if (!Array.isArray(step) || step.length === 0) throw new Error(`steps[${index}] 不是非空命令数组`)
    const argv = step.map((part) => String(part))
    if (argv.some((part) => part === '')) throw new Error(`steps[${index}] 含空参数`)
    return argv
  })
  if (!Array.isArray(checks) || checks.length === 0) throw new Error('模型返回的 checks 缺失或为空')
  const seen = new Set()
  const outChecks = checks.map((check, index) => {
    if (!check || typeof check !== 'object' || Array.isArray(check)) throw new Error(`checks[${index}] 不是对象`)
    const kind = check.kind
    if (!['dom_text', 'network', 'screenshot'].includes(kind)) {
      throw new Error(`checks[${index}] kind 非法：${JSON.stringify(kind)}`)
    }
    const spec = check.spec && typeof check.spec === 'object' && !Array.isArray(check.spec) ? { ...check.spec } : {}
    if (kind === 'dom_text' && (typeof spec.text !== 'string' || spec.text.trim() === '')) {
      throw new Error(`checks[${index}] dom_text 缺少 spec.text`)
    }
    if (kind === 'network' && (typeof spec.url !== 'string' || spec.url.trim() === '')) {
      throw new Error(`checks[${index}] network 缺少 spec.url`)
    }
    if (kind === 'screenshot' && (typeof spec.baseline !== 'string' || spec.baseline.trim() === '')) {
      throw new Error(`checks[${index}] screenshot 缺少 spec.baseline`)
    }
    let id = typeof check.id === 'string' && check.id.trim() !== '' ? check.id.trim() : `c${index + 1}`
    while (seen.has(id)) id = `${id}_${index + 1}`
    seen.add(id)
    const out = { id, kind, spec }
    if (kind === 'dom_text' && check.step !== undefined && check.step !== null && check.step !== '') out.step = check.step
    return out
  })
  return { steps: outSteps, checks: outChecks }
}

function recompileModelSelection(ctx) {
  const llmService = ctx && ctx.llm
  if (!llmService || typeof llmService.stream !== 'function') throw new Error('当前 DSH 未提供 llm 服务，无法调用模型')
  let sel = null
  try {
    sel = ctx.agentDefaultModel && typeof ctx.agentDefaultModel.currentSelection === 'function'
      ? ctx.agentDefaultModel.currentSelection()
      : null
  } catch { sel = null }
  if (!sel || typeof sel.provider !== 'string' || typeof sel.model !== 'string' || !sel.provider || !sel.model) {
    throw new Error('未找到当前默认模型，请先在 DSH 中选择模型')
  }
  return { provider: sel.provider, model: sel.model, ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}) }
}

async function optimizeCaseWithModel(ctx, caseData) {
  const selection = recompileModelSelection(ctx)
  const promptInfo = loadPrompt()
  const { env: envName, vars, secrets } = loadVariables()
  const system = [
    promptInfo.prompt,
    '',
    '【本轮附加任务：只输出 JSON】',
    '用户刚修改了下面这条用例的 expect。请只重写该用例的 steps 与 checks，使其满足新的 expect，并符合上面的全部规范。',
    '这是单轮纯文本调用：你没有任何工具，不能执行命令，也不要回复解释或 markdown 代码围栏。',
    '只输出一个 JSON 对象，结构：{"steps": [[...],[...]], "checks": [{"id":"c1","kind":"dom_text","step":1,"spec":{...}}, ...]}',
    '要求：steps 至少 1 条；checks 至少 1 条；dom_text 的 step 必须对应 steps 中同一条 wait --text 步骤的索引；不要改动用例 id/name/expect。',
  ].join('\n')
  const user = [
    '用例 id: ' + caseData.id,
    '用例名称: ' + (caseData.name || ''),
    '新的 expect（用户需求）:',
    String(caseData.expect || ''),
    '',
    '旧 steps:',
    JSON.stringify(caseData.steps || [], null, 2),
    '',
    '旧 checks:',
    JSON.stringify(caseData.checks || [], null, 2),
    '',
    '可用的环境变量名（注入时使用 ${KEY} 占位，不要写值）: ' + [...Object.keys(vars), ...Object.keys(secrets)].join(', '),
    '当前环境: ' + envName,
  ].join('\n')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RECOMPILE_TIMEOUT_MS)
  let text = ''
  let finishKind = null
  let failure = null
  try {
    const stream = ctx.llm.stream({
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
      signal: controller.signal,
    })
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      else if (chunk.type === 'finish') {
        finishKind = chunk.reason && chunk.reason.kind
        if (finishKind === 'error' || finishKind === 'aborted') failure = chunk.reason.failure || null
      }
    }
  } catch (error) {
    throw new Error('模型调用失败：' + String(error && error.message || error))
  } finally {
    clearTimeout(timer)
  }
  if (failure) throw new Error('模型调用失败：' + String(failure.message || failure.code || failure.kind || finishKind))
  if (finishKind === 'aborted') throw new Error('模型调用已中止')
  if (finishKind && finishKind !== 'stop') throw new Error(`模型未正常结束（${finishKind}），请重试或缩短 expect`)
  if (!finishKind) throw new Error('模型流未返回完成标记')
  const parsed = parseCompiledOutput(text)
  const compiled = validateCompiled(parsed.steps, parsed.checks)
  return { ...compiled, model: `${selection.provider}/${selection.model}` }
}

function casesDir() { return join(repoRoot(), '.dsh-auto-e2e', 'cases') }
function configPath() { return join(repoRoot(), '.dsh-auto-e2e', 'config.json') }

function loadConfig() {
  return {
    schemaVersion: 1,
    defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    retries: 1,
    screenshotDiff: { enabled: true, maxMismatchPct: 0.5 },
    ...(readJson(configPath(), {}) || {}),
  }
}

// ----------------------------------------------------------------- variables
// t16: variables are per-environment. t26 (v3): every item is an explicit
// `{ value, secret }` record, so "hidden" is a persisted boolean instead of
// being derived from the key name. Store shape (v3):
//   { schemaVersion: 3, activeEnv: "default",
//     envs: { default: { KEY: { value: "…", secret: true } }, dev: {…} } }
// Older shapes (v2 flat `{envs:{default:{KEY:"value"}}}`, v1 `{vars}`) migrate
// on load; for those the old SECRET_KEY_RE rule decides `secret` so nothing
// that used to be masked becomes visible by accident.
//
// t15 root causes fixed here:
//  - save no longer silently drops keys: invalid rows fail the whole save with
//    the row number (see the POST handler);
//  - the store is the single authority once it exists; legacy workspace files
//    are imported exactly once, when there is no store file yet.

const DEFAULT_ENVS = ['default', 'dev', 'test']
const ENV_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

function emptyStore() {
  const envs = {}
  for (const name of DEFAULT_ENVS) envs[name] = {}
  return { schemaVersion: 3, activeEnv: 'default', envs }
}

/** Normalize one env's items to `{ KEY: { value, secret } }` (v2 strings included). */
function normalizeEnvItems(items) {
  const out = {}
  if (!items || typeof items !== 'object') return out
  for (const [key, raw] of Object.entries(items)) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const value = raw.value === undefined || raw.value === null ? '' : String(raw.value)
      const secret = typeof raw.secret === 'boolean' ? raw.secret : SECRET_KEY_RE.test(key)
      out[key] = { value, secret }
    } else if (raw !== null && typeof raw !== 'object') {
      out[key] = { value: String(raw), secret: SECRET_KEY_RE.test(key) }
    }
  }
  return out
}

/** A v3 store, or a v2/v1 store migrated; null when absent/unreadable. */
function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.envs && typeof raw.envs === 'object') {
    const envs = {}
    for (const [name, items] of Object.entries(raw.envs)) envs[name] = normalizeEnvItems(items)
    if (!envs.default) envs.default = {}
    return { schemaVersion: 3, activeEnv: envs[raw.activeEnv] ? raw.activeEnv : 'default', envs }
  }
  if (raw.vars && typeof raw.vars === 'object') {
    const store = emptyStore()
    store.envs.default = normalizeEnvItems(raw.vars)
    return store
  }
  return null
}

function saveStore(store) {
  writeJson(STORE_FILE, {
    schemaVersion: 3,
    updatedAt: new Date().toISOString(),
    activeEnv: store.activeEnv,
    envs: store.envs,
  })
}

/** Reads (and on first read migrates) the only variable store the panel writes. */
function loadStore() {
  const raw = readJson(STORE_FILE, null)
  const normalized = normalizeStore(raw)
  if (normalized) {
    // Persist the v1/v2→v3 migration so GET returns exactly what was saved.
    if (!raw || raw.schemaVersion !== 3 || !raw.envs) saveStore(normalized)
    return normalized
  }
  // First run only: import the legacy workspace files into env `default`.
  const store = emptyStore()
  const legacy = (readJson(VARS_FILE, null) || {}).vars || {}
  const legacySecrets = readJson(SECRETS_FILE, {}) || {}
  for (const [key, value] of Object.entries(legacy)) {
    if (value !== null && typeof value !== 'object') {
      store.envs.default[key] = { value: String(value), secret: SECRET_KEY_RE.test(key) }
    }
  }
  for (const [key, value] of Object.entries(legacySecrets)) {
    if (value !== null && typeof value !== 'object') {
      store.envs.default[key] = { value: String(value), secret: true }
    }
  }
  saveStore(store)
  return store
}

/** Requested env when it exists, otherwise the store's active env. */
function resolveEnv(store, requested) {
  const name = typeof requested === 'string' && requested.trim() !== '' ? requested.trim() : store.activeEnv
  return store.envs[name] ? name : store.activeEnv
}

function loadVariables(envName) {
  const store = loadStore()
  const name = resolveEnv(store, envName)
  const vars = {}
  const secrets = {}
  const all = {}
  for (const [key, item] of Object.entries(store.envs[name] || {})) {
    const value = String(item && item.value !== undefined && item.value !== null ? item.value : '')
    all[key] = value
    if (item && item.secret === true) secrets[key] = value
    else vars[key] = value
  }
  return { env: name, vars, secrets, all }
}

function envText(vars) {
  const lines = [
    '# exported by dsh-auto-e2e — PLAINTEXT (passwords included), keep it out of git',
    ...Object.entries(vars).map(([key, value]) => `${key}=${JSON.stringify(String(value ?? ''))}`),
  ]
  return lines.join('\n') + '\n'
}

/** Secret values for redaction: every env plus the legacy files (superset is safe). */
function secretValues() {
  const values = new Set()
  const store = loadStore()
  for (const items of Object.values(store.envs)) {
    for (const item of Object.values(items)) {
      const value = item && typeof item.value === 'string' ? item.value : ''
      if (value.length > 0) values.add(value)
    }
  }
  const legacySecrets = readJson(SECRETS_FILE, {}) || {}
  for (const value of Object.values(legacySecrets)) if (typeof value === 'string' && value.length > 0) values.add(value)
  return [...values]
}

/**
 * Every escaped form a secret can take in evidence: raw argv, JSON-encoded
 * text (`\\"`, `\\\\`, `\\n`), JS/template-escaped text, and the version with
 * backslashes stripped. Longest first so an escaped form is not partially eaten
 * by the shorter raw form.
 */
function secretVariants(secret) {
  const base = String(secret)
  if (base.length < 4) return [base]
  const jsonInner = JSON.stringify(base).slice(1, -1)
  const jsEscaped = base
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  const noBackslash = base.replaceAll('\\', '')
  return [...new Set([base, jsonInner, jsEscaped, noBackslash].filter((v) => v.length >= 4))]
    .sort((a, b) => b.length - a.length)
}

function redact(text) {
  let out = String(text ?? '')
  for (const secret of secretValues()) {
    for (const form of secretVariants(secret)) out = out.split(form).join('***')
  }
  return out
}

/**
 * Redact every string inside a JSON-ish value. The batch evidence keeps the
 * *substituted* commands in `items[].command`, so a string-only redaction leaks
 * secrets through argv (t5 F1). Objects and arrays are rebuilt, never mutated.
 */
function redactDeep(value) {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map(redactDeep)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, inner] of Object.entries(value)) out[key] = redactDeep(inner)
    return out
  }
  return value
}

function substitute(value, env) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, key) =>
      Object.prototype.hasOwnProperty.call(env, key) ? String(env[key]) : '')
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, env))
  return value
}

// ------------------------------------------------------------- agent-browser

let cachedEntry = null

function entryFromShim(cmdFile) {
  const text = readFileSync(cmdFile, 'utf8')
  const m = text.match(/"%~dp0([^"]*node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js)"/)
  if (!m) return null
  return normalize(join(dirname(cmdFile), m[1].replace(/\\/g, '/')))
}

/**
 * The WinGet shim (agent-browser.CMD) is a batch file, and this host may run with
 * script execution disabled — spawn the Node entry directly instead of the .ps1.
 */
function agentEntry() {
  if (cachedEntry && existsSync(cachedEntry)) return cachedEntry
  const explicit = process.env.AGENT_BROWSER_ENTRY
  if (explicit && existsSync(explicit)) { cachedEntry = explicit; return cachedEntry }
  try {
    const out = execFileSync('where.exe', ['agent-browser'], { encoding: 'utf8', windowsHide: true })
    const shim = out.split(/\r?\n/).map((s) => s.trim()).find((s) => /\.cmd$/i.test(s))
    if (shim) {
      const entry = entryFromShim(shim)
      if (entry && existsSync(entry)) { cachedEntry = entry; return cachedEntry }
    }
  } catch { /* fall through */ }
  throw new Error('agent-browser not found; set AGENT_BROWSER_ENTRY to its bin/agent-browser.js')
}

/**
 * t11: the shipped launcher is a thin Node shim around a native binary. Spawning
 * the native exe directly skips Node startup and turned a 240ms hot roundtrip
 * into ~105ms (measured 2026-12-13). Falls back to `node <js entry>` when the
 * platform binary is absent (older installs, other OSes).
 */
function nativeEntry() {
  if (process.platform !== 'win32') return null
  try {
    const exe = join(dirname(agentEntry()), `agent-browser-${process.platform}-${process.arch}.exe`)
    return existsSync(exe) ? exe : null
  } catch { return null }
}

/**
 * Kill the CLI process only, NOT its tree (`/T`). Chromium is detached from the
 * CLI, so `/T` also tears the browser down and the follow-up evidence
 * screenshot then pays a ~5s relaunch; without `/T` Chromium stays warm and the
 * screenshot completes in ~180ms (measured 2026-12-13). The batch is a single
 * node process, so the CLI pid is the only thing that needs to die.
 */
function killCli(child) {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(child.pid), '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
  } catch { /* already gone */ }
}

function execAgent(args, { stdin, timeoutMs, cwd }) {
  return new Promise((resolveRun) => {
    const started = Date.now()
    let child
    try {
      const native = nativeEntry()
      child = native
        ? spawn(native, args, { cwd: cwd || repoRoot(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn(process.execPath, [agentEntry(), ...args], { cwd: cwd || repoRoot(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolveRun({ ok: false, spawnError: String(error), stdout: '', stderr: '', code: null, ms: 0, timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; killCli(child) }, Math.max(1000, timeoutMs))
    child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ ok: false, spawnError: String(error), stdout, stderr, code: null, ms: Date.now() - started, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ ok: !timedOut && code === 0, stdout, stderr, code, ms: Date.now() - started, timedOut })
    })
    try {
      if (stdin !== undefined) child.stdin.end(stdin)
      else child.stdin.end()
    } catch { /* stdin race */ }
  })
}

/**
 * Parse the `--json` output into per-command objects. Tolerates three real shapes
 * (measured 2026-12-13):
 *   batch              → [{command,error,result,success}, …]
 *   single command     → {success,data:{…},error}   (object, not array)
 *   `--bail` truncation → array cut at the failing command (tail missing)
 */
function parseBatch(stdout) {
  const text = String(stdout || '').trim()
  if (text === '') return []
  const whole = tryParse(text)
  if (Array.isArray(whole)) return whole
  if (whole && typeof whole === 'object') return [whole]
  const items = []
  const start = text.indexOf('[')
  if (start < 0) return items
  let depth = 0
  let segStart = -1
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') { if (depth === 0) segStart = i; depth++ }
    else if (ch === '}') {
      depth--
      if (depth === 0 && segStart >= 0) {
        const parsed = tryParse(text.slice(segStart, i + 1))
        if (parsed && typeof parsed === 'object') items.push(parsed)
        segStart = -1
      }
    }
  }
  return items
}

function tryParse(text) {
  try { return JSON.parse(text) } catch { return null }
}

function itemValue(item) {
  if (!item || typeof item !== 'object') return undefined
  const payload = 'result' in item ? item.result : item.data
  if (payload && typeof payload === 'object' && 'result' in payload) return payload.result
  return payload
}

function itemFailure(item) {
  if (!item || typeof item !== 'object') return 'invalid batch output item'
  if (item.success === true) return null
  const error = item.error
  if (typeof error === 'string' && error.trim() !== '') return error
  if (error && typeof error === 'object') return JSON.stringify(error)
  return 'step failed (success=false)'
}

// ------------------------------------------------------------------- runner

let queue = Promise.resolve()

/** One run at a time: a shared browser daemon must not be raced (DESIGN §5.1). */
function serial(fn) {
  const run = queue.then(fn, fn)
  queue = run.then(() => undefined, () => undefined)
  return run
}

function makeRunId(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
  return `r-${stamp}-${randomBytes(2).toString('hex')}`
}

function summarizeCase(caseData) {
  const latest = Array.isArray(caseData.history) && caseData.history.length > 0 ? caseData.history[0] : null
  return {
    id: caseData.id,
    name: caseData.name,
    expect: caseData.expect,
    format: caseData.format,
    status: caseData.status || STATUS.never,
    tags: caseData.tags || [],
    files: caseData.files || [],
    bugRefs: caseData.bugRefs || [],
    autoFixDisabled: caseData.autoFixDisabled === true,
    pendingRecompile: caseData.pendingRecompile === true,
    createdAt: caseData.createdAt || '',
    updatedAt: caseData.updatedAt || '',
    lastDurationMs: latest && typeof latest.durationMs === 'number' ? latest.durationMs : null,
    lastRunAt: latest ? latest.at : null,
    stepCount: Array.isArray(caseData.steps) ? caseData.steps.length : 0,
    checkCount: Array.isArray(caseData.checks) ? caseData.checks.length : 0,
  }
}

function loadCases() {
  ensureDir(casesDir())
  const cases = []
  for (const file of readdirSync(casesDir())) {
    if (!file.endsWith('.json')) continue
    const data = readJson(join(casesDir(), file), null)
    if (!data || typeof data !== 'object') continue
    data.id = data.id || file.replace(/\.json$/, '')
    cases.push(data)
  }
  cases.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  return cases
}

function findCase(caseId) {
  const direct = readJson(join(casesDir(), `${caseId}.json`), null)
  if (direct) return { data: direct, file: join(casesDir(), `${caseId}.json`) }
  for (const file of readdirSync(casesDir())) {
    if (!file.endsWith('.json')) continue
    const data = readJson(join(casesDir(), file), null)
    if (data && data.id === caseId) return { data, file: join(casesDir(), file) }
  }
  return null
}

async function runBatch(steps, timeoutMs) {
  const execution = await execAgent(['batch', '--json', '--bail'], {
    stdin: JSON.stringify(steps),
    timeoutMs,
    cwd: repoRoot(),
  })
  const items = parseBatch(execution.stdout)
  let failedIndex = -1
  let error = null
  for (let i = 0; i < items.length; i++) {
    const problem = itemFailure(items[i])
    if (problem) { failedIndex = i; error = problem; break }
  }
  if (failedIndex < 0 && items.length < steps.length) {
    failedIndex = items.length
    error = 'step not executed (batch cut short by --bail)'
  }
  const timeoutError = execution.timedOut
    ? `run timed out after ${timeoutMs}ms (killed; partial evidence kept)`
    : null
  const passed = !execution.timedOut && !execution.spawnError && execution.code === 0 && failedIndex < 0 && items.length >= steps.length
  return {
    passed,
    items,
    failedIndex,
    error: timeoutError || execution.spawnError || error || (execution.code !== 0 ? `agent-browser exited ${execution.code}` : null),
    timedOut: execution.timedOut,
    exitCode: execution.code,
    durationMs: execution.ms,
    stdout: redact(execution.stdout),
    stderr: redact(execution.stderr),
  }
}

function evalAssert(expression, data) {
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('data', `"use strict"; return (${expression});`)
    return { ok: Boolean(fn(data)), error: null }
  } catch (error) {
    return { ok: false, error: `assert expression failed: ${String(error && error.message || error)}` }
  }
}

async function collectScreenshot(evidenceDir, budgetMs) {
  ensureDir(evidenceDir)
  const target = join(evidenceDir, 'failure.png')
  const timeout = Math.max(500, Number(budgetMs) > 0 ? Number(budgetMs) : SCREENSHOT_TIMEOUT_MS)
  await execAgent(['screenshot', target], { timeoutMs: timeout, cwd: repoRoot() })
  return existsSync(target) ? target : null
}

// ----------------------------------------------------------------- checks
// t11: checks are planned as extra batch commands BEFORE the run so they share
// the steps' single CLI roundtrip. `diff screenshot` gains its verdict from the
// batch item result (its exit code stays 0 even on mismatch — DESIGN §5.3).

const DEFAULT_NETWORK_ASSERT = 'data.status >= 200 && data.status < 400'

/**
 * t13/F5: a `dom_text` check is only a real assertion when a `wait --text`
 * step backs it (DESIGN §5.3). Without one it used to report ok:true — a
 * vacuous pass. Now it is `blocked`: the check did not execute, and the run
 * verdict records why instead of pretending it passed.
 */
function findDomTextStep(steps, check, env) {
  const stepsArray = Array.isArray(steps) ? steps : []
  const expect = substitute(String(check.expect ?? (check.spec || {}).text ?? ''), env)
  const isWaitText = (step) => Array.isArray(step) && step[0] === 'wait' && step.includes('--text')
  const textOf = (step) => substitute(String(step[step.indexOf('--text') + 1] ?? ''), env)
  const rawIndex = check.step
  if (rawIndex !== undefined && rawIndex !== null && rawIndex !== '') {
    const index = Number(rawIndex)
    if (!Number.isInteger(index) || index < 0) return -1
    return isWaitText(stepsArray[index]) && expect !== '' && textOf(stepsArray[index]).includes(expect) ? index : -1
  }
  if (expect === '') return -1
  return stepsArray.findIndex((step) => isWaitText(step) && textOf(step).includes(expect))
}

function planChecks(checks, env, config, steps) {
  const planned = []
  for (const check of checks) {
    const kind = check.kind || 'unknown'
    const spec = check.spec || {}
    if (kind === 'dom_text') {
      const stepIndex = findDomTextStep(steps, check, env)
      if (stepIndex < 0) {
        const expect = substitute(String(check.expect ?? spec.text ?? ''), env)
        planned.push({
          check, argv: null, blocked: true,
          earlyFail: redact(`blocked: dom_text ${JSON.stringify(expect)} has no matching \`wait --text\` step (check.step=${check.step ?? 'n/a'}); add a wait step or drop this check`),
        })
      } else {
        planned.push({ check, argv: null, stepIndex })
      }
    } else if (kind === 'network') {
      const url = substitute(spec.url, env)
      const js = `(async () => { const r = await fetch(${JSON.stringify(url)}, { credentials: 'include' }); const raw = await r.text(); let body = null; try { body = JSON.parse(raw) } catch { body = raw } return { status: r.status, body } })()`
      planned.push({ check, argv: ['eval', js] })
    } else if (kind === 'screenshot') {
      const baselineRel = substitute(spec.baseline, env)
      if (!baselineRel) {
        planned.push({ check, argv: null, earlyFail: 'missing spec.baseline' })
        continue
      }
      const baseline = isAbsolute(baselineRel) ? baselineRel : join(repoRoot(), '.dsh-auto-e2e', baselineRel)
      if (!existsSync(baseline)) {
        planned.push({ check, argv: null, earlyFail: `baseline not found: ${baseline}` })
        continue
      }
      planned.push({ check, argv: ['diff', 'screenshot', '--baseline', baseline], maxMismatchPct: spec.maxMismatchPct ?? config.screenshotDiff.maxMismatchPct })
    } else {
      planned.push({ check, argv: null, earlyFail: `unsupported check kind: ${kind}` })
    }
  }
  let offset = 0
  for (const entry of planned) if (entry.argv) entry.batchOffset = offset++
  return planned
}

function evaluatePlannedChecks(planned, batch, stepCount) {
  const results = []
  let stopped = false
  for (const entry of planned) {
    const check = entry.check
    const kind = check.kind || 'unknown'
    const id = check.id
    if (entry.blocked) {
      results.push({ id, kind, ok: false, blocked: true, detail: entry.earlyFail })
      continue
    }
    if (entry.earlyFail) {
      results.push({ id, kind, ok: false, detail: entry.earlyFail })
      stopped = true
      continue
    }
    if (!entry.argv) {
      results.push({ id, kind: 'dom_text', ok: true, detail: `checked by \`wait --text\` step #${entry.stepIndex}` })
      continue
    }
    if (stopped) {
      results.push({ id, kind, ok: false, detail: 'not executed (an earlier check failed)' })
      continue
    }
    const item = batch.items[stepCount + entry.batchOffset]
    const problem = item ? itemFailure(item) : 'not executed (batch stopped before this check)'
    if (kind === 'network') {
      const data = itemValue(item)
      if (problem || data === undefined) {
        results.push({ id, kind, ok: false, detail: redact(problem || 'no result') })
        stopped = true
        continue
      }
      const expression = (check.spec || {}).assert || DEFAULT_NETWORK_ASSERT
      const verdict = evalAssert(expression, data)
      results.push({
        id, kind, ok: verdict.ok,
        detail: verdict.ok
          ? `HTTP ${data.status}`
          : `HTTP ${data.status} — ${verdict.error || `assert false: ${redact(JSON.stringify(data.body)).slice(0, 300)}`}`,
      })
      if (!verdict.ok) stopped = true
      continue
    }
    if (kind === 'screenshot') {
      const data = (!problem && itemValue(item)) || {}
      const maxPct = typeof entry.maxMismatchPct === 'number' ? entry.maxMismatchPct : 0.5
      const mismatch = typeof data.mismatchPercentage === 'number' ? data.mismatchPercentage : null
      const ok = data.match === true || (mismatch !== null && mismatch <= maxPct)
      results.push({
        id, kind, ok,
        detail: ok
          ? `match (mismatch ${mismatch === null ? 'n/a' : mismatch + '%'})`
          : `mismatch ${mismatch === null ? 'unknown' : mismatch + '%'} > allowed ${maxPct}%`,
      })
      if (!ok) stopped = true
      continue
    }
    results.push({ id, kind, ok: false, detail: redact(problem || 'unsupported check kind') })
    stopped = true
  }
  return results
}

function stepsSucceeded(batch, stepCount) {
  if (batch.timedOut || batch.spawnError) return false
  if (batch.items.length < stepCount) return false
  for (let i = 0; i < stepCount; i++) if (itemFailure(batch.items[i])) return false
  return true
}

function firstFailedStepIndex(batch, stepCount) {
  for (let i = 0; i < Math.min(stepCount, batch.items.length); i++) {
    if (itemFailure(batch.items[i])) return i
  }
  return batch.items.length < stepCount ? batch.items.length : -1
}

/** True once a run in this process has attached a browser (DESIGN §5.7). */
let browserWarm = false

async function runCase(caseId, trigger) {
  return serial(async () => {
    const found = findCase(caseId)
    if (!found) throw new Error(`case not found: ${caseId}`)
    const caseData = found.data
    const config = loadConfig()
    const env = loadVariables(caseData.env).all
    const steps = (caseData.steps || []).map((step) => substitute(step, env))
    if (steps.length === 0) throw new Error('case has no steps')
    const timeoutMs = Number(caseData.timeoutMs) > 0 ? Number(caseData.timeoutMs) : config.defaultTimeoutMs
    const runId = makeRunId()
    const evidenceDir = join(EVIDENCE_DIR, caseData.id, runId)
    const startedAt = new Date().toISOString()
    const started = Date.now()
    // t11: checks ride in the SAME batch as the steps, so one run pays exactly
    // one CLI roundtrip (a warm spawn alone costs ~240ms on this machine).
    const planned = planChecks(caseData.checks || [], env, config, steps)
    const combined = steps.concat(planned.filter((entry) => entry.argv).map((entry) => entry.argv))
    const maxAttempts = 1 + Math.max(0, Number(caseData.retries ?? config.retries ?? 1))
    let attempts = 0
    let last = null
    const attemptBatchMs = []
    do {
      attempts++
      last = await runBatch(combined, timeoutMs)
      attemptBatchMs.push(last.durationMs)
    } while (!stepsSucceeded(last, steps.length) && attempts < maxAttempts)
    const stepsPassed = stepsSucceeded(last, steps.length)
    // coldStart: nothing attached yet in this process, or the first batch paid
    // the Chromium launch (a warm batch is 150–300ms, a launching one ≥2.5s).
    const coldStart = !browserWarm || attemptBatchMs[0] >= COLD_LAUNCH_MS
    browserWarm = true

    const checksStarted = Date.now()
    const checkResults = stepsPassed ? evaluatePlannedChecks(planned, last, steps.length) : []

    const checksPassed = checkResults.every((check) => check.ok)
    const outcome = stepsPassed && checksPassed ? STATUS.pass : STATUS.fail
    const checksMs = Date.now() - checksStarted

    const stepFailureIndex = firstFailedStepIndex(last, steps.length)
    const failedStep = stepFailureIndex >= 0
      ? { index: stepFailureIndex, command: redactDeep(steps[stepFailureIndex] || null), error: redact(last.error) }
      : null

    let screenshotPath = null
    let evidenceMs = 0
    if (outcome !== STATUS.pass) {
      ensureDir(evidenceDir)
      const evidenceStarted = Date.now()
      // Timeouts get a tight tail budget so "timed out" still returns in
      // seconds; ordinary failures can afford the generous screenshot limit.
      const budgetMs = last.timedOut ? EVIDENCE_BUDGET_MS : SCREENSHOT_TIMEOUT_MS
      writeFileSync(join(evidenceDir, 'batch.json'), JSON.stringify({
        exitCode: last.exitCode,
        timedOut: last.timedOut,
        stderr: last.stderr,
        items: redactDeep(last.items),
        stdoutRaw: redactDeep(last.stdout),
      }, null, 2) + '\n', 'utf8')
      screenshotPath = await collectScreenshot(evidenceDir, budgetMs)
      evidenceMs = Date.now() - evidenceStarted
    }

    // DESIGN §5.7: durationMs = t1 - t0 (spawn → last child exit); totalMs is
    // the wall clock the user waits (checks + evidence tail included).
    // t11: the whole batch (steps + checks) is one roundtrip, so durationMs
    // already includes the checks. checksMs stays 0 for the merged path.
    const durationMs = last.durationMs
    const totalMs = Date.now() - started
    const runRecord = {
      runId,
      caseId: caseData.id,
      trigger,
      startedAt,
      durationMs,
      totalMs,
      batchMs: last.durationMs,
      checksMs,
      checksMerged: true,
      evidenceMs,
      attempts,
      retries: attempts - 1,
      outcome,
      checksPassed,
      exitCode: last.exitCode,
      timedOut: last.timedOut,
      coldStart,
      failedStep: failedStep || (checksPassed ? null : { index: null, command: null, error: 'a check failed' }),
      checkResults: redactDeep(checkResults),
      evidenceDir: outcome === STATUS.pass ? null : evidenceDir,
      screenshot: screenshotPath,
    }
    writeJson(join(RUNS_DIR, `${runId}.json`), runRecord)

    const historyEntry = {
      runId,
      at: new Date().toISOString(),
      status: outcome,
      durationMs,
      totalMs,
      retries: attempts - 1,
      failedStep: failedStep ? failedStep.index : null,
      error: failedStep ? failedStep.error : (checksPassed ? null : 'a check failed'),
    }
    caseData.status = outcome
    caseData.updatedAt = historyEntry.at
    caseData.history = [historyEntry, ...(Array.isArray(caseData.history) ? caseData.history : [])].slice(0, 20)
    writeJson(found.file, caseData)

    return { run: runRecord, case: summarizeCase(caseData) }
  })
}

/**
 * t18/t24: Run All — rerun every case in list order (createdAt desc), one at a
 * time on the same serial queue. Stop and ask the user once the failure ratio
 * exceeds 30%, but ONLY when the run has more than 5 cases in total; with ≤5
 * cases the whole list runs even if every case fails. Cases not reached stay
 * untouched (their status is unchanged). `stopReason` stays null unless the
 * early-stop rule actually fired.
 */
async function runAll(trigger) {
  const cases = loadCases()
  const summary = {
    total: cases.length, executed: 0, passed: 0, failed: 0,
    stoppedEarly: false, stopReason: null,
    failureRate: 0, failureRatio: 0, threshold: 0.3, minCasesForEarlyStop: 6,
    runs: [],
  }
  for (const c of cases) {
    let outcome = STATUS.fail
    let runInfo = null
    try {
      const result = await runCase(c.id, trigger)
      runInfo = result.run
      outcome = result.run.outcome
    } catch (error) {
      runInfo = { outcome: STATUS.fail, error: redact(String(error && error.message || error)), failedStep: null }
    }
    summary.executed++
    if (outcome === STATUS.pass) summary.passed++
    else summary.failed++
    summary.failureRate = summary.executed > 0 ? summary.failed / summary.executed : 0
    summary.failureRatio = summary.failureRate
    summary.runs.push({
      id: c.id,
      name: c.name,
      outcome,
      runId: runInfo.runId || null,
      durationMs: typeof runInfo.durationMs === 'number' ? runInfo.durationMs : null,
      totalMs: typeof runInfo.totalMs === 'number' ? runInfo.totalMs : null,
      error: outcome === STATUS.pass ? null : redact(String((runInfo.failedStep && runInfo.failedStep.error) || runInfo.error || 'a check failed')),
    })
    if (summary.total > 5 && summary.failureRatio > summary.threshold && summary.executed < cases.length) {
      summary.stoppedEarly = true
      summary.stopReason = 'failure-ratio-exceeded'
      break
    }
  }
  return summary
}

// ---------------------------------------------------------------- HTTP layer

function isLoopback(req) {
  const address = req.socket && req.socket.remoteAddress
  if (req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['forwarded']) return false
  if (!address) return false
  return address === '::1' || address === '127.0.0.1' || address.startsWith('::ffff:127.')
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2_000_000) { rejectBody(new Error('body too large')); req.destroy() }
    })
    req.on('end', () => {
      if (raw.trim() === '') return resolveBody({})
      const parsed = tryParse(raw)
      if (!parsed || typeof parsed !== 'object') return rejectBody(new Error('invalid JSON body'))
      resolveBody(parsed)
    })
    req.on('error', rejectBody)
  })
}

function guard(req, res, method) {
  if (!isLoopback(req)) { sendJson(res, 403, { error: 'forbidden: loopback only' }); return false }
  if (req.method !== method) { sendJson(res, 405, { error: `method not allowed: ${req.method}` }); return false }
  return true
}

function statePayload(envName) {
  const store = loadStore()
  const { env, vars, secrets } = loadVariables(envName)
  return {
    ok: true,
    title: projectTitle(),
    repoRoot: repoRoot(),
    casesDir: casesDir(),
    localRoot: LOCAL_ROOT,
    cases: loadCases().map(summarizeCase),
    variables: {
      activeEnv: store.activeEnv,
      env,
      envs: Object.keys(store.envs),
      keys: Object.keys(vars),
      secrets: Object.keys(secrets),
      entries: variablesEntries(vars, secrets),
      storePath: STORE_FILE,
      count: Object.keys(vars).length + Object.keys(secrets).length,
    },
  }
}

function variablesEntries(vars, secrets) {
  const entries = [
    ...Object.entries(vars).map(([key, value]) => ({ key, value: String(value ?? ''), secret: false, masked: null })),
    ...Object.keys(secrets).map((key) => ({ key, value: '', secret: true, masked: '••••••' })),
  ]
  return entries.sort((a, b) => a.key.localeCompare(b.key))
}

/** The panel's one-table view for one env. Secret cells are masked; plaintext needs /reveal. */
function variablesPayload(envName) {
  const store = loadStore()
  const { env, vars, secrets } = loadVariables(envName)
  return {
    ok: true,
    storePath: STORE_FILE,
    activeEnv: store.activeEnv,
    env,
    envs: Object.keys(store.envs),
    entries: variablesEntries(vars, secrets),
    vars,
    secrets: Object.keys(secrets).map((key) => ({ key, masked: '••••••' })),
  }
}

/** Environment management for the panel: switch / create / delete. */
function handleEnvAction(res, store, body) {
  const name = String(body.env || '').trim()
  if (body.action === 'setActive') {
    if (!store.envs[name]) return sendJson(res, 404, { ok: false, error: `unknown environment: ${name}` })
    store.activeEnv = name
    saveStore(store)
    return sendJson(res, 200, variablesPayload(name))
  }
  if (body.action === 'createEnv') {
    if (!ENV_NAME_RE.test(name)) {
      return sendJson(res, 400, { ok: false, error: 'invalid environment name: use 1-32 letters, digits, _ or -' })
    }
    if (store.envs[name]) return sendJson(res, 400, { ok: false, error: `environment already exists: ${name}` })
    store.envs[name] = {}
    store.activeEnv = name
    saveStore(store)
    return sendJson(res, 200, variablesPayload(name))
  }
  // deleteEnv
  if (name === 'default') return sendJson(res, 400, { ok: false, error: 'the default environment cannot be deleted' })
  if (!store.envs[name]) return sendJson(res, 404, { ok: false, error: `unknown environment: ${name}` })
  delete store.envs[name]
  if (store.activeEnv === name) store.activeEnv = 'default'
  saveStore(store)
  return sendJson(res, 200, variablesPayload(store.activeEnv))
}

function buildRoutes(logger, ctx) {
  return [
    {
      kind: 'exact',
      path: `${API}/state`,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        try {
          const url = new URL(req.url ?? '/', 'http://x')
          sendJson(res, 200, statePayload(url.searchParams.get('env') || undefined))
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/case`,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        try {
          const url = new URL(req.url ?? '/', 'http://x')
          const id = url.searchParams.get('id') || ''
          const found = findCase(id)
          if (!found) return sendJson(res, 404, { error: `case not found: ${id}` })
          const latestRun = readJson(join(RUNS_DIR, `${(found.data.history && found.data.history[0] && found.data.history[0].runId) || ''}.json`), null)
          sendJson(res, 200, {
            ok: true,
            case: { ...found.data, secrets: undefined },
            summary: summarizeCase(found.data),
            latestRun,
            variables: Object.keys(loadVariables().secrets),
          })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/run`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const body = await readJsonBody(req)
          const id = String(body.id || '')
          if (!id) return sendJson(res, 400, { error: 'id is required' })
          const result = await runCase(id, 'manual')
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) {
          logger.warn('[auto-e2e] run failed: %s', String(error && error.message || error))
          sendJson(res, 500, { error: redact(String(error && error.message || error)) })
        }
      },
    },
    {
      kind: 'exact',
      path: `${API}/run-all`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const summary = await runAll('run-all')
          sendJson(res, 200, { ok: true, ...summary })
        } catch (error) {
          logger.warn('[auto-e2e] run-all failed: %s', String(error && error.message || error))
          sendJson(res, 500, { error: redact(String(error && error.message || error)) })
        }
      },
    },
    {
      kind: 'exact',
      path: `${API}/settings`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const body = await readJsonBody(req)
          let nextRoot = null
          if (body.repoRoot !== undefined) {
            const raw = String(body.repoRoot || '').trim()
            if (raw === '') return sendJson(res, 400, { ok: false, error: 'project path is required' })
            const resolved = resolve(raw)
            let isDir = false
            try { isDir = statSync(resolved).isDirectory() } catch { isDir = false }
            if (!isDir) return sendJson(res, 400, { ok: false, error: `project path does not exist or is not a directory: ${resolved}` })
            nextRoot = resolved
          }
          let title
          if (body.title !== undefined) {
            title = String(body.title ?? '').trim()
            if (title.length > 60) return sendJson(res, 400, { ok: false, error: 'title too long (max 60 characters)' })
          }
          // Apply repoRoot and title together in one atomic settings write; a
          // combined patch keys the title under the new root, not the old one.
          const patch = {}
          if (nextRoot) patch.repoRoot = nextRoot
          if (title !== undefined) patch.title = title
          if (Object.keys(patch).length > 0) saveSettingsPatch(patch, nextRoot || undefined)
          if (nextRoot) ensureDir(join(repoRoot(), '.dsh-auto-e2e', 'cases'))
          sendJson(res, 200, statePayload())
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/prompt`,
      handler: async (req, res) => {
        if (!isLoopback(req)) return sendJson(res, 403, { error: 'forbidden: loopback only' })
        try {
          if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...loadPrompt() })
          if (req.method !== 'POST') return sendJson(res, 405, { error: `method not allowed: ${req.method}` })
          const body = await readJsonBody(req)
          if (body.reset === true) {
            savePrompt('')
            return sendJson(res, 200, { ok: true, ...loadPrompt() })
          }
          const text = String(body.prompt ?? '').trim()
          if (text.length > PROMPT_MAX) {
            return sendJson(res, 400, { ok: false, error: `prompt too long (max ${PROMPT_MAX} characters)` })
          }
          savePrompt(text)
          sendJson(res, 200, { ok: true, ...loadPrompt() })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      // Save an edited expect; then ask the model (with the editable prompt) to
      // rewrite steps+checks as JSON. If the model fails, expect is already
      // saved and pendingRecompile stays true (old steps/checks kept).
      kind: 'exact',
      path: `${API}/recompile`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const body = await readJsonBody(req)
          const id = String(body.id || '')
          if (!id) return sendJson(res, 400, { error: 'id is required' })
          const expect = String(body.expect ?? '').trim()
          if (!expect) return sendJson(res, 400, { error: 'expect 不能为空' })
          if (expect.length > EXPECT_MAX) return sendJson(res, 400, { error: `expect 过长（最多 ${EXPECT_MAX} 字符）` })
          const found = findCase(id)
          if (!found) return sendJson(res, 404, { error: `case not found: ${id}` })
          const savedCase = { ...found.data, expect, pendingRecompile: true, updatedAt: new Date().toISOString() }
          writeJson(found.file, savedCase)
          let optimized
          try {
            optimized = await optimizeCaseWithModel(ctx, savedCase)
          } catch (modelError) {
            logger.warn('[auto-e2e] recompile model failed: %s', String(modelError && modelError.message || modelError))
            return sendJson(res, 200, {
              ok: true, saved: true, recompiled: false,
              warning: redact(String(modelError && modelError.message || modelError)),
              case: summarizeCase(savedCase),
            })
          }
          const updated = {
            ...savedCase,
            steps: optimized.steps,
            checks: optimized.checks,
            status: STATUS.never,
            pendingRecompile: false,
            updatedAt: new Date().toISOString(),
          }
          writeJson(found.file, updated)
          sendJson(res, 200, { ok: true, saved: true, recompiled: true, model: optimized.model, case: summarizeCase(updated) })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/variables`,
      handler: async (req, res) => {
        if (!isLoopback(req)) return sendJson(res, 403, { error: 'forbidden: loopback only' })
        const url = new URL(req.url ?? '/', 'http://x')
        const requestedEnv = url.searchParams.get('env') || undefined
        if (req.method === 'GET') {
          try { return sendJson(res, 200, variablesPayload(requestedEnv)) } catch (error) { return sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
        }
        if (req.method !== 'POST') return sendJson(res, 405, { error: `method not allowed: ${req.method}` })
        try {
          const body = await readJsonBody(req)
          const store = loadStore()
          if (body.action === 'setActive' || body.action === 'createEnv' || body.action === 'deleteEnv') {
            return handleEnvAction(res, store, body)
          }
          const envName = resolveEnv(store, body.env)
          const previous = store.envs[envName] || {}
          const next = {}
          const invalid = []
          if (Array.isArray(body.entries)) {
            // One-table save: the submitted list is authoritative (absent = deleted);
            // an empty secret cell means "leave the stored value alone".
            // t16: an invalid key FAILS the whole save with its row number instead
            // of being silently dropped (the "save then the value disappears" bug).
            body.entries.forEach((item, index) => {
              const key = String((item && item.key) || '').trim()
              if (key === '') return
              if (!KEY_RE.test(key)) { invalid.push({ index, key }); return }
              const rawValue = item && item.value !== undefined && item.value !== null ? String(item.value) : ''
              const prev = previous[key]
              const prevObj = prev && typeof prev === 'object' && !Array.isArray(prev) ? prev : null
              const prevValue = prevObj
                ? String(prevObj.value ?? '')
                : (prev !== undefined && prev !== null ? String(prev) : '')
              const keepPrev = rawValue === '' && prev !== undefined
              let secret
              if (item && typeof item.secret === 'boolean') secret = item.secret
              else if (prevObj && typeof prevObj.secret === 'boolean') secret = prevObj.secret
              else secret = SECRET_KEY_RE.test(key)
              next[key] = { value: keepPrev ? prevValue : rawValue, secret }
            })
          } else {
            // Legacy shape ({vars, secrets}) kept for older clients.
            Object.assign(next, previous)
            if (body.vars && typeof body.vars === 'object') {
              for (const [key, value] of Object.entries(body.vars)) {
                if (typeof value === 'string') next[key] = { value, secret: SECRET_KEY_RE.test(key) }
              }
            }
            if (body.secrets && typeof body.secrets === 'object') {
              for (const [key, value] of Object.entries(body.secrets)) {
                if (typeof value === 'string' && value !== '') next[key] = { value, secret: true }
              }
            }
          }
          if (invalid.length > 0) {
            return sendJson(res, 400, {
              ok: false,
              invalid,
              error: `invalid variable key on row ${invalid.map((bad) => `${bad.index + 1} ("${bad.key}")`).join(', ')}: keys must start with a letter or _ and contain only A-Z a-z 0-9 _; nothing was saved`,
            })
          }
          store.envs[envName] = next
          saveStore(store)
          sendJson(res, 200, variablesPayload(envName))
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/reveal`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const body = await readJsonBody(req)
          const key = String(body.key || '')
          const all = loadVariables(typeof body.env === 'string' ? body.env : undefined).all
          if (!Object.prototype.hasOwnProperty.call(all, key)) return sendJson(res, 404, { error: `unknown variable: ${key}` })
          // Loopback + same-origin only; never logged, never written to evidence.
          sendJson(res, 200, { ok: true, key, value: String(all[key] ?? '') })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/export-env`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          // Export is a text hand-off: the panel offers copy/download; the host
          // never writes a .env into the project tree (captain's t10 contract).
          const body = await readJsonBody(req)
          const { env, all } = loadVariables(typeof body.env === 'string' ? body.env : undefined)
          sendJson(res, 200, {
            ok: true,
            env,
            envText: envText(all),
            keys: Object.keys(all).length,
            filename: env === 'default' ? '.env' : `.env.${env}`,
            plaintext: true,
            storePath: STORE_FILE,
          })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
  ]
}

export function apply(ctx) {
  ensureDir(WS_DIR)
  ensureDir(RUNS_DIR)
  ensureDir(EVIDENCE_DIR)
  ensureDir(casesDir())
  ctx.logger.info('[auto-e2e] ready: repoRoot=%s', repoRoot())
  ctx.effect(() => {
    const disposers = buildRoutes(ctx.logger, ctx).map((route) => ctx.webServer.register(route))
    return () => { for (const dispose of disposers) dispose() }
  }, 'auto-e2e: routes')
}

/** Test seam: exposed for node-level self-tests (no GUI needed). Not a public API. */
export const internals = {
  runCase,
  runAll,
  statePayload,
  loadCases,
  summarizeCase,
  parseBatch,
  substitute,
  redactDeep,
  agentEntry,
  loadVariables,
  loadStore,
  variablesPayload,
  projectTitle,
  loadPrompt,
  parseCompiledOutput,
  validateCompiled,
  optimizeCaseWithModel,
  storeFile: STORE_FILE,
  promptFile: PROMPT_FILE,
  defaultPrompt: DEFAULT_PROMPT,
  settingsFile: SETTINGS_FILE,
  envText,
  localRoot: LOCAL_ROOT,
  workspaceDir: WS_DIR,
}
