// 精确定位 F1 残留：哪个字段、以什么形态留下 secret。
import { internals } from '../index.js'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CASES = 'D:/work/.dsh-auto-e2e/cases'
const WS = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace'
const SEC = join(WS, 'secrets.json')
const SECRET = 'p@ss.word*[中文]^$|\\/"&+?(){}$&'
const backup = existsSync(SEC) ? readFileSync(SEC, 'utf8') : null
const id = 'zz-t7-probe'
const file = join(CASES, `${id}.json`)
const out = {}

function walk(v, path, acc) {
  if (typeof v === 'string') acc.push([path, v])
  else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, acc))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`, acc)
  return acc
}

writeFileSync(file, JSON.stringify({
  schemaVersion: 1, id, name: 'probe', expect: 'probe', format: 'batch',
  steps: [['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
    ['eval', "(()=>{throw new Error('${E2E_PASSWORD}')})()"]],
  retries: 0, checks: [], status: '未运行', autoFixDisabled: true, pendingRecompile: false, history: [],
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}))
writeFileSync(SEC, JSON.stringify({ E2E_PASSWORD: SECRET }, null, 2) + '\n')
try {
  const run = (await internals.runCase(id, 't7-probe')).run
  const batch = JSON.parse(readFileSync(join(run.evidenceDir, 'batch.json'), 'utf8'))
  const escaped = JSON.stringify(SECRET).slice(1, -1)
  out.secret = SECRET
  out.secretJson = JSON.stringify(SECRET)
  out.escapedInner = escaped
  out.fields = walk(batch, 'batch', []).filter(([, s]) => s.includes('p@ss')).map(([p, s]) => ({ path: p, value: s }))
  out.errorIncludesSecret = batch.items[1].error.includes(SECRET)
  out.errorIncludesEscaped = batch.items[1].error.includes(escaped)
  out.errorRaw = JSON.stringify(batch.items[1].error)
  out.runError = JSON.stringify(run.failedStep.error)
  rmSync(join(run.evidenceDir), { recursive: true, force: true })
  rmSync(file, { force: true })
  rmSync(join(WS, 'runs', `${run.runId}.json`), { force: true })
} finally {
  if (backup !== null) writeFileSync(SEC, backup)
  if (existsSync(file)) rmSync(file, { force: true })
}
console.log(JSON.stringify(out, null, 2))
