// 路由级自测：假 ctx 注册真实 routes，再用假 req/res 调 handler。
// 覆盖：state 倒序、变量打码、run 真跑浏览器、响应里没有明文密码。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { apply, internals } from '../index.js'

const routes = []
const ctx = {
  logger: { info() {}, warn() {} },
  effect(fn) { fn() },
  webServer: { register(route) { routes.push(route); return () => {} } },
}

apply(ctx)
const byPath = new Map(routes.map((r) => [r.path, r]))
console.log('routes:', routes.map((r) => r.path).join(', '))
// 10 routes：variables/prompt 的 GET/POST 按 method 合并在同一路径上；t18 新增 settings/run-all；t26 新增 prompt；本轮新增 recompile（保存 expect 并调用模型）。
assert.equal(routes.length, 10)

function call(path, { method = 'GET', query = '', body = null } = {}) {
  const route = byPath.get(path)
  assert.ok(route, `route missing: ${path}`)
  return new Promise((resolve, reject) => {
    const chunks = []
    const req = {
      method,
      url: path + query,
      socket: { remoteAddress: '127.0.0.1' },
      headers: {},
      on(event, handler) {
        if (event === 'data' && body !== null) handler(Buffer.from(JSON.stringify(body)))
        if (event === 'end') handler()
        return req
      },
      destroy() { reject(new Error('request destroyed')) },
    }
    const res = {
      statusCode: 0,
      headers: null,
      body: '',
      writeHead(status, headers) { this.statusCode = status; this.headers = headers },
      end(payload) { this.body += payload ?? ''; resolve({ status: this.statusCode, body: this.body }) },
    }
    route.handler(req, res).catch(reject)
  })
}

const state = await call('/api/auto-e2e/state')
const stateBody = JSON.parse(state.body)
assert.equal(state.status, 200)
assert.equal(stateBody.ok, true)
assert.ok(Array.isArray(stateBody.cases))
assert.ok(stateBody.cases.length >= 2)
const created = stateBody.cases.map((c) => c.createdAt)
const sorted = [...created].sort().reverse()
assert.deepEqual(created, sorted, 'cases must be createdAt desc')
const ids = stateBody.cases.map((c) => c.id)
for (const list of ids) console.log('case:', list, stateBody.cases.find((c) => c.id === list).status, stateBody.cases.find((c) => c.id === list).lastDurationMs)

const vars = JSON.parse((await call('/api/auto-e2e/variables', { query: '?env=default' })).body)
assert.ok(vars.vars.BASE_URL, 'BASE_URL present')
assert.ok(Array.isArray(vars.secrets) && vars.secrets.every((s) => s.masked === '••••••'))
assert.ok(!/(NotARealSecret)/.test(JSON.stringify(vars)), 'no plaintext secret in variables response')

