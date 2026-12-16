// ⚠️ 这不是真实 UI 验证：没有浏览器、没有真实 DOM、没有真实样式与布局。
// 它用最小 React 桩跑 client.js 的组件逻辑，只能证明“组件树的 props/元素形状
// 符合预期”，不能证明面板在真实 GUI 里显示、可点击、焦点不丢。真实 GUI 验证
// 见 test/ui-real.mjs（需要已登录的 agent-browser 会话）。
// 本文件输出前缀统一为 "t12-ui(逻辑检查，非真实UI)"，避免被当成 UI 通过证据。
// t12 独立 UI 复审：不装 jsdom，用最小 React 桩真跑 client.js 的组件树，
// 抓「DOM」（元素树 + props）做断言：
//   1) 只有两个 tab（详情 tab 已消失）；点用例就地展开/收起；列表顺序 = 传入的 createdAt 倒序
//   2) 变量单表格：E2E_PASSWORD 只一行；默认掩码；眼睛点开只显示该行明文、再点收回；
//      页面 DOM/console 里没有明文泄漏；新增/删除/保存走 /variables 一次提交
//   3) 导出 .env 只生成文本（textarea），不落盘
// 用法：node test/t12-ui.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const SECRET = 'NotARealSecret-4517!'
const BASE = 'http://127.0.0.1:4517'
const logs = []
for (const level of ['log', 'warn', 'error']) {
  const original = console[level].bind(console)
  console[level] = (...args) => { logs.push(args.map(String).join(' ')); original(...args) }
}

// ---------------------------------------------------------------- 最小 React
let dirty = false
let current = null
let pendingEffects = []
let tree = null
const instMap = new Map()

function instFor(path) {
  let node = instMap.get(path)
  if (!node) { node = { slots: [], cursor: 0 }; instMap.set(path, node) }
  return node
}
function depsChanged(prev, next) {
  if (!prev || !next) return true
  if (prev.length !== next.length) return true
  return prev.some((v, i) => v !== next[i])
}

const React = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat() }
  },
  useState(init) {
    const node = current
    const i = node.cursor++
    if (!node.slots[i]) node.slots[i] = { kind: 'state', value: typeof init === 'function' ? init() : init }
    const slot = node.slots[i]
    return [slot.value, (next) => {
      const value = typeof next === 'function' ? next(slot.value) : next
      if (value !== slot.value) { slot.value = value; dirty = true }
    }]
  },
  useEffect(fn, deps) {
    const node = current
    const i = node.cursor++
    const slot = node.slots[i]
    if (!slot || depsChanged(slot.deps, deps)) {
      node.slots[i] = { kind: 'effect', fn, deps }
      pendingEffects.push(fn)
    }
  },
  useCallback(fn, deps) {
    const node = current
    const i = node.cursor++
    const slot = node.slots[i]
    if (!slot || depsChanged(slot.deps, deps)) node.slots[i] = { kind: 'cb', fn, deps }
    return node.slots[i].fn
  },
}

function renderNode(el, path) {
  if (el == null || typeof el !== 'object') return el
  if (Array.isArray(el)) return el.map((child, i) => renderNode(child, `${path}.${i}`))
  if (typeof el.type === 'function') {
    const node = instFor(path)
    node.cursor = 0
    const prev = current
    current = node
    let out
    try { out = el.type(el.props) } finally { current = prev }
    return renderNode(out, `${path}#${el.type.name || 'C'}`)
  }
  return { ...el, path, children: (el.children || []).map((child, i) => renderNode(child, `${path}.${i}`)) }
}

async function flush() {
  for (let round = 0; round < 25; round++) {
    pendingEffects = []
    tree = renderNode(React.createElement(Root, {}), 'root')
    if (pendingEffects.length === 0 && !dirty) return
    const fns = pendingEffects
    pendingEffects = []
    for (const fn of fns) await fn()
    // effects may start async work without returning a promise; drain one macrotask
    await new Promise((r) => setTimeout(r, 0))
    if (!dirty) return
    dirty = false
  }
  throw new Error('render did not settle in 25 rounds')
}

async function act(fn) {
  dirty = false
  await fn()
  await flush()
}

function walk(node, visit) {
  if (node == null) return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  for (const child of node.children || []) walk(child, visit)
}
function findAll(pred) {
  const found = []
  walk(tree, (node) => { if (node.type && pred(node)) found.push(node) })
  return found
}
function findOne(pred) {
  const found = findAll(pred)
  assert.equal(found.length, 1, `expected exactly one matching element, got ${found.length}`)
  return found[0]
}
function textOf(node) {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  return (node.children || []).map(textOf).join('')
}
function allStrings(node, out = []) {
  if (node == null) return out
  if (typeof node === 'string') { out.push(node); return out }
  if (Array.isArray(node)) { for (const child of node) allStrings(child, out); return out }
  if (typeof node !== 'object') return out
  for (const value of Object.values(node.props || {})) if (typeof value === 'string') out.push(value)
  for (const child of node.children || []) allStrings(child, out)
  return out
}
function clickButton(label) {
  const button = findOne((node) => node.type === 'button' && textOf(node).trim() === label)
  return button.props.onClick
}

