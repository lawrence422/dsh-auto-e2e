// 分段测速（原生 exe，热）：把 open / wait / eval / diff 各段拆开，给出 250ms 目标的地板依据。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const exe = 'C:/Users/lo2/AppData/Local/pnpm/global/v11/55dbf1fafa11b946b73899bcaa3075e8c774bc65e44302d2624ff82f8133f066/node_modules/agent-browser/bin/agent-browser-win32-x64.exe'
const page = 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'
const baseline = 'D:/work/.dsh-auto-e2e/baselines/homepage-smoke/c3.png'

function run(args, stdin) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let o = ''
    child.stdout.on('data', (d) => { o += d })
    child.on('close', (code) => resolve({ code, o, ms: Date.now() - t0 }))
    child.stdin.end(stdin ?? '')
  })
}

async function measure(label, steps, n = 5) {
  const msList = []
  for (let i = 0; i < n; i++) {
    const r = await run(['batch', '--json', '--bail'], JSON.stringify(steps))
    if (r.code !== 0) console.log(label, 'FAILED', r.code, r.o.slice(0, 200))
    msList.push(r.ms)
  }
  const sorted = [...msList].sort((a, b) => a - b)
  const p50 = sorted[Math.floor(sorted.length / 2)]
  console.log(`${label}: ${msList.join(',')}  → P50 ${p50}ms`)
  return p50
}

await run(['batch', '--json'], JSON.stringify([['open', page]])) // ensure page open + browser warm

const seg = {}
seg.spawnEval = await measure('spawn+eval floor', [['eval', '1']])
seg.openOnly = await measure('open (same page)', [['open', page]])
seg.openWait = await measure('open+wait', [['open', page], ['wait', '--text', '商品列表', '--timeout', '8000']])
seg.diffOnly = await measure('diff only (no open)', [['diff', 'screenshot', '--baseline', baseline]])
seg.evalDiff = await measure('eval+diff', [['eval', '1'], ['diff', 'screenshot', '--baseline', baseline]])
seg.full = await measure('full: open+wait+eval+eval+diff', [
  ['open', page],
  ['wait', '--text', '商品列表', '--timeout', '8000'],
  ['eval', 'document.querySelectorAll("#items li").length'],
  ['eval', '({status:200})'],
  ['diff', 'screenshot', '--baseline', baseline],
])
console.log('segments:', JSON.stringify(seg))
