// Probe 6: 直接 spawn 原生 exe（跳过 node launcher）是否等价、快多少。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const exe = 'C:/Users/lo2/AppData/Local/pnpm/global/v11/55dbf1fafa11b946b73899bcaa3075e8c774bc65e44302d2624ff82f8133f066/node_modules/agent-browser/bin/agent-browser-win32-x64.exe'
console.log('exe exists:', existsSync(exe))

function run(bin, args, stdin) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let o = '', e = ''
    child.stdout.on('data', (d) => { o += d })
    child.stderr.on('data', (d) => { e += d })
    child.on('error', (err) => resolve({ error: String(err), ms: Date.now() - t0 }))
    child.on('close', (code) => resolve({ code, o, e, ms: Date.now() - t0 }))
    child.stdin.end(stdin ?? '')
  })
}

// 先确保浏览器在（launch 一次）
const launch = await run(exe, ['batch', '--json'], JSON.stringify([['eval', '1']]))
console.log('launch batch:', launch.ms + 'ms', 'exit', launch.code, launch.error || '')
if (launch.o) console.log(' out:', launch.o.slice(0, 160))

for (let i = 0; i < 4; i++) {
  const r = await run(exe, ['batch', '--json'], JSON.stringify([['eval', '1']]))
  console.log(`native hot eval ${i + 1}: ${r.ms}ms exit ${r.code} out=${(r.o || '').slice(0, 90)}`)
}

const full = await run(exe, ['batch', '--json', '--bail'], JSON.stringify([
  ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
  ['eval', '({status: 200})'],
  ['diff', 'screenshot', '--baseline', 'D:/work/.dsh-auto-e2e/baselines/homepage-smoke/c3.png'],
]))
console.log('native combined open+eval+diff:', full.ms + 'ms exit', full.code, 'stderr', (full.e || '').slice(0, 200))
