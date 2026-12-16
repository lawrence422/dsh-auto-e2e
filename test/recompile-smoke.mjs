// expect 编辑 → 保存 → 调用模型（单轮、用提示词）→ 校验并写回 steps/checks 的路由测试。
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'dsh-auto-e2e-recompile-'))
const home = join(tmp, 'home')
const proj = join(tmp, 'proj')
const casesDir = join(proj, '.dsh-auto-e2e', 'cases')
mkdirSync(casesDir, { recursive: true })
mkdirSync(join(home, '.dsh', 'dsh-auto-e2e'), { recursive: true })
process.env.DSH_HOME = join(home, '.dsh')
process.env.DSH_AUTO_E2E_ROOT = proj

const caseFile = join(casesDir, 'recompile-demo.json')
const seedCase = {
  schemaVersion: 1,
  id: 'recompile-demo',
  name: 'recompile demo',
  expect: '旧的 expect',
  format: 'batch',
  steps: [['open', '${BASE_URL}/page.html']],
  checks: [{ id: 'c1', kind: 'dom_text', step: 0, spec: { text: '旧文案', timeoutMs: 3000 } }],
  tags: [], files: [], bugRefs: [],
  status: '通过验证', autoFixDisabled: false, pendingRecompile: false,
  createdAt: '2026-12-16T00:00:00.000Z', updatedAt: '2026-12-16T00:00:00.000Z', history: [],
}
writeFileSync(caseFile, JSON.stringify(seedCase, null, 2) + '\n')

// 自定义提示词（验证保存 expect 后用插件提示词调用模型）。
writeFileSync(join(home, '.dsh', 'dsh-auto-e2e', 'prompt.json'), JSON.stringify({ prompt: 'CUSTOM-PROMPT-MARKER' }))

const routes = []
const llmCalls = []
let llmBehavior = 'ok'
let llmPayload = null
const ctx = {
  logger: { info() {}, warn() {} },
  effect(fn) { fn() },
  webServer: { register(route) { routes.push(route); return () => {} } },
  agentDefaultModel: { currentSelection() { return { provider: 'fake-provider', model: 'fake-model', reasoningEffort: 'high' } } },
  llm: {
    stream(options) {
      llmCalls.push(options)
      if (llmBehavior === 'throw') throw new Error('adapter exploded')
      if (llmBehavior === 'errorfinish') {
        return (async function* () {
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'rate limit hit' } } }
        })()
      }
      const text = llmBehavior === 'badjson' ? 'not json at all' : '```json\n' + JSON.stringify(llmPayload) + '\n```'
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: text.slice(0, 10) }
        yield { type: 'text-delta', index: 0, text: text.slice(10) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  },
}

const { apply } = await import('../index.js')
apply(ctx)

