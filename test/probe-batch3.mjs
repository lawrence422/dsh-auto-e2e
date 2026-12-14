// Probe 3: exact stdout shape of single-command --json for eval and diff screenshot.
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'

const out = execFileSync('where.exe', ['agent-browser'], { encoding: 'utf8' })
const cmd = out.split(/\r?\n/).map((s) => s.trim()).find((s) => /\.cmd$/i.test(s))
const text = readFileSync(cmd, 'utf8')
const m = text.match(/"%~dp0([^"]*node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js)"/)
const entry = normalize(join(dirname(cmd), m[1].replace(/\\/g, '/')))

function run(args, stdin) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [entry, ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let o = '', e = ''
    child.stdout.on('data', (d) => { o += d })
    child.stderr.on('data', (d) => { e += d })
    child.on('close', (code) => resolve({ code, o, e }))
    child.stdin.end(stdin ?? '')
  })
}

const evalRun = await run(['eval', '({a: 1, b: [2,3]})', '--json'])
console.log('--- eval --json (code %d) ---\n%o\n', evalRun.code, evalRun.o)

const diffRun = await run(['diff', 'screenshot', '--baseline', 'D:\\work\\.dsh-auto-e2e\\baselines\\homepage-smoke\\c3.png', '--json'])
console.log('--- diff screenshot same ---\ncode=%d\n%o\n', diffRun.code, diffRun.o)

const diffBad = await run(['diff', 'screenshot', '--baseline', 'D:\\work\\.dsh-auto-e2e\\baselines\\homepage-smoke\\c3.png', '--json', '--url', 'http://127.0.0.1:4517/page.html'])
console.log('--- diff screenshot (url form) ---\ncode=%d\n%o\n', diffBad.code, diffBad.o)
