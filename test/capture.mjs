// Capture a screenshot of a URL into a PNG path (baseline setup for diff checks).
// Usage: node test/capture.mjs <url> <outPng>
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'

function entryPath() {
  const out = execFileSync('where.exe', ['agent-browser'], { encoding: 'utf8' })
  const cmd = out.split(/\r?\n/).map((s) => s.trim()).find((s) => /\.cmd$/i.test(s))
  const text = readFileSync(cmd, 'utf8')
  const m = text.match(/"%~dp0([^"]*node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js)"/)
  return normalize(join(dirname(cmd), m[1].replace(/\\/g, '/')))
}

const [url, outPng] = process.argv.slice(2)
if (!url || !outPng) {
  console.error('usage: node test/capture.mjs <url> <outPng>')
  process.exit(2)
}
mkdirSync(dirname(outPng), { recursive: true })

const child = spawn(process.execPath, [entryPath(), 'batch', '--json', '--bail'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let out = ''
child.stdout.on('data', (d) => { out += d })
child.on('close', (code) => {
  console.log(`exit=${code}`)
  console.log(out.slice(0, 1200))
  console.log('png exists:', existsSync(outPng))
  if (!existsSync(outPng)) process.exitCode = 1
})
child.stdin.end(JSON.stringify([['open', url], ['screenshot', outPng]]))
