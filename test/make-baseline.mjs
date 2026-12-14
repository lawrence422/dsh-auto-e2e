// Create the screenshot baseline for case homepage-smoke's c3 check, using the
// same agent-browser entry the plugin resolves. Run once, with the fixture server up.
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'

function shimPath() {
  const out = execFileSync('where.exe', ['agent-browser'], { encoding: 'utf8' })
  return out.split(/\r?\n/).map((s) => s.trim()).find((s) => /\.cmd$/i.test(s))
}
function entryFor(cmd) {
  const text = readFileSync(cmd, 'utf8')
  const m = text.match(/"%~dp0([^"]*node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js)"/)
  return normalize(join(dirname(cmd), m[1].replace(/\\/g, '/')))
}

const entry = entryFor(shimPath())
const baseline = 'D:\\work\\.dsh-auto-e2e\\baselines\\homepage-smoke\\c3.png'
mkdirSync(dirname(baseline), { recursive: true })

const url = 'http://127.0.0.1:4517/page.html'
const steps = [['open', url], ['wait', '--text', '商品列表', '--timeout', '8000'], ['screenshot', baseline]]

const child = spawn(process.execPath, [entry, 'batch', '--json', '--bail'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let out = '', err = ''
child.stdout.on('data', (d) => { out += d })
child.stderr.on('data', (d) => { err += d })
child.on('close', (code) => {
  console.log(`exit=${code}`)
  console.log(out.slice(0, 2000))
  if (err) console.error(err)
  console.log('baseline exists:', existsSync(baseline))
})
child.stdin.end(JSON.stringify(steps))
