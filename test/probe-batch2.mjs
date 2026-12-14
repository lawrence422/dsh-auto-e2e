// Probe 2: resolve agent-browser's real entry point from the WinGet .CMD shim,
// then spawn it directly (no shell) and feed a batch over stdin.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, normalize, join } from 'node:path';

function shimPath() {
  try {
    const out = execFileSync('where.exe', ['agent-browser'], { encoding: 'utf8' });
    const line = out.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.toLowerCase().endsWith('.cmd'))[0];
    if (line) return line;
  } catch { /* fall through */ }
  return process.env.AGENT_BROWSER_BIN ?? null;
}

function resolveEntry(cmd) {
  const text = readFileSync(cmd, 'utf8');
  const m = text.match(/node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js/);
  if (!m) return null;
  // Rebuild the path: text uses %~dp0\..\..\..\<rest>; find the quoted js path segments.
  const quoted = text.match(/"%~dp0([^"]*node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js)"/);
  if (!quoted) return null;
  return normalize(join(dirname(cmd), quoted[1].replace(/\\/g, '/'))); // note: %~dp0 ends with backslash
}

const cmd = shimPath();
const entry = cmd ? resolveEntry(cmd) : null;
process.stderr.write(`cmd=${cmd}\nentry=${entry}\nexists=${entry ? existsSync(entry) : false}\n`);

if (!entry) process.exit(2);

const steps = [['eval', '1+1'], ['eval', 'document.title'], ['eval', 'navigator.userAgent.includes("HeadlessChrome")']];
const started = Date.now();
const child = spawn(process.execPath, [entry, 'batch', '--json', '--bail'], {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});
let out = '', err = '';
child.stdout.on('data', (d) => { out += d.toString('utf8'); });
child.stderr.on('data', (d) => { err += d.toString('utf8'); });
child.on('close', (code) => {
  process.stderr.write(`--- exit=${code} durationMs=${Date.now() - started}\n`);
  process.stderr.write('--- stdout ---\n' + out + '\n--- stderr ---\n' + err + '\n');
});
child.stdin.end(JSON.stringify(steps));