function call(path, { method = 'GET', query = '', body = null } = {}) {
  const route = routes.find((r) => r.path === path)
  assert.ok(route, `route missing: ${path}`)
  return new Promise((resolve, reject) => {
    const raw = body === null ? '' : JSON.stringify(body)
    const req = {
      method,
      url: path + query,
      socket: { remoteAddress: '127.0.0.1' },
      headers: {},
      on(event, handler) {
        if (event === 'data' && raw !== '') handler(Buffer.from(raw))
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

try {
  // 1. 成功路径：保存 expect → 用提示词调用模型（单轮无工具）→ 校验并写回
  llmPayload = {
    steps: [['open', '${BASE_URL}/page.html'], ['wait', '--text', '新文案', '--timeout', '5000']],
    checks: [
      { id: 'c1', kind: 'dom_text', step: 1, spec: { text: '新文案', timeoutMs: 5000 } },
      { id: 'c1', kind: 'network', spec: { url: '${BASE_URL}/api/items', assert: 'data.status === 200' } },
    ],
  }
  const okRes = await call('/api/auto-e2e/recompile', { method: 'POST', body: { id: 'recompile-demo', expect: '新的 expect：页面展示新文案' } })
  const okBody = JSON.parse(okRes.body)
  assert.equal(okRes.status, 200, okRes.body)
  assert.equal(okBody.ok, true)
  assert.equal(okBody.saved, true)
  assert.equal(okBody.recompiled, true, JSON.stringify(okBody))
  assert.equal(okBody.model, 'fake-provider/fake-model')
  assert.equal(llmCalls.length, 1)
  const call0 = llmCalls[0]
  assert.equal(call0.provider, 'fake-provider')
  assert.equal(call0.model, 'fake-model')
  assert.equal(call0.reasoningEffort, 'high')
  assert.ok(call0.system.includes('CUSTOM-PROMPT-MARKER'), 'uses the editable prompt')
  assert.ok(call0.system.includes('只输出一个 JSON 对象'))
  assert.equal(call0.tools, undefined, 'one-shot call offers no tools')
  assert.equal(call0.messages.length, 1)
  assert.ok(call0.messages[0].content[0].text.includes('新的 expect：页面展示新文案'))
  const after = JSON.parse(readFileSync(caseFile, 'utf8'))
  assert.equal(after.expect, '新的 expect：页面展示新文案')
  assert.equal(after.pendingRecompile, false)
  assert.equal(after.status, '未运行')
  assert.deepEqual(after.steps, llmPayload.steps)
  assert.equal(after.checks.length, 2)
  assert.equal(after.checks[0].id, 'c1')
  assert.notEqual(after.checks[1].id, 'c1', 'duplicate check ids get a unique suffix')
  assert.equal(after.checks[1].kind, 'network')

  // 2. 模型失败（抛错）：expect 已保存，旧 steps/checks 保留，pendingRecompile=true，返回 warning 不抛
  const beforeFail = JSON.parse(readFileSync(caseFile, 'utf8'))
  llmBehavior = 'throw'
  const failRes = await call('/api/auto-e2e/recompile', { method: 'POST', body: { id: 'recompile-demo', expect: '第二次 expect' } })
  const failBody = JSON.parse(failRes.body)
  assert.equal(failRes.status, 200, failRes.body)
  assert.equal(failBody.saved, true)
  assert.equal(failBody.recompiled, false)
  assert.match(failBody.warning, /模型调用失败/)
  const afterFail = JSON.parse(readFileSync(caseFile, 'utf8'))
  assert.equal(afterFail.expect, '第二次 expect')
  assert.equal(afterFail.pendingRecompile, true)
  assert.deepEqual(afterFail.steps, beforeFail.steps)
  assert.deepEqual(afterFail.checks, beforeFail.checks)

  // 3. 模型返回非法 JSON：同样保留旧 steps/checks
  llmBehavior = 'badjson'
  const badRes = await call('/api/auto-e2e/recompile', { method: 'POST', body: { id: 'recompile-demo', expect: '第三次 expect' } })
  const badBody = JSON.parse(badRes.body)
  assert.equal(badBody.recompiled, false)
  assert.match(badBody.warning, /JSON/)
  assert.equal(JSON.parse(readFileSync(caseFile, 'utf8')).expect, '第三次 expect')

  // 4. 模型 finish=error：视为失败
  llmBehavior = 'errorfinish'
  const errRes = await call('/api/auto-e2e/recompile', { method: 'POST', body: { id: 'recompile-demo', expect: '第四次 expect' } })
  const errBody = JSON.parse(errRes.body)
  assert.equal(errBody.recompiled, false)
  assert.match(errBody.warning, /模型调用失败/)

  // 5. 参数守卫：空 expect / 不存在 id → 4xx
  const emptyRes = await call('/api/auto-e2e/recompile', { method: 'POST', body: { id: 'recompile-demo', expect: '   ' } })
  assert.equal(emptyRes.status, 400)
  const missingRes = await call('/api/auto-e2e/recompile', { method: 'POST', body: { id: 'nope', expect: 'x' } })
  assert.equal(missingRes.status, 404)

  console.log('recompile-smoke: OK')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
