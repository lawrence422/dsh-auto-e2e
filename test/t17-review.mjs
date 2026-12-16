// t17 复审：按验收逐项验证 t16 的变量保存/报错/store 权威/导出/环境隔离/运行注入（用例 env 优先）。
// 只读路由 + 备份/恢复真实 store 与临时用例，不改产品代码。
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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
assert.equal(byPath.size, 10) // t18 added /settings and /run-all; t26 added /prompt; t30 added /recompile

function call(path, { method = 'GET', query = '', body = null } = {}) {
  const route = byPath.get(path)
  assert.ok(route, `route missing: ${path}`)
  return new Promise((resolve, reject) => {
    const req = {
      method, url: path + query, socket: { remoteAddress: '127.0.0.1' }, headers: {},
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
const j = (r) => JSON.parse(r.body)
const getVars = async (env) => j(await call('/api/auto-e2e/variables', { query: env ? `?env=${env}` : '' }))
const postVars = async (payload) => call('/api/auto-e2e/variables', { method: 'POST', body: payload })
const getState = async (env) => j(await call('/api/auto-e2e/state', { query: env ? `?env=${env}` : '' }))

const STORE = internals.storeFile
const backup = existsSync(STORE) ? readFileSync(STORE, 'utf8') : null
const REPO = 'D:/work/dsh-auto-e2e'
const FX = 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'

const envDirSnapshot = () => {
  const out = []
  const walk = (dir, depth) => {
    if (depth > 1) return
    let names = []
    try { names = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const d of names) {
      if (d.name === 'node_modules' || d.name === '.git') continue
      if (d.isDirectory()) walk(join(dir, d.name), depth + 1)
      else if (/^\.env(\.|$)/.test(d.name)) out.push(join(dir, d.name))
    }
  }
  walk(REPO, 0)
  return out
}

const cleanupRuns = (run) => {
  if (!run) return
  try { rmSync(join('C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/runs', `${run.runId}.json`), { force: true }) } catch {}
  try { if (run.evidenceDir) rmSync(run.evidenceDir, { recursive: true, force: true }) } catch {}
}

const ENV_T17 = 'zz-t17-env'
let runResults = []
try {
  // 0) 先建一个隔离环境，避免污染用户数据；并记录仓库内 .env* 现状（导出不得落项目）
  const envBefore = envDirSnapshot()
  let res = await postVars({ action: 'deleteEnv', env: ENV_T17 }) // 断点续跑清理
  assert.ok([200, 404].includes(res.status))
  res = await postVars({ action: 'createEnv', env: ENV_T17 })
  assert.equal(res.status, 200)
  assert.equal(j(res).env, ENV_T17)

  // 1) 用户路径：合法 API_URL + 非法 api.url → 保存 → 400 指出第 2 行 + 整单不落库（不是静默丢弃）
  res = await postVars({ entries: [
    { key: 'API_URL', value: 'https://example.test' },
    { key: 'api.url', value: 'oops' },
  ], env: ENV_T17 })
  assert.equal(res.status, 400)
  const refusal = j(res)
  assert.equal(refusal.ok, false)
  assert.ok(/row 2/.test(refusal.error), `row named: ${refusal.error}`)
  assert.ok(refusal.error.includes('api.url'))
  assert.ok(/nothing was saved/i.test(refusal.error))
  let vars = await getVars(ENV_T17)
  assert.equal(vars.entries.length, 0, 'invalid save must not partially persist')
  // 模拟切 tab 后重新加载：再次 GET 仍为空（store 权威）
  assert.equal((await getVars(ENV_T17)).entries.length, 0)

  // 2) 合法保存 → 重新加载（切 tab 回来）值仍在；GET 与 state 直读一致
  res = await postVars({ entries: [
    { key: 'API_URL', value: 'https://api.t17.test' },
    { key: 'T17_MARK', value: 't17-value' },
    { key: 'T17_SECRET', value: 's3cr3t-t17' },
  ], env: ENV_T17 })
  assert.equal(res.status, 200)
  assert.equal(j(res).env, ENV_T17)
  vars = await getVars(ENV_T17)
  const byKey = Object.fromEntries(vars.entries.map((e) => [e.key, e]))
  assert.equal(byKey.API_URL.value, 'https://api.t17.test')
  assert.equal(byKey.T17_MARK.value, 't17-value')
  assert.equal(byKey.T17_SECRET.masked, '••••••')
  assert.equal(byKey.T17_SECRET.value, '')
  const st = await getState(ENV_T17)
  assert.equal(st.variables.env, ENV_T17)
  assert.deepEqual(st.variables.keys.sort(), ['API_URL', 'T17_MARK'])
  assert.deepEqual(st.variables.secrets, ['T17_SECRET'])
  const disk = JSON.parse(readFileSync(STORE, 'utf8'))
  assert.equal(disk.envs[ENV_T17].API_URL.value, 'https://api.t17.test')
  assert.equal(disk.envs[ENV_T17].API_URL.secret, false)
  assert.equal(disk.envs[ENV_T17].T17_SECRET.secret, true)
  // 再读一次（模拟切走过再回来）
  assert.equal((await getVars(ENV_T17)).entries.find((e) => e.key === 'T17_MARK').value, 't17-value')

  // 3) 导出：文本=当前环境，包含明文值；host 不落项目内 .env
  const exported = j(await call('/api/auto-e2e/export-env', { method: 'POST', body: { env: ENV_T17 } }))
  assert.equal(exported.env, ENV_T17)
  assert.equal(exported.plaintext, true)
  assert.ok(exported.envText.includes('API_URL="https://api.t17.test"'))
  assert.ok(exported.envText.includes('T17_SECRET="s3cr3t-t17"'))
  assert.ok(!exported.envText.includes('BASE_URL='), 'export must be scoped to the requested env')
  assert.equal(exported.filename, `.env.${ENV_T17}`)
  const envAfter = envDirSnapshot()
  assert.deepEqual(envAfter.filter((p) => !envBefore.includes(p)), [], 'export must not write .env into the project tree')

  // 4) 环境隔离：同名 key 在 default 与隔离环境互不串；default 不可删；删环境切回
  const defBefore = await getVars('default')
  const defMark = defBefore.entries.find((e) => e.key === 'T17_MARK')
  res = await postVars({ entries: [
    ...defBefore.entries.map((e) => ({ key: e.key, value: e.secret ? '' : e.value })),
    { key: 'T17_MARK', value: 'default-value' },
  ], env: 'default' })
  assert.equal(res.status, 200)
  assert.equal((await getVars('default')).entries.find((e) => e.key === 'T17_MARK').value, 'default-value')
  assert.equal((await getVars(ENV_T17)).entries.find((e) => e.key === 'T17_MARK').value, 't17-value')
  res = await postVars({ action: 'deleteEnv', env: 'default' })
  assert.equal(res.status, 400)
  assert.ok(/cannot be deleted/.test(j(res).error))
  res = await postVars({ action: 'setActive', env: 'default' })
  assert.equal(res.status, 200)

  // 5) 运行时注入：用例无 env → 注入 activeEnv；用例写 env → 用例 env 优先
  const mkCase = (id, env) => writeFileSync(join('D:/work/.dsh-auto-e2e/cases', `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, name: id, expect: 'diag', format: 'batch',
    ...(env ? { env } : {}),
    steps: [
      ['open', FX],
      ['eval', 'document.getElementById("heading").textContent = "${T17_MARK}"'],
      ['wait', '--text', env ? 't17-value' : 'default-value', '--timeout', '3000'],
    ],
    checks: [], retries: 0, status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }, null, 2) + '\n')
  const caseIds = ['zz-t17-active', 'zz-t17-caseenv']
  try {
    mkCase(caseIds[0])
    let body = j(await call('/api/auto-e2e/run', { method: 'POST', body: { id: caseIds[0] } }))
    runResults.push(body.run)
    assert.equal(body.run.outcome, '通过验证', JSON.stringify(body.run.failedStep))
    mkCase(caseIds[1], ENV_T17)
    body = j(await call('/api/auto-e2e/run', { method: 'POST', body: { id: caseIds[1] } }))
    runResults.push(body.run)
    assert.equal(body.run.outcome, '通过验证', JSON.stringify(body.run.failedStep))
  } finally {
    for (const id of caseIds) rmSync(join('D:/work/.dsh-auto-e2e/cases', `${id}.json`), { force: true })
    for (const r of runResults) cleanupRuns(r)
  }

  // 6) 删隔离环境 → active 切回 default（若 active 是它）
  res = await postVars({ action: 'setActive', env: ENV_T17 })
  assert.equal(res.status, 200)
  res = await postVars({ action: 'deleteEnv', env: ENV_T17 })
  assert.equal(res.status, 200)
  assert.equal(j(res).activeEnv, 'default')

  console.log('OK t17: invalid key 400 w/ row (nothing saved), valid save reloadable, GET/state==store, export scoped & no .env in repo, env isolation/default guard, activeEnv inject + case env priority')
} finally {
  // 还原真实 store（保留用户数据原样）
  if (backup === null) rmSync(STORE, { force: true })
  else writeFileSync(STORE, backup)
  for (const r of runResults) cleanupRuns(r)
  for (const id of ['zz-t17-active', 'zz-t17-caseenv']) rmSync(join('D:/work/.dsh-auto-e2e/cases', `${id}.json`), { force: true })
}
