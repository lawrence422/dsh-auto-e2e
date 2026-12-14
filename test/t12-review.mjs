// t12 复审脚本：证据/保真度/变量即时生效（独立于被审代码里的自测）。
// 用假 ctx 注册真实 routes，模拟 HTTP 调用；临时用例与 store 均备份恢复。
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'

const routes = []
const ctx = {
  logger: { info() {}, warn() {} },
  effect(fn) { fn() },
  webServer: { register(route) { routes.push(route); return () => {} } },
}
apply(ctx)
const byPath = new Map(routes.map((r) => [r.path, r]))

function call(path, { method = 'GET', body = null } = {}) {
  const route = byPath.get(path)
  assert.ok(route, `route missing: ${path}`)
  return new Promise((resolve, reject) => {
    const chunks = []
    const req = {
      method, url: path, socket: { remoteAddress: '127.0.0.1' }, headers: {},
      on(event, handler) {
        if (event === 'data' && body !== null) handler(Buffer.from(JSON.stringify(body)))
        if (event === 'end') handler()
        return req
      },
      destroy() { reject(new Error('request destroyed')) },
    }
    const res = {
      statusCode: 0, body: '',
      writeHead(status) { this.statusCode = status },
      end(payload) { this.body += payload ?? ''; resolve({ status: this.statusCode, body: this.body }) },
    }
    route.handler(req, res).catch(reject)
  })
}
async function jsonCall(path, opts) {
  const res = await call(path, opts)
  return JSON.parse(res.body)
}

const CASES_DIR = 'D:/work/.dsh-auto-e2e/cases'
const STORE = 'C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json'
const PROJECT_CASES = 'D:/work/.dsh-auto-e2e'
const evidence = []
const cleanup = []

