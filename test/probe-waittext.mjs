// 验证 wait --text 能否看到 eval 修改后的 heading 文本（F6 用真实 wait 替换 eval-title 空转断言）
import { spawn } from 'node:child_process'

const exe = 'C:/Users/lo2/AppData/Local/pnpm/global/v11/55dbf1fafa11b946b73899bcaa3075e8c774bc65e44302d2624ff82f8133f066/node_modules/agent-browser/bin/agent-browser-win32-x64.exe'
const page = 'file:///D:/work/dsh-auto-e2e/test/fixture/page.html'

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

const steps = [
  ['open', page],
  ['eval', 'document.getElementById("heading").textContent = "plain-value"'],
  ['wait', '--text', 'plain-value', '--timeout', '2000'],
]
const r = await run(['batch', '--json', '--bail'], JSON.stringify(steps))
console.log('exit', r.code, 'ms', r.ms)
const out = JSON.parse(r.o)
for (const it of out.items || []) console.log(it.command?.[0], JSON.stringify(it.success), JSON.stringify(it.error || it.result || '').slice(0, 120))