// t10 变量表格：密码只一行、掩码、本地存储（不进项目）、眼睛 reveal、导出只返回文本不落盘。
const STORE = 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json'
const PROJECT_ENV = 'D:/work/.dsh-auto-e2e/.env'
const storeBackup = existsSync(STORE) ? readFileSync(STORE, 'utf8') : null
const projectEnvBefore = existsSync(PROJECT_ENV)
try {
  const savedRes = await call('/api/auto-e2e/variables', {
    method: 'POST',
    body: { env: 'default', entries: [
      { key: 'ZZ_SMOKE_PLAIN', value: 'plain-value' },
      { key: 'ZZ_SMOKE_PASSWORD', value: 'pa$$ "quoted"\n' },
      { key: 'ZZ_PASSWORD_PLAIN', value: 'plain-but-named-password', secret: false },
      { key: 'ZZ_ORDINARY_HIDDEN', value: 'hidden-but-plain-name', secret: true },
    ] },
  })
  const saved = JSON.parse(savedRes.body)
  assert.equal(savedRes.status, 200, savedRes.body)
  assert.equal(saved.entries.filter((entry) => entry.key === 'ZZ_SMOKE_PASSWORD').length, 1, 'password key appears exactly once')
  const secretEntry = saved.entries.find((entry) => entry.key === 'ZZ_SMOKE_PASSWORD')
  assert.equal(secretEntry.secret, true)
  assert.equal(secretEntry.masked, '••••••')
  assert.ok(!JSON.stringify(saved).includes('pa$$'), 'no plaintext secret in variables response')
  // t26：隐藏由显式 secret 布尔决定，不再看 key 名字。
  const namedPassword = saved.entries.find((entry) => entry.key === 'ZZ_PASSWORD_PLAIN')
  assert.equal(namedPassword.secret, false, 'explicit secret:false wins over a PASSWORD-looking key')
  assert.equal(namedPassword.value, 'plain-but-named-password', 'plain value is returned for secret:false')
  const hiddenPlainName = saved.entries.find((entry) => entry.key === 'ZZ_ORDINARY_HIDDEN')
  assert.equal(hiddenPlainName.secret, true, 'explicit secret:true hides an ordinary-looking key')
  assert.equal(hiddenPlainName.masked, '••••••')
  assert.ok(!JSON.stringify(saved).includes('hidden-but-plain-name'), 'hidden value never returned in list')
  const onDisk = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.equal(onDisk.schemaVersion, 3, 'store migrated to the explicit-hidden shape')
  assert.deepEqual(onDisk.envs.default.ZZ_SMOKE_PASSWORD, { value: 'pa$$ "quoted"\n', secret: true }, 'one local store holds the exact value (newline included)')
  assert.deepEqual(onDisk.envs.default.ZZ_SMOKE_PLAIN, { value: 'plain-value', secret: false }, 'plain record persists secret:false')
  assert.deepEqual(onDisk.envs.default.ZZ_PASSWORD_PLAIN, { value: 'plain-but-named-password', secret: false }, 'secret:false persisted even for PASSWORD key')
  assert.deepEqual(onDisk.envs.default.ZZ_ORDINARY_HIDDEN, { value: 'hidden-but-plain-name', secret: true }, 'secret:true persisted for ordinary key')
  const reveal = JSON.parse((await call('/api/auto-e2e/reveal', { method: 'POST', body: { key: 'ZZ_SMOKE_PASSWORD', env: 'default' } })).body)
  assert.equal(reveal.value, 'pa$$ "quoted"\n', 'eye-button reveal returns that one value')
  const exported = JSON.parse((await call('/api/auto-e2e/export-env', { method: 'POST', body: { env: 'default' } })).body)
  assert.ok(exported.envText.includes('ZZ_SMOKE_PLAIN='), 'export produces .env text')
  assert.equal(exported.env, 'default')
  assert.equal(Object.prototype.hasOwnProperty.call(exported, 'path'), false, 'export writes no file')
  assert.equal(existsSync(PROJECT_ENV), projectEnvBefore, 'nothing written into the project tree')

  // t16 根因 a：非法 key 必须让保存失败并指出行号，不能静默丢弃。
  const refuse = await call('/api/auto-e2e/variables', {
    method: 'POST',
    body: { env: 'default', entries: [
      { key: 'ZZ_SMOKE_PLAIN', value: 'plain-value' },
      { key: 'api.url', value: 'oops' },
    ] },
  })
  assert.equal(refuse.status, 400, refuse.body)
  const refusal = JSON.parse(refuse.body)
  assert.ok(/row 2/.test(refusal.error), `bad row is named: ${refusal.error}`)
  assert.ok(refusal.error.includes('api.url'))
  const stillThere = JSON.parse((await call('/api/auto-e2e/variables', { query: '?env=default' })).body)
  assert.equal(stillThere.entries.find((entry) => entry.key === 'ZZ_SMOKE_PLAIN').value, 'plain-value', 'a refused save changes nothing')

  // t16 根因 b：保存 → GET 立刻回读到刚存的值（state 也一样）。
  const stateAfterSave = JSON.parse((await call('/api/auto-e2e/state', { query: '?env=default' })).body)
  assert.equal(stateAfterSave.variables.entries.find((entry) => entry.key === 'ZZ_SMOKE_PLAIN').value, 'plain-value')
  assert.equal(stateAfterSave.variables.env, 'default')

  // t16 环境维度：新建环境、同名 key 不串、删除后回到 default。
  const created = JSON.parse((await call('/api/auto-e2e/variables', { method: 'POST', body: { action: 'createEnv', env: 'zz-t16' } })).body)
  assert.equal(created.activeEnv, 'zz-t16')
  await call('/api/auto-e2e/variables', { method: 'POST', body: { env: 'zz-t16', entries: [{ key: 'ZZ_SAME_KEY', value: 'zz-t16-value' }] } })
  const devView = JSON.parse((await call('/api/auto-e2e/variables', { query: '?env=zz-t16' })).body)
  assert.equal(devView.entries.find((entry) => entry.key === 'ZZ_SAME_KEY').value, 'zz-t16-value')
  const defaultView = JSON.parse((await call('/api/auto-e2e/variables', { query: '?env=default' })).body)
  assert.equal(defaultView.entries.some((entry) => entry.key === 'ZZ_SAME_KEY'), false, 'envs do not share keys')
  const del = JSON.parse((await call('/api/auto-e2e/variables', { method: 'POST', body: { action: 'deleteEnv', env: 'zz-t16' } })).body)
  assert.equal(del.activeEnv, 'default')
  const delDefault = await call('/api/auto-e2e/variables', { method: 'POST', body: { action: 'deleteEnv', env: 'default' } })
  assert.equal(delDefault.status, 400, 'default cannot be deleted')
} finally {
  if (storeBackup !== null) writeFileSync(STORE, storeBackup)
  else rmSync(STORE, { force: true })
}