// ---------------------------------------------------------------- 假数据
const CASES = [
  { id: 'homepage-smoke', name: '首页加载', status: '通过验证', createdAt: '2026-12-13T22:00:00+08:00', lastDurationMs: 249, lastRunAt: '2026-12-13T22:10:00+08:00', stepCount: 4, checkCount: 3, tags: [], bugRefs: ['bug-1'], pendingRecompile: false, autoFixDisabled: false, files: [] },
  { id: 'homepage-missing-text', name: '首页缺文案', status: '不通过', createdAt: '2026-12-13T21:00:00+08:00', lastDurationMs: 700, lastRunAt: '2026-12-13T22:05:00+08:00', stepCount: 2, checkCount: 0, tags: [], bugRefs: [], pendingRecompile: false, autoFixDisabled: false, files: [] },
]
const DETAIL = {
  ok: true,
  case: { id: 'homepage-smoke', expect: '首页能加载并显示商品列表', steps: [['open', BASE], ['wait', '--text', '商品列表']], checks: [{ id: 'c1', kind: 'dom_text', expect: 'x' }], history: [{ runId: 'r-1', at: '2026-12-13T22:10:00+08:00', status: '通过验证', durationMs: 249, totalMs: 251, retries: 0, failedStep: null, error: null }] },
  summary: CASES[0],
  latestRun: { runId: 'r-1', outcome: '通过验证', attempts: 1, exitCode: 0, timedOut: false, durationMs: 249, totalMs: 251, coldStart: false, checkResults: [{ id: 'c1', kind: 'dom_text', ok: true, detail: 'ok' }], screenshot: null, evidenceDir: null },
  variables: ['E2E_PASSWORD'],
}

let entries = [
  { key: 'BASE_URL', value: BASE, secret: false, masked: null },
  { key: 'E2E_PASSWORD', value: '', secret: true, masked: '••••••' },
]
let savedPayload = null
let revealCalls = 0
const fetchLog = []
let rejectInvalidSaves = false
let activeEnv = 'default'
let stateTitle = ''
let stateRepoRoot = 'D:/work'
const savedSettings = []
let runAllCalls = 0
let promptCalls = []
let promptText = 'DEFAULT PROMPT: write e2e with agent-browser; use ${KEY} placeholders; require 通过验证'
let envText = '# exported\nBASE_URL="http://127.0.0.1:4517"\nE2E_PASSWORD="' + SECRET + '"\n'

