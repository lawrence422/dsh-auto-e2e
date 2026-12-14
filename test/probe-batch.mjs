// Probe: how does `agent-browser batch --json` behave when spawned through
// cmd.exe (the .CMD shim)? Prints raw stdout/stderr and exit code.
import { spawn } from 'node:child_process';

const BIN = process.env.AGENT_BROWSER_BIN ?? 'C:\\Users\\lo2\\AppData\\Local\\Microsoft\\WinGet\\Links\\agent-browser.CMD';
const steps = [['eval', '1+1'], ['eval', 'document.title']];

const started = Date.now();
const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${BIN}" batch --json --bail`], {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});
let out = '', err = '';
child.stdout.on('data', (d) => { out += d.toString('utf8'); });
child.stderr.on('data', (d) => { err += d.toString('utf8'); });
child.stdout.pipe(process.stdout);
child.on('close', (code) => {
  process.stderr.write(`\n--- exit=${code} durationMs=${Date.now() - started}\n`);
  process.stderr.write('--- stderr ---\n' + err + '\n');
});
child.stdin.end(JSON.stringify(steps));
