// 回归自测：失败证据 batch.json 里不得出现替换后的明文 secret（marker 为假密钥）；
// 并量一次「关掉浏览器后」的冷启动耗时与 coldStart 标记。
import { internals } from '../index.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CASES = 'D:/work/.dsh-auto-e2e/cases'
const WS = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace'
const MK = 'VERIFY_MARKER_9f3a4c_DO_NOT_LEAK'
const SEC = join(WS, 'secrets.json')
const backup = existsSync(SEC) ? readFileSync(SEC, 'utf8') : null
const id = 'zz-secret-evidence'
const out = {}

writeFileSync(join(CASES, `${id}.json`), JSON.stringify({
  schemaVersion: 1, id, name: 'diag-secret', expect: 'diag', format: 'batch',
  steps: [
    ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
    ['eval', "document.title='${E2E_PASSWORD}'"],
    ['wait', '--text', '绝对不存在-xyz-123', '--timeout', '800'],
  ],
  retries: 0, checks: [], status: '未运行', autoFixDisabled: true,
  pendingRecompile: false, history: [],
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
}))
writeFileSync(SEC, JSON.stringify({ E2E_PASSWORD: MK }, null, 2) + '\n')

try {
  const res = await internals.runCase(id, 'diag')
  const r = res.run
  const batch = readFileSync(join(r.evidenceDir, 'batch.json'), 'utf8')
  const items = JSON.parse(batch).items
  const leakIndex = items.findIndex((it) => JSON.stringify(it.command || '').includes(MK))
  out.secretRun = { outcome: r.outcome, exitCode: r.exitCode, attempts: r.attempts, durationMs: r.durationMs, evidenceDir: r.evidenceDir }
  writeFileSync('D:/work/dsh-auto-e2e/test/secret-leak-evidence.json', JSON.stringify({
    note: '回归证据：临时用例把 ${E2E_PASSWORD} 替换进 argv 后故意失败，batch.json 的 items[].command 必须是 ***（t5 F1 修复后）。marker 为假密钥。',
    marker: MK,
    batchJsonHasMarker: batch.includes(MK),
    runJsonHasMarker: readFileSync(join(WS, 'runs', `${r.runId}.json`), 'utf8').includes(MK),
    leakedItemIndex: leakIndex,
    leakedItemCommand: leakIndex >= 0 ? items[leakIndex].command : null,
    redactedCommand: items[leakIndex] ? items[leakIndex].command : null,
  }, null, 2))
  assert.equal(batch.includes(MK), false, 'batch.json must not leak the substituted secret')
  assert.equal(items.some((it) => JSON.stringify(it).includes(MK)), false, 'no batch item may carry the secret')
} finally {
  rmSync(join(CASES, `${id}.json`), { force: true })
  rmSync(join(WS, 'evidence', id), { recursive: true, force: true })
  for (const f of readdirSync(join(WS, 'runs'))) {
    if (/zz-secret-evidence/.test(readFileSync(join(WS, 'runs', f), 'utf8'))) rmSync(join(WS, 'runs', f), { force: true })
  }
  if (backup !== null) writeFileSync(SEC, backup)
}

// 冷启动：关掉浏览器后再跑一次 homepage-smoke（daemon 还在，属「浏览器冷启动」下限）。
try {
  execFileSync(process.execPath, [internals.agentEntry(), 'close'], { windowsHide: true, stdio: 'ignore' })
  out.closeCommand = 'ok'
} catch (error) {
  out.closeCommand = String(error.message || error)
}
const t0 = Date.now()
const res2 = await internals.runCase('homepage-smoke', 'diag-cold')
out.coldRun = {
  wallMs: Date.now() - t0,
  durationMs: res2.run.durationMs,
  totalMs: res2.run.totalMs,
  batchMs: res2.run.batchMs,
  outcome: res2.run.outcome,
  coldStart: res2.run.coldStart,
}
assert.equal(res2.run.coldStart, true, 'after closing the browser the next run is coldStart')
console.log(JSON.stringify(out, null, 2))