globalThis.fetch = async (url, options = {}) => {
  const body = typeof options.body === 'string' ? JSON.parse(options.body) : null
  fetchLog.push({ url, method: options.method || 'GET', body })
  const json = (payload) => ({ ok: true, json: async () => payload })
  if (url.includes('run-all')) {
    runAllCalls += 1
    return json({ ok: true, total: 6, executed: 2, passed: 1, failed: 1, stoppedEarly: true, stopReason: 'failure-ratio-exceeded', failureRate: 0.5, failureRatio: 0.5, threshold: 0.3, runs: [] })
  }
  if (url.includes('settings')) {
    savedSettings.push(body)
    if (body && body.title !== undefined) stateTitle = body.title
    if (body && body.repoRoot !== undefined) stateRepoRoot = body.repoRoot
    return json({ ok: true, title: stateTitle, repoRoot: stateRepoRoot, cases: CASES, variables: { keys: ['BASE_URL'], secrets: ['E2E_PASSWORD'], storePath: 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json', count: 2, env: activeEnv, activeEnv, envs: ['default', 'dev', 'test'] } })
  }
  if (url.includes('variables')) {
    if ((options.method || 'GET') === 'POST') {
      if (body && body.action === 'setActive') {
        activeEnv = body.env
        return json({ ok: true, activeEnv, env: activeEnv, envs: ['default', 'dev', 'test'], entries, storePath: 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json', secrets: entries.filter((e) => e.secret).map((e) => ({ key: e.key, masked: '••••••' })) })
      }
      if (body && (body.action === 'createEnv' || body.action === 'deleteEnv')) {
        return json({ ok: true, activeEnv, env: activeEnv, envs: ['default', 'dev', 'test'], entries, storePath: 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json' })
      }
      savedPayload = body.entries
      if (rejectInvalidSaves) {
        const badIndex = savedPayload.findIndex((e) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(e.key || '')))
        if (badIndex >= 0) {
          return {
            ok: false,
            json: async () => ({
              ok: false,
              error: `invalid variable key on row ${badIndex + 1} ("${savedPayload[badIndex].key}"): keys must start with a letter or _; nothing was saved`,
            }),
          }
        }
      }
      const secretKeys = savedPayload.filter((e) => e.secret === true)
      entries = savedPayload.map((e) => ({ key: e.key, value: e.secret === true ? '' : e.value, secret: e.secret === true, masked: e.secret === true ? '••••••' : null }))
      return json({ ok: true, activeEnv, env: activeEnv, envs: ['default', 'dev', 'test'], entries, storePath: 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json', secrets: secretKeys.map((e) => ({ key: e.key, masked: '••••••' })) })
    }
    return json({ ok: true, activeEnv, env: activeEnv, envs: ['default', 'dev', 'test'], entries, storePath: 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json', vars: {}, secrets: entries.filter((e) => e.secret).map((e) => ({ key: e.key, masked: '••••••' })) })
  }
  if (url.includes('reveal')) {
    revealCalls += 1
    return json({ ok: true, key: body.key, value: SECRET })
  }
  if (url.includes('export-env')) return json({ ok: true, envText, keys: 2, filename: '.env', plaintext: true })
  if (url.includes('prompt')) {
    promptCalls.push(body)
    if ((options.method || 'GET') === 'POST') {
      if (body && body.reset === true) promptText = 'DEFAULT PROMPT: write e2e with agent-browser; use ${KEY} placeholders; require 通过验证'
      else promptText = String((body && body.prompt) || '').trim() || 'DEFAULT PROMPT: write e2e with agent-browser; use ${KEY} placeholders; require 通过验证'
    }
    return json({ ok: true, prompt: promptText, defaultPrompt: 'DEFAULT PROMPT: write e2e with agent-browser; use ${KEY} placeholders; require 通过验证', isCustom: promptText !== 'DEFAULT PROMPT: write e2e with agent-browser; use ${KEY} placeholders; require 通过验证' })
  }
  if (url.includes('case?')) return json(DETAIL)
  if (url.includes('run')) return json({ ok: true, run: DETAIL.latestRun, case: CASES[0] })
  if (url.includes('state')) return json({ ok: true, repoRoot: stateRepoRoot, title: stateTitle, casesDir: `${stateRepoRoot}/.dsh-auto-e2e/cases`, localRoot: 'C:/Users/lo2/.dsh/dsh-auto-e2e', cases: CASES, variables: { keys: ['BASE_URL'], secrets: ['E2E_PASSWORD'], storePath: 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json', count: 2, env: activeEnv, activeEnv, envs: ['default', 'dev', 'test'] } })
  throw new Error(`unexpected fetch: ${url}`)
}

// ---------------------------------------------------------------- 加载 client.js
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let loaded = null
globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) { loaded = { id, exports: factory((name) => { if (name !== 'react') throw new Error(`unexpected require ${name}`); return React }) } },
  },
}
await import(new URL('../client.js', import.meta.url))
assert.ok(loaded, 'module loader not called')

const registrations = []
const ctx = {
  slots: {
    inject(name, register) { register() },
    register(spec, component) { registrations.push({ name: spec.name, spec, component }); return () => {} },
  },
  effect(fn) { fn() },
}
loaded.exports.apply(ctx)
const Root = (registrations.find((r) => r.name === 'main') || {}).component
assert.ok(Root, 'main slot component registered')

await flush()
if (process.env.T12_DEBUG) console.error('TREE:', textOf(tree).slice(0, 400), 'LOGS:', logs, 'ROOT:', String(Root))
const firstRender = JSON.stringify(tree)

// 1) 三个 tab、没有「详情」tab、列表倒序
const tabLabels = findAll((node) => node.type === 'button' && ['用例', '环境变量', '提示词'].includes(textOf(node).trim())).map((n) => textOf(n).trim())
assert.deepEqual(tabLabels, ['用例', '环境变量', '提示词'], `tabs must be 用例/环境变量/提示词, got ${JSON.stringify(tabLabels)}`)
assert.ok(!allStrings(tree).some((s) => s.trim() === '详情'), 'no 详情 tab allowed')
const rowIds = findAll((node) => node.props && node.props['data-e2e-case-row']).map((n) => n.props['data-e2e-case-row'])
assert.deepEqual(rowIds, CASES.map((c) => c.id), 'case rows keep the given createdAt desc order')

// 2) 点行就地展开详情，再点收起
await act(clickCase('homepage-smoke'))
const detail = findAll((node) => node.props && node.props['data-e2e-detail'])
assert.equal(detail.length, 1, 'exactly one inline detail')
assert.ok(textOf(detail[0]).includes('首页能加载并显示商品列表'), 'detail shows expect')
assert.ok(textOf(detail[0]).includes('r-1'), 'detail shows latest run')
await act(clickCase('homepage-smoke'))
assert.equal(findAll((node) => node.props && node.props['data-e2e-detail']).length, 0, 'row collapses on second click')

// 3) 变量表格：密码只一行、默认掩码、DOM 无明文
await act(clickButton('环境变量'))
const pwdRow = varRowByKey('E2E_PASSWORD')
assert.ok(pwdRow, 'E2E_PASSWORD exactly one row')
assert.ok(varRowByKey('BASE_URL'), 'BASE_URL row present')

assert.ok(textOf(pwdRow).includes('••••••'), `secret cell masked by default: ${JSON.stringify(textOf(pwdRow))}`)
const domText = JSON.stringify(tree)
assert.equal(domText.includes(SECRET), false, 'DOM must not contain the plaintext secret before reveal')
assert.equal(logs.some((line) => line.includes(SECRET)), false, 'console must not contain the plaintext secret')

// 4) 眼睛：只解锁这一行，再点收回
const eyeToggle = findAllIn(varRowByKey('E2E_PASSWORD'), (node) => node.props && node.props['data-e2e-var-eye'])
assert.equal(eyeToggle.length, 1, 'secret row has one eye')
await act(eyeToggle[0].props.onClick)
assert.equal(revealCalls, 1, 'eye click calls /reveal once')
const revealInputs = findAllIn(varRowByKey('E2E_PASSWORD'), (node) => node.type === 'input').map((input) => input.props.value)
assert.ok(revealInputs.includes(SECRET), 'revealed row shows the exact value')
const eyeAfterReveal = findAllIn(varRowByKey('E2E_PASSWORD'), (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined)[0]
assert.equal(textOf(eyeAfterReveal).trim(), '隐藏', 'revealed row eye button says 隐藏')
const revealValueInput = findAllIn(varRowByKey('E2E_PASSWORD'), (node) => node.type === 'input' && node.props['data-e2e-var-value'] !== undefined)[0]
assert.equal(revealValueInput.props.placeholder, 'VALUE', 'revealed value input uses VALUE placeholder')
const afterReveal = JSON.stringify(tree)
assert.equal((afterReveal.split(SECRET).length - 1), 1, 'revealed plaintext appears exactly once in DOM')
assert.ok(JSON.stringify(tree).includes('http://127.0.0.1:4517'), 'non-secret BASE_URL row stays plaintext and intact')

const eyeToggleAgain = findAllIn(varRowByKey('E2E_PASSWORD'), (node) => node.props && node.props['data-e2e-var-eye'])
await act(eyeToggleAgain[0].props.onClick)
assert.equal(revealCalls, 1, 'hiding again does not refetch /reveal')
assert.equal(JSON.stringify(tree).includes(SECRET), false, 'second click masks it again')
assert.equal(textOf(findAllIn(varRowByKey('E2E_PASSWORD'), (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined)[0]).trim(), '显示', 'masked row eye button says 显示')

// 5) 新增、编辑、删除、保存一次提交
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
assert.ok(emptyVarRow(), 'add creates one empty row')
const newRow = emptyVarRow()
const newInputs = findAllIn(newRow, (node) => node.type === 'input')
assert.equal(newInputs.length, 2, 'new row has key/value inputs')
assert.equal(findAllIn(newRow, (node) => node.props && node.props['data-e2e-var-secret'] !== undefined).length, 0, 'new row has no hide checkbox')
assert.equal(findAllIn(newRow, (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined).length, 1, 'new row has one eye toggle')
await act(() => newInputs[0].props.onChange({ target: { value: 'ZZ_UI_NEW' } }))
await act(() => newInputs[1].props.onChange({ target: { value: 'plain-ui' } }))

// 5b) 编辑已有非密行
const baseRow = varRowByKey('BASE_URL')
const baseInputs = findAllIn(baseRow, (node) => node.type === 'input' && node.props.type !== 'checkbox')
assert.equal(baseInputs.length, 2, 'BASE_URL row keeps key+value inputs')
await act(() => baseInputs[1].props.onChange({ target: { value: 'http://127.0.0.1:4517/edited' } }))

// 5c) 新增第二行再删除
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
const tempRow = emptyVarRow()
const tempInputs = findAllIn(tempRow, (node) => node.type === 'input')
await act(() => tempInputs[0].props.onChange({ target: { value: 'ZZ_TEMP' } }))
await act(() => tempInputs[1].props.onChange({ target: { value: 'tmp' } }))
const tempRemove = findAll((node) => node.props && node.props['data-e2e-var-remove'] === 'ZZ_TEMP')[0]
assert.ok(tempRemove, 'temp row renders a remove button')
await act(tempRemove.props.onClick)
assert.equal(findAll((node) => node.props && node.props['data-e2e-var-remove'] === 'ZZ_TEMP').length, 0, 'delete removes temp row')

await act(findAll((node) => node.props && 'data-e2e-var-save' in node.props)[0].props.onClick)
assert.ok(savedPayload, 'save POSTs /variables')
assert.deepEqual(savedPayload.map((e) => e.key).sort(), ['BASE_URL', 'E2E_PASSWORD', 'ZZ_UI_NEW'], 'one E2E_PASSWORD row, no duplicate')
assert.equal(savedPayload.filter((e) => e.key === 'E2E_PASSWORD').length, 1, 'password key submitted exactly once')
assert.equal(fetchLog.filter((entry) => entry.url.endsWith('variables') && entry.method === 'POST').length, 1, 'save is one POST')
assert.equal(savedPayload.find((e) => e.key === 'BASE_URL').value, 'http://127.0.0.1:4517/edited', 'edit of an existing row reaches the payload')
assert.ok(textOf(tree).includes('已保存到环境「default」的本地变量库'), 'save shows the env-aware storage message')
assert.equal(textOf(tree).includes('已保存到 .env'), false, 'old misleading .env message is gone')

// 6) 导出 .env 只生成文本
await act(clickButton('导出 .env'))
const textarea = findOne((node) => node.type === 'textarea' && node.props.readOnly === true)
assert.ok(textarea.props.value.includes('BASE_URL='), 'export textarea holds .env text')
assert.ok(textarea.props.value.includes('E2E_PASSWORD='), 'export includes the password line (plaintext by design)')

// 7) 回到用例 tab：每行仍有 Run 按钮（客户端契约：run 后刷新 state）
await act(clickButton('用例'))
assert.equal(findAll((node) => node.props && node.props['data-e2e-run']).length, CASES.length, 'run buttons per row')

// 8) t16：非法 key 保存失败时，指出行号且保留用户已填的所有行（保存后不静默消失）。
rejectInvalidSaves = true
await act(clickButton('环境变量'))
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
const badRow = emptyVarRow()
const badInputs = findAllIn(badRow, (node) => node.type === 'input')
await act(() => badInputs[0].props.onChange({ target: { value: 'api.url' } }))
await act(() => badInputs[1].props.onChange({ target: { value: 'oops' } }))
await act(findAll((node) => node.props && 'data-e2e-var-save' in node.props)[0].props.onClick)
assert.ok(textOf(tree).includes('row 4'), `server names the bad row: ${textOf(tree)}`)
assert.ok(varRowByKey('BASE_URL'), 'other rows stay on screen')
assert.ok(varRowByKey('api.url'), 'the bad row itself stays on screen')
rejectInvalidSaves = false
// 环境选择器在变量页可见
assert.equal(findAll((node) => node.props && 'data-e2e-env-select' in node.props).length, 1, 'env picker renders')
// 删掉坏行再保存：成功提示带环境名
const badRemove = findAll((node) => node.props && node.props['data-e2e-var-remove'] === 'api.url')[0]
await act(badRemove.props.onClick)
await act(findAll((node) => node.props && 'data-e2e-var-save' in node.props)[0].props.onClick)
assert.ok(textOf(tree).includes('已保存到环境「default」的本地变量库'), 'save succeeds after fixing the key')

// 9) t18：左上标题可编辑并持久化；默认是「E2E 用例 (n)」
assert.equal(textOf(findOne((node) => node.props && 'data-e2e-title' in node.props)), 'E2E 用例 (2)', 'default title with count')
await act(findAll((node) => node.props && 'data-e2e-title-edit' in node.props)[0].props.onClick)
const titleInput = findOne((node) => node.type === 'input' && node.props['data-e2e-title-input'] !== undefined)
await act(() => titleInput.props.onChange({ target: { value: '我的项目 E2E' } }))
await act(findAll((node) => node.props && 'data-e2e-title-save' in node.props)[0].props.onClick)
assert.equal(textOf(findOne((node) => node.props && 'data-e2e-title' in node.props)), '我的项目 E2E (2)', 'custom title persists across refresh')
assert.ok(savedSettings.some((s) => s && s.title === '我的项目 E2E'), 'title saved via POST /settings')

// 10) t18：环境变量切换在右上角（全局，两 tab 都在），切换写入 activeEnv
const headSelect = findOne((node) => node.props && 'data-e2e-env-select' in node.props)
assert.equal(headSelect.props.value, 'default', 'global env select starts at active env')
await act(() => headSelect.props.onChange({ target: { value: 'dev' } }))
assert.ok(fetchLog.some((e) => e.method === 'POST' && e.url.endsWith('variables') && e.body && e.body.action === 'setActive' && e.body.env === 'dev'), 'env switch persists via /variables setActive')
assert.equal(findOne((node) => node.props && 'data-e2e-env-select' in node.props).props.value, 'dev', 'global env select reflects the switch')

// 11) t18：Run All 移到用例列表上方靠右；点它重跑全部并提示失败率
await act(clickButton('用例'))
assert.equal(findAll((node) => node.props && 'data-e2e-env-select' in node.props).length, 1, 'env select visible on the cases tab too')
const runAllBar = findOne((node) => node.props && node.props['data-e2e-run-all-bar'] !== undefined)
const runAllBtn = findAllIn(runAllBar, (n) => n.type === 'button' && n.props['data-e2e-run-all'] !== undefined)
assert.equal(runAllBtn.length, 1, 'one Run All button in the bar above the case list')
const runAllIndex = JSON.stringify(tree).indexOf('data-e2e-run-all-bar')
const caseListIndex = JSON.stringify(tree).indexOf('data-e2e-case-list')
assert.ok(runAllIndex >= 0 && caseListIndex > runAllIndex, 'Run All bar renders above the case list')
await act(runAllBtn[0].props.onClick)
assert.equal(runAllCalls, 1, 'Run All POSTs /run-all')
assert.ok(textOf(tree).includes('已重跑 2/6 条：通过 1，失败 1'), 'Run All shows its summary')
assert.ok(textOf(tree).includes('超过 30%'), 'Run All surfaces the >30% stop rule')
assert.ok(textOf(tree).includes('用例总数超过 5 条'), 'Run All result text states the >5 case rule')
const runAllTitle = findOne((node) => node.props && node.props['data-e2e-run-all'] !== undefined).props.title
assert.ok(runAllTitle.includes('用例总数超过 5 条'), 'Run All button title states the >5 case rule')

// 12) t18：标题下方显示当前项目位置，可切换到其它项目并持久化
assert.equal(textOf(findOne((node) => node.props && 'data-e2e-project-path' in node.props)), 'D:/work', 'current project path shown')
await act(findAll((node) => node.props && 'data-e2e-project-edit' in node.props)[0].props.onClick)
const projInput = findOne((node) => node.type === 'input' && node.props['data-e2e-project-input'] !== undefined)
await act(() => projInput.props.onChange({ target: { value: 'D:/other-project' } }))
await act(findAll((node) => node.props && 'data-e2e-project-save' in node.props)[0].props.onClick)
assert.equal(textOf(findOne((node) => node.props && 'data-e2e-project-path' in node.props)), 'D:/other-project', 'project path updates after switch')
assert.ok(savedSettings.some((s) => s && s.repoRoot === 'D:/other-project'), 'project switch saved via POST /settings')

// 13) t20 F1：未保存草稿与报错跨 tab 保留（两个 tab 保持挂载，display:none 切换）
await act(clickButton('环境变量'))
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
const draftRow = emptyVarRow()
const draftInputs = findAllIn(draftRow, (node) => node.type === 'input')
await act(() => draftInputs[0].props.onChange({ target: { value: 'ZZ_DRAFT' } }))
await act(() => draftInputs[1].props.onChange({ target: { value: 'draft-val' } }))
await act(clickButton('用例'))
await act(clickButton('环境变量'))
assert.ok(varRowByKey('ZZ_DRAFT'), 'unsaved draft row survives tab switch')
assert.ok(JSON.stringify(varRowByKey('ZZ_DRAFT')).includes('draft-val'), 'draft value survives tab switch')

// 14) t20 F2：空白 KEY 行不提交，但报错行号映射回用户看到的表格行号
rejectInvalidSaves = true
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
const visibleRows = varRows()
const lastRow = visibleRows[visibleRows.length - 1]
const badRowInputs = findAllIn(lastRow, (node) => node.type === 'input')
await act(() => badRowInputs[0].props.onChange({ target: { value: 'bad.key' } }))
await act(() => badRowInputs[1].props.onChange({ target: { value: 'x' } }))
await act(findAll((node) => node.props && 'data-e2e-var-save' in node.props)[0].props.onClick)
assert.ok(textOf(tree).includes('row 6'), `error names the visible row: ${textOf(tree)}`)
assert.ok(textOf(tree).includes('bad.key'), 'error keeps the key name')
assert.equal(textOf(tree).includes('row 5'), false, 'error does not name the submitted-only row number')
rejectInvalidSaves = false
const badRemove2 = findAll((node) => node.props && node.props['data-e2e-var-remove'] === 'bad.key')[0]
await act(badRemove2.props.onClick)
const blankRemove = findAll((node) => node.props && node.props['data-e2e-var-remove'] === '')[0]
await act(blankRemove.props.onClick)
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
await act(findAll((node) => node.props && 'data-e2e-var-save' in node.props)[0].props.onClick)
assert.ok(textOf(tree).includes('已保存到环境'), 'save succeeds after fixing the table')
assert.equal(emptyVarRow(), undefined, 'blank draft row is cleared after a successful save')
assert.equal(textOf(tree).includes('invalid variable key'), false, 'previous error is cleared after a successful save')

// 15) t20 F1：切换环境、删除环境都会清空未保存草稿
const headerSelect = () => findOne((node) => node.props && 'data-e2e-env-select' in node.props)
await act(() => headerSelect().props.onChange({ target: { value: 'dev' } }))
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
const draft2 = emptyVarRow()
const draft2Inputs = findAllIn(draft2, (node) => node.type === 'input')
await act(() => draft2Inputs[0].props.onChange({ target: { value: 'ZZ_DRAFT2' } }))
assert.ok(varRowByKey('ZZ_DRAFT2'), 'draft row exists before env switch')
await act(() => headerSelect().props.onChange({ target: { value: 'default' } }))
assert.equal(varRowByKey('ZZ_DRAFT2'), undefined, 'switching env clears the unsaved draft')
assert.ok(varRowByKey('ZZ_DRAFT'), 'previously saved row reloads from the store')
await act(() => headerSelect().props.onChange({ target: { value: 'dev' } }))
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
const draft3 = emptyVarRow()
const draft3Inputs = findAllIn(draft3, (node) => node.type === 'input')
await act(() => draft3Inputs[0].props.onChange({ target: { value: 'ZZ_DRAFT3' } }))
await act(findAll((node) => node.props && 'data-e2e-env-delete' in node.props)[0].props.onClick)
await act(findAll((node) => node.props && 'data-e2e-env-delete-confirm' in node.props)[0].props.onClick)
assert.equal(varRowByKey('ZZ_DRAFT3'), undefined, 'deleting the env clears the unsaved draft')
await act(() => headerSelect().props.onChange({ target: { value: 'default' } }))

// 16) t22：Run All 条提到两个 view 之外 —— 切到环境变量 tab 后仍存在，且无 display:none 祖先
const runAllChain = findPathTo((node) => node.props && 'data-e2e-run-all' in node.props)
assert.ok(runAllChain, 'Run All button still rendered on the vars tab')
assert.equal(runAllChain.some((node) => node.props && node.props.style && node.props.style.display === 'none'), false, 'Run All has no display:none ancestor on the vars tab')
const barChain = findPathTo((node) => node.props && node.props['data-e2e-run-all-bar'] !== undefined)
assert.ok(barChain, 'Run All bar rendered on the vars tab')
assert.equal(barChain.some((node) => node.props && node.props.style && node.props.style.display === 'none'), false, 'Run All bar has no display:none ancestor')

// 17) t28：变量表隐藏控制只有眼睛按钮 —— 无勾选框、每行都有内联 SVG 眼睛+「显示/隐藏」文案、操作列一行不换行、表头为「隐藏」。
await act(clickButton('环境变量'))
const opsHead = findOne((node) => node.props && 'data-e2e-var-ops-head' in node.props)
assert.equal(textOf(opsHead).trim(), '隐藏', 'operation column header renamed to 隐藏')
assert.equal(JSON.stringify(tree).includes('🙈'), false, 'no monkey emoji in variables table')
assert.equal(JSON.stringify(tree).includes('👁'), false, 'no eye emoji in variables table')
assert.equal(findAll((node) => node.props && node.props['data-e2e-var-secret'] !== undefined).length, 0, 'no hide checkbox anywhere in the variables table')
const pwdRow2 = varRowByKey('E2E_PASSWORD')
assert.ok(textOf(pwdRow2).includes('••••••'), 'E2E_PASSWORD starts masked')
const eyeBtns = findAllIn(pwdRow2, (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined)
assert.equal(eyeBtns.length, 1, 'secret row has exactly one eye button')
assert.ok(findAllIn(eyeBtns[0], (node) => node.type === 'svg').length >= 1, 'eye button uses an inline SVG icon')
assert.equal(textOf(eyeBtns[0]).trim(), '显示', 'masked row eye button says 显示')
assert.equal(findAll((node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined).length, varRows().length, 'every row has an eye button')
const opsCells = findAll((node) => node.type === 'td' && node.props && node.props.style && node.props.style.whiteSpace === 'nowrap' && JSON.stringify(node).includes('data-e2e-var-eye'))
assert.equal(opsCells.length, varRows().length, 'every operations cell has nowrap style')

// 普通行点眼睛：隐藏（掩码，按钮变「显示」）→ 再点恢复明文（值为已输入的 plain-ui）。
const plainRow = varRowByKey('ZZ_UI_NEW')
assert.equal(findAllIn(plainRow, (node) => node.type === 'input' && node.props['data-e2e-var-value'] !== undefined).length, 1, 'plain row renders editable input')
const plainEye = findAllIn(plainRow, (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined)[0]
assert.equal(textOf(plainEye).trim(), '隐藏', 'plain row eye button says 隐藏 while plaintext is visible')
await act(plainEye.props.onClick)
const plainRowHidden = varRowByKey('ZZ_UI_NEW')
assert.ok(textOf(plainRowHidden).includes('••••••'), 'clicking eye masks the row')
assert.equal(findAllIn(plainRowHidden, (node) => node.type === 'input' && node.props['data-e2e-var-value'] !== undefined).length, 0, 'hidden row renders no value input')
assert.equal(textOf(findAllIn(plainRowHidden, (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined)[0]).trim(), '显示', 'hidden row eye button says 显示')
await act(findAllIn(plainRowHidden, (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined)[0].props.onClick)
const plainRowShown = varRowByKey('ZZ_UI_NEW')
assert.equal(textOf(plainRowShown).includes('••••••'), false, 'second eye click shows plaintext again')
const plainShownInput = findAllIn(plainRowShown, (node) => node.type === 'input' && node.props['data-e2e-var-value'] !== undefined)[0]
assert.equal(plainShownInput.props.value, 'plain-ui', 'second eye click keeps the loaded value')
assert.equal(textOf(findAllIn(plainRowShown, (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined)[0]).trim(), '隐藏', 'shown row eye button says 隐藏')

// PASSWORD 命名的新增行默认 secret:false（明文），保存后仍为明文（不再按名字自动隐藏）。
await act(findAll((node) => node.props && 'data-e2e-var-add' in node.props)[0].props.onClick)
const pwPlainRow = emptyVarRow()
assert.equal(findAllIn(pwPlainRow, (node) => node.type === 'button' && node.props['data-e2e-var-eye'] !== undefined).length, 1, 'new row has an eye button')
const pwPlainInputs = findAllIn(pwPlainRow, (node) => node.type === 'input')
assert.equal(pwPlainInputs.length, 2, 'new row has key + value inputs (no checkbox)')
await act(() => pwPlainInputs[0].props.onChange({ target: { value: 'PASSWORD_PLAIN' } }))
await act(() => pwPlainInputs[1].props.onChange({ target: { value: 'plain-pw' } }))
await act(findAll((node) => node.props && 'data-e2e-var-save' in node.props)[0].props.onClick)
const pwPlainSaved = varRowByKey('PASSWORD_PLAIN')
assert.ok(JSON.stringify(pwPlainSaved).includes('plain-pw'), 'PASSWORD-like key saved with explicit secret:false stays plaintext')
assert.equal(textOf(pwPlainSaved).includes('••••••'), false)
assert.equal(savedPayload.find((e) => e.key === 'PASSWORD_PLAIN').secret, false, 'save payload carries explicit secret:false')
assert.equal(savedPayload.find((e) => e.key === 'E2E_PASSWORD').secret, true, 'save payload carries explicit secret:true')

// 18) t26：提示词 tab —— 默认提示词、保存自定义、恢复默认。
await act(clickButton('提示词'))
const promptArea = findOne((node) => node.type === 'textarea' && node.props['data-e2e-prompt-input'] !== undefined)
assert.ok(promptArea.props.value.includes('DEFAULT PROMPT'), 'default prompt is loaded into the editor')
assert.ok(textOf(tree).includes('默认提示词'), 'state says default prompt is active')
await act(() => promptArea.props.onChange({ target: { value: '自定义 E2E 提示词' } }))
await act(findAll((node) => node.props && 'data-e2e-prompt-save' in node.props)[0].props.onClick)
assert.ok(promptCalls.some((b) => b && b.prompt === '自定义 E2E 提示词'), 'prompt save POSTs /prompt')
assert.ok(textOf(tree).includes('已保存提示词'), 'prompt save shows confirmation')
assert.ok(textOf(tree).includes('自定义提示词'), 'state flips to custom prompt')
await act(findAll((node) => node.props && 'data-e2e-prompt-reset' in node.props)[0].props.onClick)
assert.ok(promptCalls.some((b) => b && b.reset === true), 'prompt reset POSTs {reset:true}')
assert.ok(textOf(tree).includes('已恢复默认提示词'), 'prompt reset shows confirmation')
assert.ok(findOne((node) => node.type === 'textarea' && node.props['data-e2e-prompt-input'] !== undefined).props.value.includes('DEFAULT PROMPT'), 'editor shows default after reset')

console.log(JSON.stringify({
  ok: true,
  tabs: tabLabels,
  rows: rowIds,
  secretRows: 1,
  revealCalls,
  savedKeys: savedPayload.map((e) => e.key),
  plaintextInDomBeforeReveal: false,
  logLines: logs.length,
}, null, 2))
console.log('t12-ui(逻辑检查，非真实UI): OK')

// t16 起行钩子用稳定 uuid（React key 必须稳定，否则输入丢焦点），
// 测试按「行里 KEY 输入框的值」认行，不再依赖钩子等于 KEY。
function varRows() {
  return findAll((n) => n.type === 'tr' && n.props && n.props['data-e2e-var-row'] !== undefined)
}
function varRowByKey(key) {
  return varRows().find((row) => findAllIn(row, (n) => n.type === 'input' && n.props.value === key).length > 0)
}
function emptyVarRow() {
  return varRows().find((row) => findAllIn(row, (n) => n.type === 'input' && n.props.value === '').length > 0)
}

function findAllIn(node, pred) {
  const found = []
  walk(node, (n) => { if (n.type && pred(n)) found.push(n) })
  return found
}
function clickCase(id) {
  return findOne((node) => node.props && node.props['data-e2e-case-toggle'] === id).props.onClick
}

function findPathTo(pred, node = tree, chain = []) {
  if (node == null) return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findPathTo(pred, child, chain)
      if (found) return found
    }
    return null
  }
  if (typeof node !== 'object') return null
  const nextChain = [...chain, node]
  if (node.type && pred(node)) return nextChain
  for (const child of node.children || []) {
    const found = findPathTo(pred, child, nextChain)
    if (found) return found
  }
  return null
}
