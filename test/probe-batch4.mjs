// Probe 4: 能否把「步骤 + eval 网络检查 + diff screenshot 检查」放进同一个 batch？
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { internals } from '../index.js'

const baseline = 'D:/work/.dsh-auto-e2e/baselines/homepage-smoke/c3.png'
console.log('baseline exists:', existsSync(baseline))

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

const steps = [
  ['open', 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'],
  ['eval', '({title: document.title, status: 200})'],
  ['diff', 'screenshot', '--baseline', baseline, '--json'],
]
const t0 = Date.now()
const r = await run(['batch', '--json', '--bail'], JSON.stringify(steps))
console.log('full batch wall %dms exit %d stderr %o', Date.now() - t0, r.code, r.e.slice(0, 400))
console.log('stdout:', r.o.slice(0, 1800))