// t26 提示词：默认提示词、可编辑保存、可恢复默认（本机 ~/.dsh/dsh-auto-e2e/prompt.json）。
const PROMPT_FILE = STORE.replace(/variables\.json$/, 'prompt.json')
const promptBackup = existsSync(PROMPT_FILE) ? readFileSync(PROMPT_FILE, 'utf8') : null
try {
  rmSync(PROMPT_FILE, { force: true })
  const def = JSON.parse((await call('/api/auto-e2e/prompt')).body)
  assert.equal(def.ok, true)
  assert.equal(def.isCustom, false)
  assert.ok(def.defaultPrompt.length > 100, 'default prompt is a full prompt')
  assert.ok(def.prompt.includes('${KEY}'), 'default prompt teaches variable placeholders')
  assert.ok(def.prompt.includes('通过验证'), 'default prompt requires the verified state')
  const savedPrompt = JSON.parse((await call('/api/auto-e2e/prompt', { method: 'POST', body: { prompt: '  自定义提示词 XYZ  ' } })).body)
  assert.equal(savedPrompt.isCustom, true)
  assert.equal(savedPrompt.prompt, '自定义提示词 XYZ')
  assert.equal(JSON.parse((await call('/api/auto-e2e/prompt')).body).prompt, '自定义提示词 XYZ', 'custom prompt persists')
  const reset = JSON.parse((await call('/api/auto-e2e/prompt', { method: 'POST', body: { reset: true } })).body)
  assert.equal(reset.isCustom, false)
  assert.equal(reset.prompt, reset.defaultPrompt, 'reset returns the default prompt')
  const blank = JSON.parse((await call('/api/auto-e2e/prompt', { method: 'POST', body: { prompt: '   ' } })).body)
  assert.equal(blank.isCustom, false, 'blank save falls back to default')
  const tooLong = await call('/api/auto-e2e/prompt', { method: 'POST', body: { prompt: 'x'.repeat(30001) } })
  assert.equal(tooLong.status, 400, 'overlong prompt is refused')
} finally {
  if (promptBackup !== null) writeFileSync(PROMPT_FILE, promptBackup)
  else rmSync(PROMPT_FILE, { force: true })
}

