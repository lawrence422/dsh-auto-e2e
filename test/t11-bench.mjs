// t11 基线/回归测速：同一用例 hot 连跑 5 次 + 冷启动 1 次，输出 P50/P95 与分段耗时。
import { internals } from '../index.js'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CASE = process.argv[2] || 'homepage-smoke'
const HOT = Number(process.argv[3] || 5)
const CASE_FILE = join('D:/work/.dsh-auto-e2e/cases', `${CASE}.json`)
const backup = existsSync(CASE_FILE) ? readFileSync(CASE_FILE, 'utf8') : null

function pct(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 0) return null
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))))]
}

async function one(trigger) {
  const wall0 = Date.now()
  const res = await internals.runCase(CASE, trigger)
  return { wallMs: Date.now() - wall0, ...res.run }
}

const rows = []
try {
  rows.push(await one('bench-warmup'))
  for (let i = 0; i < HOT; i++) rows.push(await one('bench-hot'))
  try { execFileSync(process.execPath, [internals.agentEntry(), 'close'], { windowsHide: true, stdio: 'ignore' }) } catch { /* no daemon */ }
  rows.push(await one('bench-cold'))
} finally {
  if (backup !== null) writeFileSync(CASE_FILE, backup)
  else rmSync(CASE_FILE, { force: true })
}

const hot = rows.filter((r) => /hot/.test(r.trigger))
const num = (key) => hot.map((r) => r[key]).filter((v) => typeof v === 'number')
const cold = rows.find((r) => r.trigger === 'bench-cold')
const summary = {
  case: CASE,
  rows: rows.map((r) => ({
    trigger: r.trigger, outcome: r.outcome, coldStart: r.coldStart,
    wallMs: r.wallMs, durationMs: r.durationMs, batchMs: r.batchMs,
    checksMs: r.checksMs, evidenceMs: r.evidenceMs, totalMs: r.totalMs,
  })),
  hot: {
    n: hot.length,
    wallP50: pct(num('wallMs'), 50), wallP95: pct(num('wallMs'), 95),
    durationP50: pct(num('durationMs'), 50), durationP95: pct(num('durationMs'), 95),
    batchP50: pct(num('batchMs'), 50), batchP95: pct(num('batchMs'), 95),
    checksP50: pct(num('checksMs'), 50), checksP95: pct(num('checksMs'), 95),
    totalP50: pct(num('totalMs'), 50), totalP95: pct(num('totalMs'), 95),
  },
  cold: cold && { wallMs: cold.wallMs, durationMs: cold.durationMs, batchMs: cold.batchMs, totalMs: cold.totalMs, coldStart: cold.coldStart },
}
writeFileSync('D:/work/dsh-auto-e2e/test/t11-bench.json', JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))
