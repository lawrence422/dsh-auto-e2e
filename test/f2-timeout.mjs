// F2/F3 自测：超时用例端到端 ≤5s、仍产出 failure.png；coldStart 首跑 true、热跑 false。
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { internals } from '../index.js'

const CASES = 'D:/work/.dsh-auto-e2e/cases'
const WS = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace'
const PAGE = 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'
const id = 'zz-f2-timeout'

function writeCase(extra) {
  writeFileSync(join(CASES, `${id}.json`), JSON.stringify({
    schemaVersion: 1,
    id,
    name: 'diag-timeout',
    expect: 'diag',
    format: 'batch',
    steps: [['open', PAGE], ['wait', '--text', '绝对不存在-f2', '--timeout', '1500']],
    timeoutMs: 1200,
    retries: 0,
    checks: [],
    status: '未运行',
    autoFixDisabled: true,
    pendingRecompile: false,
    history: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...extra,
  }, null, 2))
}

try {
  writeCase()
  const wall0 = Date.now()
  const first = await internals.runCase(id, 'selftest-f2')
  const wallMs = Date.now() - wall0
  const run = first.run
  console.log(`timeout run: wallMs=${wallMs} totalMs=${run.totalMs} durationMs=${run.durationMs} attempts=${run.attempts} timedOut=${run.timedOut} coldStart=${run.coldStart}`)
  console.log(`screenshot=${run.screenshot} evidenceMs=${run.evidenceMs}`)
  assert.equal(run.timedOut, true, 'outer timeout must be reported')
  assert.equal(run.outcome, '不通过')
  assert.ok(wallMs <= 5000, `timed-out case must return within 5s, got ${wallMs}ms`)
  assert.ok(run.totalMs <= 5000, `totalMs within 5s, got ${run.totalMs}ms`)
  assert.ok(run.screenshot && existsSync(run.screenshot), 'failure.png must exist after a timeout')
  assert.equal(run.coldStart, true, 'first run in a fresh process is coldStart')
  const batchEvidence = readFileSync(join(run.evidenceDir, 'batch.json'), 'utf8')
  assert.ok(batchEvidence.length > 0)

  // 第二条：热态重跑同一用例，coldStart 必须是 false（同一进程内浏览器已连过）。
  const second = await internals.runCase(id, 'selftest-f2-warm')
  console.log(`warm rerun: totalMs=${second.run.totalMs} coldStart=${second.run.coldStart} screenshot=${second.run.screenshot}`)
  assert.equal(second.run.coldStart, false, 'a warm rerun in the same process is not coldStart')
  assert.equal(second.run.timedOut, true)
  console.log('f2-timeout: OK')
} finally {
  rmSync(join(CASES, `${id}.json`), { force: true })
  rmSync(join(WS, 'evidence', id), { recursive: true, force: true })
}