// c3 基线截图是 1262x568；浏览器 daemon 的窗口尺寸会被复用/改变（≥4px 就会 100% mismatch），
// 所以在跑 diff 前把 viewport 固定死，测试结果才可复现。
await new Promise((resolve) => {
  const child = spawn(process.execPath, [internals.agentEntry(), 'set', 'viewport', '1262', '568'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  child.on('exit', resolve)
  child.on('error', resolve)
})

const run = await call('/api/auto-e2e/run', { method: 'POST', body: { id: 'homepage-smoke' } })
const runBody = JSON.parse(run.body)
assert.equal(run.status, 200, run.body)
assert.equal(runBody.run.outcome, '通过验证')
assert.equal(typeof runBody.run.durationMs, 'number')
assert.ok(runBody.run.durationMs > 0)
assert.equal(typeof runBody.run.totalMs, 'number')
assert.ok(runBody.run.totalMs >= runBody.run.durationMs, 'totalMs wraps durationMs')
assert.equal(runBody.run.coldStart, true, 'first run in a fresh process is a cold start')
assert.ok(!/NotARealSecret/.test(run.body), 'no plaintext secret in run response')
console.log(`run: outcome=${runBody.run.outcome} durationMs=${runBody.run.durationMs} batchMs=${runBody.run.batchMs} checks=${runBody.run.checkResults.map((c) => `${c.id}:${c.ok}`).join(',')}`)

const after = JSON.parse((await call('/api/auto-e2e/state')).body)
const smoke = after.cases.find((c) => c.id === 'homepage-smoke')
assert.equal(smoke.status, '通过验证')
assert.equal(typeof smoke.lastDurationMs, 'number')

// --- 对抗性 secret（F5）：反斜杠/引号/中文/正则元字符。变体会以 \\ " ' 等转义形式
// 出现在 agent-browser 的 error 文本、items[].command、stdoutRaw 里，断言四处都无明文变体。
const CASES_DIR = 'D:/work/.dsh-auto-e2e/cases'
const RUNS_DIR = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs'
const EVIDENCE_DIR = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/evidence'
const SECRETS_FILE = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/secrets.json'
const SECRET = 'p@ss.word*[中文]^$|\\/"&+?(){}$&'
const nastyId = 'zz-adversarial-secret'
const nastyFile = join(CASES_DIR, `${nastyId}.json`)

function variants(secret) {
  const base = String(secret)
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
}

function assertNoVariants(label, text) {
  for (const form of variants(SECRET)) {
    assert.equal(String(text).includes(form), false, `${label} leaked a secret variant: ${JSON.stringify(form)}`)
  }
}

const secretsBackup = existsSync(SECRETS_FILE) ? readFileSync(SECRETS_FILE, 'utf8') : null
writeFileSync(join(CASES_DIR, `${nastyId}.json`), JSON.stringify({
  schemaVersion: 1, id: nastyId, name: 'diag-adversarial', expect: 'diag', format: 'batch',
  steps: [
    ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
    // click 的 error 会回显 selector 原文（实测 "Element not found: <selector>…"），
    // 于是 items[].error / stdoutRaw / failedStep.error / history[].error 四处都会带上转义后的 secret。
    ['click', '${E2E_PASSWORD}'],
  ],
  retries: 0, checks: [], status: '未运行', autoFixDisabled: true,
  pendingRecompile: false, history: [],
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}, null, 2) + '\n')
writeFileSync(SECRETS_FILE, JSON.stringify({ E2E_PASSWORD: SECRET }, null, 2) + '\n')

let nastyRun
try {
  const res = await call('/api/auto-e2e/run', { method: 'POST', body: { id: nastyId } })
  const body = JSON.parse(res.body)
  assert.equal(res.status, 200, res.body)
  nastyRun = body.run
  assert.equal(nastyRun.outcome, '不通过')
  assert.ok(nastyRun.screenshot && existsSync(nastyRun.screenshot), 'adversarial case keeps its failure.png')

  const batch = JSON.parse(readFileSync(join(nastyRun.evidenceDir, 'batch.json'), 'utf8'))
  assert.ok(batch.items.every((item) => item.command), 'items keep their command arrays')
  for (const item of batch.items) {
    assertNoVariants(`batch.items[${batch.items.indexOf(item)}].command`, JSON.stringify(item.command))
    if (item.error) assertNoVariants(`batch.items[${batch.items.indexOf(item)}].error`, String(item.error))
  }
  assertNoVariants('stdoutRaw', batch.stdoutRaw)
  assertNoVariants('batch.json file text', readFileSync(join(nastyRun.evidenceDir, 'batch.json'), 'utf8'))
  assert.ok(JSON.stringify(batch.items[1].error).includes('***'), 'the echoed selector is masked')

  const runJson = JSON.parse(readFileSync(join(RUNS_DIR, `${nastyRun.runId}.json`), 'utf8'))
  assertNoVariants('run.json.failedStep.error', String(runJson.failedStep.error))
  assertNoVariants('run.json file text', readFileSync(join(RUNS_DIR, `${nastyRun.runId}.json`), 'utf8'))
  assert.equal(typeof runJson.failedStep.index, 'number', 'failedStep keeps its index')
  assert.ok(!/^\*+$/.test(String(runJson.failedStep.error)), 'error keeps diagnostics, not just masks')

  const caseJson = JSON.parse(readFileSync(nastyFile, 'utf8'))
  assert.ok(caseJson.history.length > 0)
  for (const entry of caseJson.history) if (entry.error) assertNoVariants('case.history[].error', String(entry.error))
  assertNoVariants('case file text', readFileSync(nastyFile, 'utf8'))

  // 可诊断性：命令名/错误类型词与步号必须保留，脱敏只抹 secret 本身。
  assert.equal(batch.items[1].command[0], 'click', 'command name survives redaction')
  assert.ok(/Element not found/i.test(String(runJson.failedStep.error)), `error type word survives: ${runJson.failedStep.error}`)
  assert.equal(runJson.failedStep.index, 1, 'failed step index survives')
console.log(`adversarial secret: cleared; failedStep.index=${runJson.failedStep.index} error=${JSON.stringify(runJson.failedStep.error)}`)
} finally {
  rmSync(nastyFile, { force: true })
  rmSync(join(EVIDENCE_DIR, nastyId), { recursive: true, force: true })
  if (nastyRun) rmSync(join(RUNS_DIR, `${nastyRun.runId}.json`), { force: true })
  if (secretsBackup !== null) writeFileSync(SECRETS_FILE, secretsBackup)
}

// t10/t13：变量保存后立刻被运行注入 —— 放在最后，避免预热浏览器破坏上面的 coldStart 断言。
// eval 把 ${ZZ_VAR_INJECT} 写进 heading，再用真实 `wait --text` 断言它出现；
// t13/F5：没有对应 wait 步骤的 dom_text 不再静默 ok:true，而是 blocked（下面单独验证）。
const storeBackup2 = existsSync(STORE) ? readFileSync(STORE, 'utf8') : null
const injectId = 'zz-var-inject'
const injectFile = join('D:/work/.dsh-auto-e2e/cases', `${injectId}.json`)
let injectRun = null
try {
  await call('/api/auto-e2e/variables', { method: 'POST', body: { entries: [{ key: 'ZZ_VAR_INJECT', value: 'plain-value' }] } })
  writeFileSync(injectFile, JSON.stringify({
    schemaVersion: 1, id: injectId, name: 'var-inject', expect: 'diag', format: 'batch',
    steps: [
      ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
      ['eval', 'document.getElementById("heading").textContent = "${ZZ_VAR_INJECT}"'],
      ['wait', '--text', '${ZZ_VAR_INJECT}', '--timeout', '3000'],
    ],
    retries: 0,
    // c1 走 DESIGN 的 check.step 指向方式，c2 走"按 expect 文本找 wait"的兼容方式。
    checks: [
      { id: 'c1', kind: 'dom_text', expect: 'plain-value', step: 2 },
      { id: 'c2', kind: 'dom_text', expect: 'plain-value' },
    ],
    status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }, null, 2) + '\n')
  const res = await call('/api/auto-e2e/run', { method: 'POST', body: { id: injectId } })
  injectRun = JSON.parse(res.body).run
  assert.equal(injectRun.outcome, '通过验证', JSON.stringify(injectRun.failedStep || injectRun))
  assert.equal(injectRun.checkResults[0].detail, 'checked by `wait --text` step #2')
  assert.equal(injectRun.checkResults[1].detail, 'checked by `wait --text` step #2')
} finally {
  rmSync(injectFile, { force: true })
  if (injectRun) {
    rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${injectRun.runId}.json`), { force: true })
    if (injectRun.evidenceDir) rmSync(injectRun.evidenceDir, { recursive: true, force: true })
  }
  if (storeBackup2 !== null) writeFileSync(STORE, storeBackup2)
  else rmSync(STORE, { force: true })
}

// t13/F5：声明 dom_text 却没有对应 wait 步骤 → 记 blocked、判不通过，不再空转 ok:true。
const blockId = 'zz-dom-blocked'
const blockFile = join('D:/work/.dsh-auto-e2e/cases', `${blockId}.json`)
let blockRun = null
try {
  writeFileSync(blockFile, JSON.stringify({
    schemaVersion: 1, id: blockId, name: 'dom-blocked', expect: 'diag', format: 'batch',
    steps: [['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html']],
    retries: 0,
    checks: [{ id: 'd1', kind: 'dom_text', expect: '商品列表' }],
    status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }, null, 2) + '\n')
  const res = await call('/api/auto-e2e/run', { method: 'POST', body: { id: blockId } })
  blockRun = JSON.parse(res.body).run
  assert.equal(blockRun.outcome, '不通过')
  assert.equal(blockRun.checkResults[0].blocked, true)
  assert.ok(String(blockRun.checkResults[0].detail).startsWith('blocked: dom_text'), blockRun.checkResults[0].detail)
} finally {
  rmSync(blockFile, { force: true })
  if (blockRun) {
    rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${blockRun.runId}.json`), { force: true })
    if (blockRun.evidenceDir) rmSync(blockRun.evidenceDir, { recursive: true, force: true })
  }
}
// t18：设置（标题持久化 / 项目位置切换）、项目级 .dsh-auto-e2e 读取、Run All 的 >30% 停止规则。
const SETTINGS_FILE = 'C:/Users/lo2/.dsh/dsh-auto-e2e/settings.json'
const settingsBackup = existsSync(SETTINGS_FILE) ? readFileSync(SETTINGS_FILE, 'utf8') : null
const originalRoot = JSON.parse((await call('/api/auto-e2e/state')).body).repoRoot
const tempProject = resolve(`D:/work/.tmp/e2e-proj-${process.pid}`)
const tempProjectData = join(tempProject, '.dsh-auto-e2e')
const tempCasesDir = join(tempProjectData, 'cases')
const fiveProject = resolve(`D:/work/.tmp/e2e-proj-five-${process.pid}`)
const sixProject = resolve(`D:/work/.tmp/e2e-proj-six-${process.pid}`)
const t18Runs = []
const t18EvidenceCases = []
const FIXTURE_URL = 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'
try {
  // 标题：可命名并持久化（读 state 回显），空标题恢复默认。
  const t1 = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { title: '冒烟项目' } })).body)
  assert.equal(t1.title, '冒烟项目')
  assert.equal(t1.repoRoot, originalRoot)
  const t2 = JSON.parse((await call('/api/auto-e2e/state')).body)
  assert.equal(t2.title, '冒烟项目', 'title survives a state re-read')
  const onDiskSettings = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
  assert.equal(onDiskSettings.titles[originalRoot], '冒烟项目', 'title persisted in local settings (not in the project tree)')
  const tooLong = await call('/api/auto-e2e/settings', { method: 'POST', body: { title: 'x'.repeat(61) } })
  assert.equal(tooLong.status, 400, 'over-long title is refused')
  const t3 = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { title: '' } })).body)
  assert.equal(t3.title, '', 'empty title falls back to the default')

  // 非法项目路径被拒绝，当前项目不变。
  const badRoot = await call('/api/auto-e2e/settings', { method: 'POST', body: { repoRoot: join(tempProject, 'does-not-exist') } })
  assert.equal(badRoot.status, 400, 'missing project dir is refused')
  assert.equal(JSON.parse((await call('/api/auto-e2e/state')).body).repoRoot, originalRoot, 'failed switch leaves the project untouched')

  // 准备临时项目：用例存在 <项目>/.dsh-auto-e2e/cases，基线读自 <项目>/.dsh-auto-e2e/baselines。
  mkdirSync(tempCasesDir, { recursive: true })
  const writeCase = (id, name, createdAt, steps, checks = []) => writeFileSync(join(tempCasesDir, `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, name, expect: 'diag', format: 'batch', steps, checks, retries: 0,
    status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt, updatedAt: createdAt,
  }, null, 2) + '\n')
  writeCase('a-pass', '临时通过用例', '2026-12-13T04:00:00.000Z', [['open', FIXTURE_URL]])
  writeCase('b-fail', '临时失败用例', '2026-12-13T03:00:00.000Z', [['open', FIXTURE_URL], ['click', '#does-not-exist']])
  writeCase('c-later', '临时后续用例', '2026-12-13T01:00:00.000Z', [['open', FIXTURE_URL]])
  writeCase('d-baseline', '临时基线用例', '2026-12-13T02:00:00.000Z', [['open', FIXTURE_URL]], [{ id: 's1', kind: 'screenshot', spec: { baseline: 'baselines/x.png', maxMismatchPct: 0.5 } }])

  // t22：同时带 repoRoot + title 补丁 → 一次原子写入，title 落在新根下（不是旧项目）。
  const combined = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { repoRoot: tempProject, title: '双字段项目' } })).body)
  assert.equal(combined.repoRoot, tempProject, 'combined patch switches the project')
  assert.equal(combined.title, '双字段项目', 'combined patch writes the title under the new project root')
  const combinedSettings = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
  assert.equal(combinedSettings.titles[tempProject], '双字段项目', 'title stored under the new root key')
  assert.equal(combinedSettings.titles[originalRoot], undefined, 'old project keeps no title from the combined patch')
  const cleared = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { title: '' } })).body)
  assert.equal(cleared.title, '', 'title cleared for the next assertions')

  // 切换项目：state 读到新路径解析后的 repoRoot、用例目录位于该项目 .dsh-auto-e2e/ 下、列表来自该项目。
  const switched = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { repoRoot: tempProject } })).body)
  assert.equal(switched.repoRoot, tempProject, 'switching project updates repoRoot')
  assert.equal(switched.casesDir, tempCasesDir, 'cases dir is <project>/.dsh-auto-e2e/cases')
  assert.deepEqual(switched.cases.map((c) => c.id), ['a-pass', 'b-fail', 'd-baseline', 'c-later'], 'case list reads the selected project (createdAt desc)')
  assert.equal(switched.title, '', 'a different project has no custom title')
  const switchedState = JSON.parse((await call('/api/auto-e2e/state')).body)
  assert.equal(switchedState.repoRoot, tempProject, 'project switch persisted')

  // 基线路径解析到所选项目：缺失基线报出 <project>/.dsh-auto-e2e/baselines/x.png。
  const baselineRun = JSON.parse((await call('/api/auto-e2e/run', { method: 'POST', body: { id: 'd-baseline' } })).body)
  t18Runs.push(baselineRun.run.runId)
  t18EvidenceCases.push('d-baseline')
  assert.equal(baselineRun.run.outcome, '不通过')
  const baselineDetail = String((baselineRun.run.checkResults[0] || {}).detail || '')
  assert.ok(baselineDetail.includes(join(tempProjectData, 'baselines', 'x.png')), `baseline resolves against the chosen project: ${baselineDetail}`)

  // t24：≤5 条用例不提前停止 —— 4 条里失败率 50% 也照常跑完全部。
  const runAll = JSON.parse((await call('/api/auto-e2e/run-all', { method: 'POST', body: {} })).body)
  assert.equal(runAll.ok, true)
  assert.equal(runAll.total, 4)
  assert.equal(runAll.executed, 4, `≤5 cases run to the end: ${JSON.stringify(runAll)}`)
  assert.equal(runAll.passed, 2)
  assert.equal(runAll.failed, 2)
  assert.equal(runAll.stoppedEarly, false, '≤5 cases never stop early')
  assert.equal(runAll.stopReason, null, 'no stop reason when the rule cannot fire')
  assert.ok(Math.abs(runAll.failureRate - 0.5) < 1e-9)
  assert.equal(runAll.failureRatio, runAll.failureRate, 'failureRatio mirrors failureRate')
  assert.ok(Math.abs(runAll.failureRatio - 0.5) < 1e-9, 'failureRatio reports the failure ratio')
  assert.equal(runAll.threshold, 0.3, 'threshold reports the 30% stop rule')
  assert.deepEqual(runAll.runs.map((r) => r.id), ['a-pass', 'b-fail', 'd-baseline', 'c-later'], 'runs happen in createdAt desc order')
  for (const r of runAll.runs) if (r.runId) t18Runs.push(r.runId)
  t18EvidenceCases.push('b-fail', 'd-baseline')
  const afterAll = JSON.parse((await call('/api/auto-e2e/state')).body)
  const later = afterAll.cases.find((c) => c.id === 'c-later')
  assert.equal(later.status, '通过验证', 'cases after a failed one still run when ≤5 total')
  assert.ok(later.lastRunAt, 'c-later has a new run')

  // t24：5 条全失败也不暂停（executed=5、stoppedEarly=false、failureRatio=1）。
  const failSteps = [['open', FIXTURE_URL], ['click', '#does-not-exist']]
  const mkCases = (dir, list) => {
    mkdirSync(dir, { recursive: true })
    for (const [id, steps, created] of list) {
      writeFileSync(join(dir, `${id}.json`), JSON.stringify({
        schemaVersion: 1, id, name: id, expect: 'diag', format: 'batch', steps, checks: [], retries: 0,
        status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
        createdAt: created, updatedAt: created,
      }, null, 2) + '\n')
    }
  }
  const fiveCases = Array.from({ length: 5 }, (_, i) => [`f${i}`, failSteps, `2026-12-13T0${5 - i}:00:00.000Z`])
  mkCases(join(fiveProject, '.dsh-auto-e2e', 'cases'), fiveCases)
  const sw5 = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { repoRoot: fiveProject } })).body)
  assert.equal(sw5.repoRoot, fiveProject)
  const runAll5 = JSON.parse((await call('/api/auto-e2e/run-all', { method: 'POST', body: {} })).body)
  assert.equal(runAll5.total, 5)
  assert.equal(runAll5.executed, 5, `5 failing cases all run: ${JSON.stringify(runAll5)}`)
  assert.equal(runAll5.failed, 5)
  assert.equal(runAll5.stoppedEarly, false, '5 cases never stop early')
  assert.equal(runAll5.stopReason, null)
  assert.equal(runAll5.failureRatio, 1, 'failureRatio=1 even though nothing stopped')
  for (const r of runAll5.runs) {
    if (r.runId) t18Runs.push(r.runId)
    t18EvidenceCases.push(r.id)
  }

  // t24：6 条里失败率 >30%（前两条 1 过 1 失败 = 50%，total=6）→ 提前停止并给出 stopReason。
  mkCases(join(sixProject, '.dsh-auto-e2e', 'cases'), [
    ['s-pass', [['open', FIXTURE_URL]], '2026-12-13T06:00:00.000Z'],
    ['s-fail', failSteps, '2026-12-13T05:00:00.000Z'],
    ['s-later1', [['open', FIXTURE_URL]], '2026-12-13T04:00:00.000Z'],
    ['s-later2', [['open', FIXTURE_URL]], '2026-12-13T03:00:00.000Z'],
    ['s-later3', [['open', FIXTURE_URL]], '2026-12-13T02:00:00.000Z'],
    ['s-later4', [['open', FIXTURE_URL]], '2026-12-13T01:00:00.000Z'],
  ])
  const sw6 = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { repoRoot: sixProject } })).body)
  assert.equal(sw6.repoRoot, sixProject)
  const runAll6 = JSON.parse((await call('/api/auto-e2e/run-all', { method: 'POST', body: {} })).body)
  assert.equal(runAll6.total, 6)
  assert.equal(runAll6.executed, 2, `6 cases stop at 50% failure: ${JSON.stringify(runAll6)}`)
  assert.equal(runAll6.passed, 1)
  assert.equal(runAll6.failed, 1)
  assert.equal(runAll6.stoppedEarly, true, '>5 cases stop early')
  assert.equal(runAll6.stopReason, 'failure-ratio-exceeded', 'stop reason is explicit')
  assert.ok(Math.abs(runAll6.failureRatio - 0.5) < 1e-9)
  assert.equal(runAll6.threshold, 0.3)
  assert.deepEqual(runAll6.runs.map((r) => r.id), ['s-pass', 's-fail'], 'runs happen in createdAt desc order')
  for (const r of runAll6.runs) if (r.runId) t18Runs.push(r.runId)
  t18EvidenceCases.push('s-fail')
  const afterSix = JSON.parse((await call('/api/auto-e2e/state')).body)
  assert.equal(afterSix.cases.find((c) => c.id === 's-later1').status, '未运行', 'cases not reached by Run All stay untouched')

  // 切回原项目：列表回来，标题映射按项目各自保存。
  const back = JSON.parse((await call('/api/auto-e2e/settings', { method: 'POST', body: { repoRoot: originalRoot } })).body)
  assert.equal(back.repoRoot, originalRoot)
  assert.deepEqual(back.cases.map((c) => c.id), ids, 'switching back restores the original case list')
} finally {
  rmSync(tempProject, { recursive: true, force: true })
  rmSync(fiveProject, { recursive: true, force: true })
  rmSync(sixProject, { recursive: true, force: true })
  for (const runId of t18Runs) rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${runId}.json`), { force: true })
  for (const caseId of t18EvidenceCases) rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/evidence', caseId), { recursive: true, force: true })
  if (settingsBackup !== null) writeFileSync(SETTINGS_FILE, settingsBackup)
  else rmSync(SETTINGS_FILE, { force: true })
}
assert.equal(JSON.parse((await call('/api/auto-e2e/state')).body).repoRoot, originalRoot, 'settings restored after t18 checks')
console.log('routes-smoke: OK')
