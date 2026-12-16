// t16 复现/自测：变量按环境存储 + 非法 key 保存失败 + store 权威（legacy 不再回显）。
import assert from 'node:assert/strict'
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
assert.equal(routes.length, 10)

function call(path, { method = 'GET', query = '', body = null } = {}) {
  const route = byPath.get(path)
  assert.ok(route, `route missing: ${path}`)
  return new Promise((resolve, reject) => {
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
      statusCode: 0, body: '',
      writeHead(status, headers) { this.statusCode = status; this.headers = headers },
      end(payload) { this.body += payload ?? ''; resolve({ status: this.statusCode, body: this.body }) },
    }
    route.handler(req, res).catch(reject)
  })
}

const getVars = async (env) => JSON.parse((await call('/api/auto-e2e/variables', { query: env ? `?env=${env}` : '' })).body)
const postVars = async (payload) => call('/api/auto-e2e/variables', { method: 'POST', body: payload })

const STORE = internals.storeFile
const backup = existsSync(STORE) ? readFileSync(STORE, 'utf8') : null
try {
  // 1) 空库：三个默认环境，active=default（显式写空 store，避免首次运行从 legacy 导入干扰）
  rmSync(STORE, { force: true })
  writeFileSync(STORE, JSON.stringify({ schemaVersion: 2, activeEnv: 'default', envs: { default: {}, dev: {}, test: {} } }))
  let vars = await getVars()
  assert.deepEqual(vars.envs.sort(), ['default', 'dev', 'test'])
  assert.equal(vars.activeEnv, 'default')
  assert.deepEqual(vars.entries, [])

  // 2) 合法保存 → GET 立刻回读（t16 根因 b 的证明）
  let res = await postVars({ entries: [
    { key: 'API_URL', value: 'https://example.test' },
    { key: 'BAZ_TOKEN', value: 'tok-123' },
  ] })
  assert.equal(res.status, 200)
  vars = await getVars()
  assert.equal(vars.entries.find((e) => e.key === 'API_URL').value, 'https://example.test')
  assert.equal(vars.entries.find((e) => e.key === 'BAZ_TOKEN').masked, '••••••')
  let disk = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.equal(disk.schemaVersion, 3)
  assert.deepEqual(disk.envs.default.API_URL, { value: 'https://example.test', secret: false })

  // 3) 非法 key → 400 且指出行号，且不丢其它行（t16 根因 a）
  res = await postVars({ entries: [
    { key: 'API_URL', value: 'https://example.test' },
    { key: 'api.url', value: 'oops' },
  ] })
  assert.equal(res.status, 400)
  const refusal = JSON.parse(res.body)
  assert.equal(refusal.ok, false)
  assert.ok(/row 2/.test(refusal.error), `row index named: ${refusal.error}`)
  assert.ok(refusal.error.includes('api.url'))
  vars = await getVars()
  assert.equal(vars.entries.find((e) => e.key === 'API_URL').value, 'https://example.test')

  // 4) v1 平铺 store 迁移：读到旧值，且保存后 legacy 不再混入
  writeFileSync(STORE, JSON.stringify({ schemaVersion: 1, vars: { LEGACY_KEY: 'legacy-value' } }))
  vars = await getVars()
  assert.equal(vars.entries.find((e) => e.key === 'LEGACY_KEY').value, 'legacy-value')
  assert.equal(JSON.parse(readFileSync(STORE, 'utf8')).schemaVersion, 3)
  res = await postVars({ entries: [{ key: 'LEGACY_KEY', value: 'replaced' }] })
  assert.equal(res.status, 200)
  disk = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.deepEqual(Object.keys(disk.envs.default), ['LEGACY_KEY'])
  assert.deepEqual(disk.envs.default.LEGACY_KEY, { value: 'replaced', secret: false })

  // 5) 环境隔离：同名 key 在两个环境互不串
  res = await postVars({ action: 'setActive', env: 'dev' })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).activeEnv, 'dev')
  res = await postVars({ action: 'createEnv', env: 'staging' })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).activeEnv, 'staging')
  res = await postVars({ action: 'setActive', env: 'dev' })
  assert.equal(res.status, 200)
  res = await postVars({ entries: [{ key: 'LEGACY_KEY', value: 'dev-value' }] })
  assert.equal(res.status, 200)
  assert.equal((await getVars('default')).entries.find((e) => e.key === 'LEGACY_KEY').value, 'replaced')
  assert.equal((await getVars('dev')).entries.find((e) => e.key === 'LEGACY_KEY').value, 'dev-value')
  // reveal 按环境
  const revealed = JSON.parse((await call('/api/auto-e2e/reveal', { method: 'POST', body: { key: 'LEGACY_KEY', env: 'dev' } })).body)
  assert.equal(revealed.value, 'dev-value')
  // export 按环境
  const exported = JSON.parse((await call('/api/auto-e2e/export-env', { method: 'POST', body: { env: 'dev' } })).body)
  assert.equal(exported.env, 'dev')
  assert.ok(exported.envText.includes('LEGACY_KEY="dev-value"'))

  // 6) 运行注入 activeEnv（用例未写 env 时）；写 env 时取用例 env
  const fx = 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'
  const cid = 'zz-env-inject'
  const cfile = join('D:/work/.dsh-auto-e2e/cases', `${cid}.json`)
  writeFileSync(cfile, JSON.stringify({
    schemaVersion: 1, id: cid, name: 'env-inject', expect: 'diag', format: 'batch',
    steps: [
      ['open', fx],
      ['eval', 'document.getElementById("heading").textContent = "${LEGACY_KEY}"'],
      ['wait', '--text', 'dev-value', '--timeout', '3000'],
    ],
    checks: [],
    retries: 0, status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }, null, 2) + '\n')
  let run = null
  try {
    const body = JSON.parse((await call('/api/auto-e2e/run', { method: 'POST', body: { id: cid } })).body)
    run = body.run
    assert.equal(run.outcome, '通过验证', JSON.stringify(run.failedStep))
  } finally {
    rmSync(cfile, { force: true })
    if (run) {
      rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${run.runId}.json`), { force: true })
      if (run.evidenceDir) rmSync(run.evidenceDir, { recursive: true, force: true })
    }
  }

  // 7) 环境管理：default 不可删；删除 dev 后回 default
  res = await postVars({ action: 'deleteEnv', env: 'default' })
  assert.equal(res.status, 400)
  res = await postVars({ action: 'deleteEnv', env: 'dev' })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).activeEnv, 'default')
  res = await postVars({ action: 'deleteEnv', env: 'staging' })
  assert.equal(res.status, 200)
  assert.equal((await getVars()).activeEnv, 'default')

  console.log('OK t16: save→GET roundtrip, invalid key 400 w/ row, legacy no-shadow, env isolation, run injection')
} finally {
  if (backup === null) rmSync(STORE, { force: true })
  else writeFileSync(STORE, backup)
}
