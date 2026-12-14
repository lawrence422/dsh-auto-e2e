// 路由级自测：假 ctx 注册真实 routes，再用假 req/res 调 handler。
// 覆盖：state 倒序、变量打码、run 真跑浏览器、响应里没有明文密码。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
// 6 routes：variables 的 GET/POST 按 method 合并在同一路径上，reveal 为 t10 新增。
assert.equal(routes.length, 6)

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
    ] },
  })
  const saved = JSON.parse(savedRes.body)
  assert.equal(savedRes.status, 200, savedRes.body)
  assert.equal(saved.entries.filter((entry) => entry.key === 'ZZ_SMOKE_PASSWORD').length, 1, 'password key appears exactly once')
  const secretEntry = saved.entries.find((entry) => entry.key === 'ZZ_SMOKE_PASSWORD')
  assert.equal(secretEntry.secret, true)
  assert.equal(secretEntry.masked, '••••••')
  assert.ok(!JSON.stringify(saved).includes('pa$$'), 'no plaintext secret in variables response')
  const onDisk = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.equal(onDisk.schemaVersion, 2, 'store migrated to the per-env shape')
  assert.equal(onDisk.envs.default.ZZ_SMOKE_PASSWORD, 'pa$$ "quoted"\n', 'one local store holds the exact value (newline included)')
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
console.log('routes-smoke: OK')
