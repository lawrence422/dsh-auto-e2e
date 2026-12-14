// t13/t14 复审：F5（dom_text 不得空转）的独立证据，不依赖 builder 的 zz-dom-blocked。
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  return new Promise((resolve, reject) => {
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
      end(payload) { this.body += payload ?? ''; resolve(this.body) },
    }
    route.handler(req, res).catch(reject)
  })
}
const jsonCall = async (p, o) => JSON.parse(await call(p, o))

const CASES_DIR = 'D:/work/.dsh-auto-e2e/cases'
const cleanup = []
const page = 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'
const base = (id) => ({
  schemaVersion: 1, id, name: id, expect: 'diag', format: 'batch',
  retries: 0, status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
})
function writeCase(id, steps, checks) {
  writeFileSync(join(CASES_DIR, `${id}.json`), JSON.stringify({ ...base(id), steps, checks }, null, 2) + '\n')
  cleanup.push(() => rmSync(join(CASES_DIR, `${id}.json`), { force: true }))
}
function trackRun(run) {
  if (!run) return
  cleanup.push(() => {
    run.runId && rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${run.runId}.json`), { force: true })
    run.evidenceDir && rmSync(run.evidenceDir, { recursive: true, force: true })
  })
}
const out = []

try {
  // 1) 有 dom_text、但没有对应 wait --text：必须不通过 + blocked（不得静默 ok:true）
  writeCase('zz-t14-no-wait', [['open', page]],
    [{ id: 'c1', kind: 'dom_text', spec: { text: '商品列表' } }])
  const noWait = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: 'zz-t14-no-wait' } })).run
  trackRun(noWait)
  assert.equal(noWait.outcome, '不通过', `no-wait dom_text must fail, got ${noWait.outcome}`)
  assert.equal(noWait.checksPassed, false, 'checksPassed=false')
  const blocked = noWait.checkResults.find((c) => c.id === 'c1')
  assert.equal(blocked.ok, false, 'dom_text ok must be false')
  assert.ok(/blocked: dom_text/.test(String(blocked.detail)), `detail marks blocked: ${blocked.detail}`)
  assert.ok(/no matching `wait --text` step/.test(String(blocked.detail)), 'detail says no wait step')
  out.push({ case: 'dom_text without wait step', outcome: noWait.outcome, check: blocked })

  // 2) 有 wait --text 且文本匹配：真执行，detail 指向该步骤
  writeCase('zz-t14-with-wait', [
    ['open', page],
    ['wait', '--text', '商品列表', '--timeout', '8000'],
  ], [{ id: 'c1', kind: 'dom_text', step: 1, spec: { text: '商品列表', timeoutMs: 8000 } }])
  const withWait = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: 'zz-t14-with-wait' } })).run
  trackRun(withWait)
  assert.equal(withWait.outcome, '通过验证', `wait-backed dom_text passes: ${JSON.stringify(withWait.failedStep || withWait.checkResults)}`)
  const checked = withWait.checkResults.find((c) => c.id === 'c1')
  assert.equal(checked.ok, true, 'wait-backed check ok')
  assert.ok(/checked by `wait --text` step #1/.test(String(checked.detail)), `detail names the step: ${checked.detail}`)
  out.push({ case: 'dom_text backed by wait step', outcome: withWait.outcome, check: checked })

  // 3) check.step 缺省时按文本兜底到 wait 步骤（不误判 blocked）
  writeCase('zz-t14-fallback', [
    ['open', page],
    ['wait', '--text', '商品列表', '--timeout', '8000'],
  ], [{ id: 'c1', kind: 'dom_text', spec: { text: '商品列表' } }])
  const fallback = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: 'zz-t14-fallback' } })).run
  trackRun(fallback)
  assert.equal(fallback.outcome, '通过验证', 'text fallback finds the wait step')
  assert.ok(/step #1/.test(String(fallback.checkResults[0].detail)), `fallback names step #1: ${fallback.checkResults[0].detail}`)
  out.push({ case: 'dom_text text fallback', outcome: fallback.outcome, check: fallback.checkResults[0] })

  // 4) homepage-smoke：三条 check 仍全部执行、判定不变、c1 指向 wait 步骤
  const smoke = (await jsonCall('/api/auto-e2e/run', { method: 'POST', body: { id: 'homepage-smoke' } })).run
  trackRun(smoke)
  assert.equal(smoke.outcome, '通过验证', 'homepage-smoke still passes')
  assert.deepEqual(smoke.checkResults.map((c) => c.id), ['c1', 'c2', 'c3'], 'all three checks still execute')
  assert.ok(/checked by `wait --text` step #1/.test(String(smoke.checkResults[0].detail)), 'c1 points at wait step #1')
  out.push({ case: 'homepage-smoke', outcome: smoke.outcome, checks: smoke.checkResults })

  // 5) F7：client 源码文案与真实存储一致（面板断言见 test/t12-ui.mjs）
  const clientSrc = readFileSync('D:/work/dsh-auto-e2e/client.js', 'utf8')
  assert.ok(clientSrc.includes('已保存到环境「'), 'client shows the env-aware storage message')
  assert.equal(clientSrc.includes('已保存到 .env'), false, 'old misleading text removed')
  out.push({ case: 'F7 message', ok: true })

  console.log(JSON.stringify({ ok: true, evidence: out }, null, 2))
  console.log('t13-f5: OK')
} finally {
  for (const fn of cleanup.reverse()) { try { fn() } catch { /* best effort */ } }
}
