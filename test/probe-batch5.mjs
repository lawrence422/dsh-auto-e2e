// Probe 5: batch 内 diff（不带 --json）的结果形状 + 单条 eval 热往返地板。
import { spawn } from 'node:child_process'
import { internals } from '../index.js'

const baseline = 'D:/work/.dsh-auto-e2e/baselines/homepage-smoke/c3.png'

function run(args, stdin) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(process.execPath, [internals.agentEntry(), ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let o = '', e = ''
    child.stdout.on('data', (d) => { o += d })
    child.stderr.on('data', (d) => { e += d })
    child.on('close', (code) => resolve({ code, o, e, ms: Date.now() - t0 }))
    child.stdin.end(stdin ?? '')
  })
}

// 1) diff 在 batch 里（同页、已 open）的结果形状
await run(['batch', '--json', '--bail'], JSON.stringify([['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html']]))
const diffProbe = await run(['batch', '--json', '--bail'], JSON.stringify([
  ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
  ['diff', 'screenshot', '--baseline', baseline],
]))
console.log('--- batch diff --- exit %d wall %dms\n%s\n', diffProbe.code, diffProbe.ms, diffProbe.o.slice(0, 1500))

// 2) 单个空 batch 的热往返：解析 CLI spawn + daemon RPC 地板
const cold = await run(['close'])
let firstLaunch = null
for (const label of ['launch', 'hot1', 'hot2', 'hot3']) {
  const r = await run(['batch', '--json'], JSON.stringify([['eval', '1']]))
  if (label === 'launch') firstLaunch = r.ms
  console.log(`${label}: ${r.ms}ms exit ${r.code}`)
}
// 3) steps+checks 合并后的整条样例（open + eval + diff）热往返
for (let i = 0; i < 3; i++) {
  const r = await run(['batch', '--json', '--bail'], JSON.stringify([
    ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
    ['eval', '({status: 200})'],
    ['diff', 'screenshot', '--baseline', baseline],
  ]))
  console.log(`combined hot run ${i + 1}: ${r.ms}ms exit ${r.code}`)
}
console.log('superfluous close exit', cold.code)
