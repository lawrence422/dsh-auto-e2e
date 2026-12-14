// t7 独立复审：对抗性 secret 的 F1、F2 收尾、F3 coldStart、F4 计时口径、红底图反证。
import { internals } from '../index.js'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CASES = 'D:/work/.dsh-auto-e2e/cases'
const WS = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace'
const SEC = join(WS, 'secrets.json')
const FIX = 'file:///D:/work/dsh-auto-e2e/test/fixture'
const SECRET = 'p@ss.word*[中文]^$|\\/"&+?(){}$&'
const backup = existsSync(SEC) ? readFileSync(SEC, 'utf8') : null
const temp = []
const out = {}

function writeCase(id, patch) {
  temp.push(id)
  writeFileSync(join(CASES, `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, format: 'batch', status: '未运行', autoFixDisabled: true,
    pendingRecompile: false, history: [], checks: [], retries: 0,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...patch,
  }, null, 2))
}

function stringsIn(value, acc = []) {
  if (typeof value === 'string') acc.push(value)
  else if (Array.isArray(value)) value.forEach((v) => stringsIn(v, acc))
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => stringsIn(v, acc))
  return acc
}

function plaintextHits(file) {
  const raw = readFileSync(file, 'utf8')
  const escaped = JSON.stringify(SECRET).slice(1, -1)
  const hits = []
  if (raw.includes(SECRET)) hits.push('raw')
  if (escaped !== SECRET && raw.includes(escaped)) hits.push('escaped-raw')
  try {
    const parsed = JSON.parse(raw)
    if (stringsIn(parsed).some((s) => s.includes(SECRET) || s.includes(escaped))) hits.push('parsed')
  } catch { /* binary/plain */ }
  return hits
}

try {
  // ---------- F1：对抗性 secret 走失败路径（eval 抛错，argv 与 error 都带它）
  writeFileSync(SEC, JSON.stringify({ E2E_PASSWORD: SECRET }, null, 2) + '\n')
  const f1id = 'zz-t7-secret'
  writeCase(f1id, {
    name: 't7-F1 adversarial secret',
    expect: '证据递归无明文，且命令名/步号/error 仍可读',
    steps: [
      ['open', `${FIX}/page.html`],
      ['eval', "(()=>{throw new Error('${E2E_PASSWORD}')})()"],
      ['eval', 'document.title'],
    ],
  })
  const f1 = (await internals.runCase(f1id, 't7-review')).run
  const batchFile = join(f1.evidenceDir || join(WS, 'evidence'), 'batch.json')
  const runFile = join(WS, 'runs', `${f1.runId}.json`)
  const batch = JSON.parse(readFileSync(batchFile, 'utf8'))
  out.f1 = {
    outcome: f1.outcome,
    exitCode: f1.exitCode,
    attempts: f1.attempts,
    batchRawHits: plaintextHits(batchFile),
    runRawHits: plaintextHits(runFile),
    itemsCount: batch.items.length,
    item0Command: batch.items[0] && batch.items[0].command,
    item1Command: batch.items[1] && batch.items[1].command,
    item1Error: batch.items[1] && batch.items[1].error,
    failedStepIndex: f1.failedStep && f1.failedStep.index,
    failedStepCommand: f1.failedStep && f1.failedStep.command,
    failedStepError: f1.failedStep && f1.failedStep.error,
    historyError: (JSON.parse(readFileSync(join(CASES, `${f1id}.json`), 'utf8')).history[0] || {}).error,
    screenshot: f1.screenshot,
    totalMs: f1.totalMs,
    durationMs: f1.durationMs,
  }

  // ---------- F2：超时端到端 ≤5s、failure.png 落盘
  const f2id = 'zz-t7-timeout'
  writeCase(f2id, {
    name: 't7-F2 timeout tail',
    expect: 'timeoutMs=1200 端到端 ≤5s、timedOut、failure.png 非空',
    steps: [['open', `${FIX}/page.html`], ['wait', '--text', '绝对不存在-t7', '--timeout', '1500']],
    timeoutMs: 1200,
  })
  const w0 = Date.now()
  const f2 = (await internals.runCase(f2id, 't7-review')).run
  const f2wall = Date.now() - w0
  out.f2 = {
    wallMs: f2wall,
    totalMs: f2.totalMs,
    durationMs: f2.durationMs,
    checksMs: f2.checksMs,
    evidenceMs: f2.evidenceMs,
    attempts: f2.attempts,
    timedOut: f2.timedOut,
    outcome: f2.outcome,
    screenshot: f2.screenshot,
    screenshotBytes: f2.screenshot && existsSync(f2.screenshot) ? statSync(f2.screenshot).size : 0,
    coldStart: f2.coldStart,
  }
  const warm = (await internals.runCase(f2id, 't7-review-warm')).run
  out.f2warm = { totalMs: warm.totalMs, coldStart: warm.coldStart, screenshot: Boolean(warm.screenshot), timedOut: warm.timedOut }

  // ---------- F3：close 掉浏览器后首跑 batchMs 应 ≥2500 → coldStart=true，再跑 false
  execFileSync(process.execPath, [internals.agentEntry(), 'close'], { windowsHide: true, stdio: 'ignore' })
  const cid = 'zz-t7-cold'
  writeCase(cid, { name: 't7-F3 cold', expect: 'coldStart 判定', steps: [['open', `${FIX}/page.html`], ['eval', 'document.title']] })
  const cold = (await internals.runCase(cid, 't7-review-cold')).run
  const hot = (await internals.runCase(cid, 't7-review-hot')).run
  out.f3 = { coldStart: cold.coldStart, coldBatchMs: cold.batchMs, hotColdStart: hot.coldStart, hotBatchMs: hot.batchMs }

  // ---------- F4：durationMs 纯执行、totalMs ≥ durationMs、拆项自洽
  out.f4 = {
    durationEqBatch: f2.durationMs === f2.batchMs,
    totalGeDuration: f2.totalMs >= f2.durationMs,
    splitDeltaMs: f2.totalMs - (f2.durationMs + f2.checksMs + f2.evidenceMs),
    keys: Object.keys(JSON.parse(readFileSync(join(WS, 'runs', `${f2.runId}.json`), 'utf8'))),
  }

  // ---------- 回归：红底图反证仍判不通过、exit=0
  const rid = 'zz-t7-red'
  writeCase(rid, {
    name: 't7-red-regression',
    steps: [['open', `${FIX}/page-red.html`]],
    checks: [{ id: 'c1', kind: 'screenshot', spec: { baseline: 'baselines/homepage-smoke/c3.png', maxMismatchPct: 0.5 } }],
  })
  const red = (await internals.runCase(rid, 't7-review-red')).run
  out.red = { outcome: red.outcome, exitCode: red.exitCode, checks: red.checkResults, totalMs: red.totalMs }
} finally {
  for (const id of temp) {
    rmSync(join(CASES, `${id}.json`), { force: true })
    rmSync(join(WS, 'evidence', id), { recursive: true, force: true })
  }
  if (backup !== null) writeFileSync(SEC, backup)
  for (const f of (await import('node:fs')).readdirSync(join(WS, 'runs'))) {
    const p = join(WS, 'runs', f)
    if (/"caseId": "zz-t7-/.test(readFileSync(p, 'utf8'))) rmSync(p, { force: true })
  }
}
console.log(JSON.stringify(out, null, 2))