try {
  // 1) 保真度：用例的 checks 一条不少地出现在运行结果里，且步骤数一致
  const state = await jsonCall('/api/auto-e2e/state')
  const smoke = state.cases.find((c) => c.id === 'homepage-smoke')
  assert.ok(smoke, 'homepage-smoke exists')
  const run = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: 'homepage-smoke' } })).run
  assert.equal(run.outcome, '通过验证', JSON.stringify(run.failedStep || run))
  evidence.push({ check: 'homepage-smoke outcome', outcome: run.outcome })
  const caseChecks = JSON.parse(readFileSync(join(CASES_DIR, 'homepage-smoke.json'), 'utf8')).checks
  assert.equal(run.checkResults.length, caseChecks.length, 'every declared check yields a result')
  assert.deepEqual(run.checkResults.map((c) => c.id).sort(), caseChecks.map((c) => c.id).sort(), 'check ids preserved')
  assert.equal(run.checkResults.every((c) => typeof c.ok === 'boolean'), true, 'each check carries ok')
  assert.ok(typeof run.durationMs === 'number' && run.durationMs > 0, 'durationMs measured')
  assert.ok(typeof run.totalMs === 'number' && run.totalMs >= run.durationMs, 'totalMs wraps durationMs')
  assert.ok(typeof run.batchMs === 'number' && run.batchMs > 0, 'batchMs measured')
  evidence.push({ check: 'fidelity', checks: run.checkResults.map((c) => `${c.id}:${c.kind}:${c.ok}`), durationMs: run.durationMs, totalMs: run.totalMs, batchMs: run.batchMs })
  cleanup.push(() => run.runId && rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${run.runId}.json`), { force: true }))

  // 2) 真断言没被丢：写一条必然失败的检查，必须判不通过并落失败证据
  const badId = 'zz-t12-fidelity-bad'
  writeFileSync(join(CASES_DIR, `${badId}.json`), JSON.stringify({
    schemaVersion: 1, id: badId, name: 'fidelity-bad', expect: 'diag', format: 'batch',
    steps: [['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page-red.html']],
    checks: [{ id: 'c1', kind: 'screenshot', spec: { baseline: 'baselines/homepage-smoke/c3.png', maxMismatchPct: 0.5 } }],
    retries: 0, status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }, null, 2) + '\n')
  cleanup.push(() => rmSync(join(CASES_DIR, `${badId}.json`), { force: true }))
  const bad = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: badId } })).run
  assert.equal(bad.outcome, '不通过', 'a failing assertion must fail the run')
  assert.equal(bad.checkResults.filter((c) => c.ok === false).length, 1, 'failed check reported')
  assert.ok(bad.evidenceDir && existsSync(join(bad.evidenceDir, 'batch.json')), 'failure keeps batch evidence')
  evidence.push({ check: 'failing assertion', outcome: bad.outcome, failed: bad.checkResults.map((c) => `${c.id}:${c.ok}`) })
  cleanup.push(() => bad.evidenceDir && rmSync(bad.evidenceDir, { recursive: true, force: true }))

  // 2b) 保真度观察：声明了 dom_text 检查、却没有对应 wait 步骤时，执行端把它当「已编译进 wait」静默通过。
  const vacId = 'zz-t12-vacuous-check'
  writeFileSync(join(CASES_DIR, `${vacId}.json`), JSON.stringify({
    schemaVersion: 1, id: vacId, name: 'vacuous-check', expect: 'diag', format: 'batch',
    steps: [['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html']],
    checks: [{ id: 'c1', kind: 'dom_text', spec: { text: '这段文字不存在_zz' } }],
    retries: 0, status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }, null, 2) + '\n')
  cleanup.push(() => rmSync(join(CASES_DIR, `${vacId}.json`), { force: true }))
  const vac = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: vacId } })).run
  evidence.push({ check: 'dom_text without a wait step', outcome: vac.outcome, detail: vac.checkResults?.[0]?.detail })
  cleanup.push(() => { vac.runId && rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${vac.runId}.json`), { force: true }); if (vac.evidenceDir) rmSync(vac.evidenceDir, { recursive: true, force: true }) })

  // 3) 变量即时生效：新增 → 运行注入成功；删除 → 同一用例再跑失败（占位符不再被替换）
  const storeBackup = existsSync(STORE) ? readFileSync(STORE, 'utf8') : null
  cleanup.push(() => { if (storeBackup !== null) writeFileSync(STORE, storeBackup); else rmSync(STORE, { force: true }) })
  const varId = 'zz-t12-var-live'
  writeFileSync(join(CASES_DIR, `${varId}.json`), JSON.stringify({
    schemaVersion: 1, id: varId, name: 'var-live', expect: 'diag', format: 'batch',
    steps: [
      ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
      ['eval', 'document.getElementById("heading").textContent = "${T12_LIVE_VAR}"'],
      ['wait', '--text', 'T12_LIVE_VALUE', '--timeout', '3000'],
    ],
    checks: [{ id: 'c1', kind: 'dom_text', step: 2, spec: { text: 'T12_LIVE_VALUE', timeoutMs: 3000 } }],
    retries: 0, status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }, null, 2) + '\n')
  cleanup.push(() => rmSync(join(CASES_DIR, `${varId}.json`), { force: true }))

  await jsonCall('/api/auto-e2e/variables', { method: 'POST', body: { entries: [{ key: 'T12_LIVE_VAR', value: 'T12_LIVE_VALUE' }] } })
  const live = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: varId } })).run
  assert.equal(live.outcome, '通过验证', 'saved variable is injected into the next run')
  cleanup.push(() => { rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${live.runId}.json`), { force: true }); if (live.evidenceDir) rmSync(live.evidenceDir, { recursive: true, force: true }) })
  evidence.push({ check: 'variable add takes effect', outcome: live.outcome })

  await jsonCall('/api/auto-e2e/variables', { method: 'POST', body: { entries: [] } })
  const afterDelete = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: varId } })).run
  assert.equal(afterDelete.outcome, '不通过', 'deleted variable is no longer injected')
  cleanup.push(() => { rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${afterDelete.runId}.json`), { force: true }); if (afterDelete.evidenceDir) rmSync(afterDelete.evidenceDir, { recursive: true, force: true }) })
  evidence.push({ check: 'variable delete takes effect', outcome: afterDelete.outcome })

  // 4) 口径核对（如实记录，不作为通过条件强行判）：项目树里没有 .env、也没有 .gitignore
  evidence.push({
    check: 'env contract observation',
    projectEnvExists: existsSync(join(PROJECT_CASES, '.env')),
    projectGitignoreExists: existsSync(join(PROJECT_CASES, '.gitignore')),
    pluginStore: STORE,
  })

  console.log(JSON.stringify({ ok: true, evidence }, null, 2))
  console.log('t12-review: OK')
} finally {
  for (const fn of cleanup.reverse()) { try { fn() } catch { /* best effort */ } }
}
