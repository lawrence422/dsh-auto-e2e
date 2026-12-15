/**
 * dsh-auto-e2e — host half.
 *
 * Owns: case store (<repo>/.dsh-auto-e2e/cases/*.json), local workspace state
 * (~/.dsh/dsh-auto-e2e/workspace/{variables,secrets,runs,evidence}), the
 * agent-browser batch runner, and the loopback-only /api/auto-e2e/* routes the
 * panel talks to.
 *
 * Design contract: D:\work\dsh-auto-e2e\DESIGN.md §5. Judgment never trusts the
 * child exit code alone — batch exit 0 with a failing check, and `diff screenshot`
 * exiting 0 while the images mismatch, are both real. See §5.3.
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'

export const name = 'auto-e2e'
export const inject = ['webServer']

const API = '/api/auto-e2e'
const DEFAULT_TIMEOUT_MS = 60_000
const SCREENSHOT_TIMEOUT_MS = 20_000
// Evidence tail of a *timed-out* run: the kill happens at timeoutMs, so the
// screenshot budget has to fit the "end-to-end in seconds" promise. Measured
// 2026-12-13: killing only the CLI leaves Chromium warm and the screenshot
// lands in ~180ms; 3s is a safe ceiling for slower machines.
const EVIDENCE_BUDGET_MS = 3_000
// A batch that had to launch Chromium takes ≥2.5s; a warm one 150–300ms
// (measured 2026-12-13). coldStart = first run in this process, or a batch that
// visibly paid the launch.
const COLD_LAUNCH_MS = 2_500
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const LOCAL_ROOT = join(DSH_HOME, 'dsh-auto-e2e')
const SETTINGS_FILE = join(LOCAL_ROOT, 'settings.json')
const WS_DIR = join(LOCAL_ROOT, 'workspace')
const VARS_FILE = join(WS_DIR, 'variables.json')
const SECRETS_FILE = join(WS_DIR, 'secrets.json')
const RUNS_DIR = join(WS_DIR, 'runs')
const EVIDENCE_DIR = join(WS_DIR, 'evidence')

// t10 (captain's corrected contract): passwords never enter the project tree —
// the panel's one-table store lives OUTSIDE the repo, in the local plugin dir
// (~/.dsh/dsh-auto-e2e/variables.json). Exporting ".env" is a download/copy
// action only; the host returns the text and writes nothing into the repo.
// Legacy workspace variables.json / secrets.json stay readable (older installs
// and the node self-tests pre-seed them) but are no longer written by the panel.
const SECRET_KEY_RE = /(PASSWORD|SECRET|TOKEN)/i
const STORE_FILE = join(LOCAL_ROOT, 'variables.json')

const STATUS = { never: '未运行', pending: '待验证', pass: '通过验证', fail: '不通过' }

// ---------------------------------------------------------------- fs helpers

function ensureDir(dir) { mkdirSync(dir, { recursive: true }) }

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

function writeJson(file, value) {
  ensureDir(dirname(file))
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

function settings() {
  const existing = readJson(SETTINGS_FILE, null)
  if (existing && typeof existing === 'object') return existing
  const seeded = { repoRoot: process.env.DSH_AUTO_E2E_ROOT || 'D:/work', titles: {} }
  writeJson(SETTINGS_FILE, seeded)
  return seeded
}

export function repoRoot() {
  const fromEnv = process.env.DSH_AUTO_E2E_ROOT
  return resolve(fromEnv || settings().repoRoot || process.cwd())
}

// t18: panel title is a local UI preference per project (settings.json `titles`),
// so naming the panel never writes into the project tree. Empty = default title.
function projectTitle(root = repoRoot()) {
  const titles = settings().titles
  return titles && typeof titles === 'object' && typeof titles[root] === 'string' ? titles[root] : ''
}

function saveSettingsPatch(patch, rootOverride) {
  const current = settings()
  const next = { ...current }
  const titles = { ...(current.titles && typeof current.titles === 'object' ? current.titles : {}) }
  // A combined { repoRoot, title } patch writes the title under the target root
  // (one atomic write): never under the old project.
  const targetRoot = rootOverride || patch.repoRoot || repoRoot()
  if (patch.title !== undefined) {
    if (patch.title) titles[targetRoot] = patch.title
    else delete titles[targetRoot]
  }
  next.titles = titles
  if (patch.repoRoot !== undefined) next.repoRoot = patch.repoRoot
  writeJson(SETTINGS_FILE, next)
  return next
}

function casesDir() { return join(repoRoot(), '.dsh-auto-e2e', 'cases') }
function configPath() { return join(repoRoot(), '.dsh-auto-e2e', 'config.json') }

function loadConfig() {
  return {
    schemaVersion: 1,
    defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    retries: 1,
    screenshotDiff: { enabled: true, maxMismatchPct: 0.5 },
    ...(readJson(configPath(), {}) || {}),
  }
}

// ----------------------------------------------------------------- variables
// t16: variables are per-environment. Store shape (v2):
//   { schemaVersion: 2, activeEnv: "default", envs: { default: {K:V}, dev: {...} } }
// t15 root causes fixed here:
//  - save no longer silently drops keys: invalid rows fail the whole save with
//    the row number (see the POST handler);
//  - the store is the single authority once it exists; legacy workspace files
//    are imported exactly once, when there is no store file yet.

const DEFAULT_ENVS = ['default', 'dev', 'test']
const ENV_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

function emptyStore() {
  const envs = {}
  for (const name of DEFAULT_ENVS) envs[name] = {}
  return { schemaVersion: 2, activeEnv: 'default', envs }
}

/** A v2 store, or a v1 flat `{vars}` store migrated; null when absent/unreadable. */
function normalizeStore(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.envs && typeof raw.envs === 'object') {
    const envs = {}
    for (const [name, vars] of Object.entries(raw.envs)) {
      if (vars && typeof vars === 'object') envs[name] = { ...vars }
    }
    if (!envs.default) envs.default = {}
    return { schemaVersion: 2, activeEnv: envs[raw.activeEnv] ? raw.activeEnv : 'default', envs }
  }
  if (raw.vars && typeof raw.vars === 'object') {
    const store = emptyStore()
    store.envs.default = { ...raw.vars }
    return store
  }
  return null
}

function saveStore(store) {
  writeJson(STORE_FILE, {
    schemaVersion: 2,
    updatedAt: new Date().toISOString(),
    activeEnv: store.activeEnv,
    envs: store.envs,
  })
}

/** Reads (and on first read migrates) the only variable store the panel writes. */
function loadStore() {
  const raw = readJson(STORE_FILE, null)
  const normalized = normalizeStore(raw)
  if (normalized) {
    // Persist the v1→v2 migration so GET returns exactly what was saved.
    if (!raw || raw.schemaVersion !== 2 || !raw.envs) saveStore(normalized)
    return normalized
  }
  // First run only: import the legacy workspace files into env `default`.
  const store = emptyStore()
  const legacy = (readJson(VARS_FILE, null) || {}).vars || {}
  const legacySecrets = readJson(SECRETS_FILE, {}) || {}
  for (const [key, value] of Object.entries({ ...legacy, ...legacySecrets })) {
    if (value !== null && typeof value !== 'object') store.envs.default[key] = String(value)
  }
  saveStore(store)
  return store
}

/** Requested env when it exists, otherwise the store's active env. */
function resolveEnv(store, requested) {
  const name = typeof requested === 'string' && requested.trim() !== '' ? requested.trim() : store.activeEnv
  return store.envs[name] ? name : store.activeEnv
}

function loadVariables(envName) {
  const store = loadStore()
  const name = resolveEnv(store, envName)
  const all = {}
  for (const [key, value] of Object.entries(store.envs[name] || {})) all[key] = String(value ?? '')
  const vars = {}
  const secrets = {}
  for (const [key, value] of Object.entries(all)) {
    if (SECRET_KEY_RE.test(key)) secrets[key] = value
    else vars[key] = value
  }
  return { env: name, vars, secrets, all }
}

function envText(vars) {
  const lines = [
    '# exported by dsh-auto-e2e — PLAINTEXT (passwords included), keep it out of git',
    ...Object.entries(vars).map(([key, value]) => `${key}=${JSON.stringify(String(value ?? ''))}`),
  ]
  return lines.join('\n') + '\n'
}

/** Secret values for redaction: every env plus the legacy files (superset is safe). */
function secretValues() {
  const values = new Set()
  const store = loadStore()
  for (const vars of Object.values(store.envs)) {
    for (const value of Object.values(vars)) if (typeof value === 'string' && value.length > 0) values.add(value)
  }
  const legacySecrets = readJson(SECRETS_FILE, {}) || {}
  for (const value of Object.values(legacySecrets)) if (typeof value === 'string' && value.length > 0) values.add(value)
  return [...values]
}

/**
 * Every escaped form a secret can take in evidence: raw argv, JSON-encoded
 * text (`\\"`, `\\\\`, `\\n`), JS/template-escaped text, and the version with
 * backslashes stripped. Longest first so an escaped form is not partially eaten
 * by the shorter raw form.
 */
function secretVariants(secret) {
  const base = String(secret)
  if (base.length < 4) return [base]
  const jsonInner = JSON.stringify(base).slice(1, -1)
  const jsEscaped = base
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  const noBackslash = base.replaceAll('\\', '')
  return [...new Set([base, jsonInner, jsEscaped, noBackslash].filter((v) => v.length >= 4))]
    .sort((a, b) => b.length - a.length)
}

function redact(text) {
  let out = String(text ?? '')
  for (const secret of secretValues()) {
    for (const form of secretVariants(secret)) out = out.split(form).join('***')
  }
  return out
}

/**
 * Redact every string inside a JSON-ish value. The batch evidence keeps the
 * *substituted* commands in `items[].command`, so a string-only redaction leaks
 * secrets through argv (t5 F1). Objects and arrays are rebuilt, never mutated.
 */
function redactDeep(value) {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map(redactDeep)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, inner] of Object.entries(value)) out[key] = redactDeep(inner)
    return out
  }
  return value
}

function substitute(value, env) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, key) =>
      Object.prototype.hasOwnProperty.call(env, key) ? String(env[key]) : '')
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, env))
  return value
}

// ------------------------------------------------------------- agent-browser

let cachedEntry = null

function entryFromShim(cmdFile) {
  const text = readFileSync(cmdFile, 'utf8')
  const m = text.match(/"%~dp0([^"]*node_modules[\\/]agent-browser[\\/]bin[\\/]agent-browser\.js)"/)
  if (!m) return null
  return normalize(join(dirname(cmdFile), m[1].replace(/\\/g, '/')))
}

/**
 * The WinGet shim (agent-browser.CMD) is a batch file, and this host may run with
 * script execution disabled — spawn the Node entry directly instead of the .ps1.
 */
function agentEntry() {
  if (cachedEntry && existsSync(cachedEntry)) return cachedEntry
  const explicit = process.env.AGENT_BROWSER_ENTRY
  if (explicit && existsSync(explicit)) { cachedEntry = explicit; return cachedEntry }
  try {
    const out = execFileSync('where.exe', ['agent-browser'], { encoding: 'utf8', windowsHide: true })
    const shim = out.split(/\r?\n/).map((s) => s.trim()).find((s) => /\.cmd$/i.test(s))
    if (shim) {
      const entry = entryFromShim(shim)
      if (entry && existsSync(entry)) { cachedEntry = entry; return cachedEntry }
    }
  } catch { /* fall through */ }
  throw new Error('agent-browser not found; set AGENT_BROWSER_ENTRY to its bin/agent-browser.js')
}

/**
 * t11: the shipped launcher is a thin Node shim around a native binary. Spawning
 * the native exe directly skips Node startup and turned a 240ms hot roundtrip
 * into ~105ms (measured 2026-12-13). Falls back to `node <js entry>` when the
 * platform binary is absent (older installs, other OSes).
 */
function nativeEntry() {
  if (process.platform !== 'win32') return null
  try {
    const exe = join(dirname(agentEntry()), `agent-browser-${process.platform}-${process.arch}.exe`)
    return existsSync(exe) ? exe : null
  } catch { return null }
}

/**
 * Kill the CLI process only, NOT its tree (`/T`). Chromium is detached from the
 * CLI, so `/T` also tears the browser down and the follow-up evidence
 * screenshot then pays a ~5s relaunch; without `/T` Chromium stays warm and the
 * screenshot completes in ~180ms (measured 2026-12-13). The batch is a single
 * node process, so the CLI pid is the only thing that needs to die.
 */
function killCli(child) {
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(child.pid), '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      child.kill('SIGKILL')
    }
  } catch { /* already gone */ }
}

function execAgent(args, { stdin, timeoutMs, cwd }) {
  return new Promise((resolveRun) => {
    const started = Date.now()
    let child
    try {
      const native = nativeEntry()
      child = native
        ? spawn(native, args, { cwd: cwd || repoRoot(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        : spawn(process.execPath, [agentEntry(), ...args], { cwd: cwd || repoRoot(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolveRun({ ok: false, spawnError: String(error), stdout: '', stderr: '', code: null, ms: 0, timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; killCli(child) }, Math.max(1000, timeoutMs))
    child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ ok: false, spawnError: String(error), stdout, stderr, code: null, ms: Date.now() - started, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ ok: !timedOut && code === 0, stdout, stderr, code, ms: Date.now() - started, timedOut })
    })
    try {
      if (stdin !== undefined) child.stdin.end(stdin)
      else child.stdin.end()
    } catch { /* stdin race */ }
  })
}

/**
 * Parse the `--json` output into per-command objects. Tolerates three real shapes
 * (measured 2026-12-13):
 *   batch              → [{command,error,result,success}, …]
 *   single command     → {success,data:{…},error}   (object, not array)
 *   `--bail` truncation → array cut at the failing command (tail missing)
 */
function parseBatch(stdout) {
  const text = String(stdout || '').trim()
  if (text === '') return []
  const whole = tryParse(text)
  if (Array.isArray(whole)) return whole
  if (whole && typeof whole === 'object') return [whole]
  const items = []
  const start = text.indexOf('[')
  if (start < 0) return items
  let depth = 0
  let segStart = -1
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; continue }
    if (ch === '{') { if (depth === 0) segStart = i; depth++ }
    else if (ch === '}') {
      depth--
      if (depth === 0 && segStart >= 0) {
        const parsed = tryParse(text.slice(segStart, i + 1))
        if (parsed && typeof parsed === 'object') items.push(parsed)
        segStart = -1
      }
    }
  }
  return items
}

function tryParse(text) {
  try { return JSON.parse(text) } catch { return null }
}

function itemValue(item) {
  if (!item || typeof item !== 'object') return undefined
  const payload = 'result' in item ? item.result : item.data
  if (payload && typeof payload === 'object' && 'result' in payload) return payload.result
  return payload
}

function itemFailure(item) {
  if (!item || typeof item !== 'object') return 'invalid batch output item'
  if (item.success === true) return null
  const error = item.error
  if (typeof error === 'string' && error.trim() !== '') return error
  if (error && typeof error === 'object') return JSON.stringify(error)
  return 'step failed (success=false)'
}

// ------------------------------------------------------------------- runner

let queue = Promise.resolve()

/** One run at a time: a shared browser daemon must not be raced (DESIGN §5.1). */
function serial(fn) {
  const run = queue.then(fn, fn)
  queue = run.then(() => undefined, () => undefined)
  return run
}

function makeRunId(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
  return `r-${stamp}-${randomBytes(2).toString('hex')}`
}

function summarizeCase(caseData) {
  const latest = Array.isArray(caseData.history) && caseData.history.length > 0 ? caseData.history[0] : null
  return {
    id: caseData.id,
    name: caseData.name,
    expect: caseData.expect,
    format: caseData.format,
    status: caseData.status || STATUS.never,
    tags: caseData.tags || [],
    files: caseData.files || [],
    bugRefs: caseData.bugRefs || [],
    autoFixDisabled: caseData.autoFixDisabled === true,
    pendingRecompile: caseData.pendingRecompile === true,
    createdAt: caseData.createdAt || '',
    updatedAt: caseData.updatedAt || '',
    lastDurationMs: latest && typeof latest.durationMs === 'number' ? latest.durationMs : null,
    lastRunAt: latest ? latest.at : null,
    stepCount: Array.isArray(caseData.steps) ? caseData.steps.length : 0,
    checkCount: Array.isArray(caseData.checks) ? caseData.checks.length : 0,
  }
}

function loadCases() {
  ensureDir(casesDir())
  const cases = []
  for (const file of readdirSync(casesDir())) {
    if (!file.endsWith('.json')) continue
    const data = readJson(join(casesDir(), file), null)
    if (!data || typeof data !== 'object') continue
    data.id = data.id || file.replace(/\.json$/, '')
    cases.push(data)
  }
  cases.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  return cases
}

function findCase(caseId) {
  const direct = readJson(join(casesDir(), `${caseId}.json`), null)
  if (direct) return { data: direct, file: join(casesDir(), `${caseId}.json`) }
  for (const file of readdirSync(casesDir())) {
    if (!file.endsWith('.json')) continue
    const data = readJson(join(casesDir(), file), null)
    if (data && data.id === caseId) return { data, file: join(casesDir(), file) }
  }
  return null
}

async function runBatch(steps, timeoutMs) {
  const execution = await execAgent(['batch', '--json', '--bail'], {
    stdin: JSON.stringify(steps),
    timeoutMs,
    cwd: repoRoot(),
  })
  const items = parseBatch(execution.stdout)
  let failedIndex = -1
  let error = null
  for (let i = 0; i < items.length; i++) {
    const problem = itemFailure(items[i])
    if (problem) { failedIndex = i; error = problem; break }
  }
  if (failedIndex < 0 && items.length < steps.length) {
    failedIndex = items.length
    error = 'step not executed (batch cut short by --bail)'
  }
  const timeoutError = execution.timedOut
    ? `run timed out after ${timeoutMs}ms (killed; partial evidence kept)`
    : null
  const passed = !execution.timedOut && !execution.spawnError && execution.code === 0 && failedIndex < 0 && items.length >= steps.length
  return {
    passed,
    items,
    failedIndex,
    error: timeoutError || execution.spawnError || error || (execution.code !== 0 ? `agent-browser exited ${execution.code}` : null),
    timedOut: execution.timedOut,
    exitCode: execution.code,
    durationMs: execution.ms,
    stdout: redact(execution.stdout),
    stderr: redact(execution.stderr),
  }
}

function evalAssert(expression, data) {
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('data', `"use strict"; return (${expression});`)
    return { ok: Boolean(fn(data)), error: null }
  } catch (error) {
    return { ok: false, error: `assert expression failed: ${String(error && error.message || error)}` }
  }
}

async function collectScreenshot(evidenceDir, budgetMs) {
  ensureDir(evidenceDir)
  const target = join(evidenceDir, 'failure.png')
  const timeout = Math.max(500, Number(budgetMs) > 0 ? Number(budgetMs) : SCREENSHOT_TIMEOUT_MS)
  await execAgent(['screenshot', target], { timeoutMs: timeout, cwd: repoRoot() })
  return existsSync(target) ? target : null
}

// ----------------------------------------------------------------- checks
// t11: checks are planned as extra batch commands BEFORE the run so they share
// the steps' single CLI roundtrip. `diff screenshot` gains its verdict from the
// batch item result (its exit code stays 0 even on mismatch — DESIGN §5.3).

const DEFAULT_NETWORK_ASSERT = 'data.status >= 200 && data.status < 400'

/**
 * t13/F5: a `dom_text` check is only a real assertion when a `wait --text`
 * step backs it (DESIGN §5.3). Without one it used to report ok:true — a
 * vacuous pass. Now it is `blocked`: the check did not execute, and the run
 * verdict records why instead of pretending it passed.
 */
function findDomTextStep(steps, check, env) {
  const stepsArray = Array.isArray(steps) ? steps : []
  const expect = substitute(String(check.expect ?? (check.spec || {}).text ?? ''), env)
  const isWaitText = (step) => Array.isArray(step) && step[0] === 'wait' && step.includes('--text')
  const textOf = (step) => substitute(String(step[step.indexOf('--text') + 1] ?? ''), env)
  const rawIndex = check.step
  if (rawIndex !== undefined && rawIndex !== null && rawIndex !== '') {
    const index = Number(rawIndex)
    if (!Number.isInteger(index) || index < 0) return -1
    return isWaitText(stepsArray[index]) && expect !== '' && textOf(stepsArray[index]).includes(expect) ? index : -1
  }
  if (expect === '') return -1
  return stepsArray.findIndex((step) => isWaitText(step) && textOf(step).includes(expect))
}

function planChecks(checks, env, config, steps) {
  const planned = []
  for (const check of checks) {
    const kind = check.kind || 'unknown'
    const spec = check.spec || {}
    if (kind === 'dom_text') {
      const stepIndex = findDomTextStep(steps, check, env)
      if (stepIndex < 0) {
        const expect = substitute(String(check.expect ?? spec.text ?? ''), env)
        planned.push({
          check, argv: null, blocked: true,
          earlyFail: redact(`blocked: dom_text ${JSON.stringify(expect)} has no matching \`wait --text\` step (check.step=${check.step ?? 'n/a'}); add a wait step or drop this check`),
        })
      } else {
        planned.push({ check, argv: null, stepIndex })
      }
    } else if (kind === 'network') {
      const url = substitute(spec.url, env)
      const js = `(async () => { const r = await fetch(${JSON.stringify(url)}, { credentials: 'include' }); const raw = await r.text(); let body = null; try { body = JSON.parse(raw) } catch { body = raw } return { status: r.status, body } })()`
      planned.push({ check, argv: ['eval', js] })
    } else if (kind === 'screenshot') {
      const baselineRel = substitute(spec.baseline, env)
      if (!baselineRel) {
        planned.push({ check, argv: null, earlyFail: 'missing spec.baseline' })
        continue
      }
      const baseline = isAbsolute(baselineRel) ? baselineRel : join(repoRoot(), '.dsh-auto-e2e', baselineRel)
      if (!existsSync(baseline)) {
        planned.push({ check, argv: null, earlyFail: `baseline not found: ${baseline}` })
        continue
      }
      planned.push({ check, argv: ['diff', 'screenshot', '--baseline', baseline], maxMismatchPct: spec.maxMismatchPct ?? config.screenshotDiff.maxMismatchPct })
    } else {
      planned.push({ check, argv: null, earlyFail: `unsupported check kind: ${kind}` })
    }
  }
  let offset = 0
  for (const entry of planned) if (entry.argv) entry.batchOffset = offset++
  return planned
}

function evaluatePlannedChecks(planned, batch, stepCount) {
  const results = []
  let stopped = false
  for (const entry of planned) {
    const check = entry.check
    const kind = check.kind || 'unknown'
    const id = check.id
    if (entry.blocked) {
      results.push({ id, kind, ok: false, blocked: true, detail: entry.earlyFail })
      continue
    }
    if (entry.earlyFail) {
      results.push({ id, kind, ok: false, detail: entry.earlyFail })
      stopped = true
      continue
    }
    if (!entry.argv) {
      results.push({ id, kind: 'dom_text', ok: true, detail: `checked by \`wait --text\` step #${entry.stepIndex}` })
      continue
    }
    if (stopped) {
      results.push({ id, kind, ok: false, detail: 'not executed (an earlier check failed)' })
      continue
    }
    const item = batch.items[stepCount + entry.batchOffset]
    const problem = item ? itemFailure(item) : 'not executed (batch stopped before this check)'
    if (kind === 'network') {
      const data = itemValue(item)
      if (problem || data === undefined) {
        results.push({ id, kind, ok: false, detail: redact(problem || 'no result') })
        stopped = true
        continue
      }
      const expression = (check.spec || {}).assert || DEFAULT_NETWORK_ASSERT
      const verdict = evalAssert(expression, data)
      results.push({
        id, kind, ok: verdict.ok,
        detail: verdict.ok
          ? `HTTP ${data.status}`
          : `HTTP ${data.status} — ${verdict.error || `assert false: ${redact(JSON.stringify(data.body)).slice(0, 300)}`}`,
      })
      if (!verdict.ok) stopped = true
      continue
    }
    if (kind === 'screenshot') {
      const data = (!problem && itemValue(item)) || {}
      const maxPct = typeof entry.maxMismatchPct === 'number' ? entry.maxMismatchPct : 0.5
      const mismatch = typeof data.mismatchPercentage === 'number' ? data.mismatchPercentage : null
      const ok = data.match === true || (mismatch !== null && mismatch <= maxPct)
      results.push({
        id, kind, ok,
        detail: ok
          ? `match (mismatch ${mismatch === null ? 'n/a' : mismatch + '%'})`
          : `mismatch ${mismatch === null ? 'unknown' : mismatch + '%'} > allowed ${maxPct}%`,
      })
      if (!ok) stopped = true
      continue
    }
    results.push({ id, kind, ok: false, detail: redact(problem || 'unsupported check kind') })
    stopped = true
  }
  return results
}

function stepsSucceeded(batch, stepCount) {
  if (batch.timedOut || batch.spawnError) return false
  if (batch.items.length < stepCount) return false
  for (let i = 0; i < stepCount; i++) if (itemFailure(batch.items[i])) return false
  return true
}

function firstFailedStepIndex(batch, stepCount) {
  for (let i = 0; i < Math.min(stepCount, batch.items.length); i++) {
    if (itemFailure(batch.items[i])) return i
  }
  return batch.items.length < stepCount ? batch.items.length : -1
}

/** True once a run in this process has attached a browser (DESIGN §5.7). */
let browserWarm = false

async function runCase(caseId, trigger) {
  return serial(async () => {
    const found = findCase(caseId)
    if (!found) throw new Error(`case not found: ${caseId}`)
    const caseData = found.data
    const config = loadConfig()
    const env = loadVariables(caseData.env).all
    const steps = (caseData.steps || []).map((step) => substitute(step, env))
    if (steps.length === 0) throw new Error('case has no steps')
    const timeoutMs = Number(caseData.timeoutMs) > 0 ? Number(caseData.timeoutMs) : config.defaultTimeoutMs
    const runId = makeRunId()
    const evidenceDir = join(EVIDENCE_DIR, caseData.id, runId)
    const startedAt = new Date().toISOString()
    const started = Date.now()
    // t11: checks ride in the SAME batch as the steps, so one run pays exactly
    // one CLI roundtrip (a warm spawn alone costs ~240ms on this machine).
    const planned = planChecks(caseData.checks || [], env, config, steps)
    const combined = steps.concat(planned.filter((entry) => entry.argv).map((entry) => entry.argv))
    const maxAttempts = 1 + Math.max(0, Number(caseData.retries ?? config.retries ?? 1))
    let attempts = 0
    let last = null
    const attemptBatchMs = []
    do {
      attempts++
      last = await runBatch(combined, timeoutMs)
      attemptBatchMs.push(last.durationMs)
    } while (!stepsSucceeded(last, steps.length) && attempts < maxAttempts)
    const stepsPassed = stepsSucceeded(last, steps.length)
    // coldStart: nothing attached yet in this process, or the first batch paid
    // the Chromium launch (a warm batch is 150–300ms, a launching one ≥2.5s).
    const coldStart = !browserWarm || attemptBatchMs[0] >= COLD_LAUNCH_MS
    browserWarm = true

    const checksStarted = Date.now()
    const checkResults = stepsPassed ? evaluatePlannedChecks(planned, last, steps.length) : []

    const checksPassed = checkResults.every((check) => check.ok)
    const outcome = stepsPassed && checksPassed ? STATUS.pass : STATUS.fail
    const checksMs = Date.now() - checksStarted

    const stepFailureIndex = firstFailedStepIndex(last, steps.length)
    const failedStep = stepFailureIndex >= 0
      ? { index: stepFailureIndex, command: redactDeep(steps[stepFailureIndex] || null), error: redact(last.error) }
      : null

    let screenshotPath = null
    let evidenceMs = 0
    if (outcome !== STATUS.pass) {
      ensureDir(evidenceDir)
      const evidenceStarted = Date.now()
      // Timeouts get a tight tail budget so "timed out" still returns in
      // seconds; ordinary failures can afford the generous screenshot limit.
      const budgetMs = last.timedOut ? EVIDENCE_BUDGET_MS : SCREENSHOT_TIMEOUT_MS
      writeFileSync(join(evidenceDir, 'batch.json'), JSON.stringify({
        exitCode: last.exitCode,
        timedOut: last.timedOut,
        stderr: last.stderr,
        items: redactDeep(last.items),
        stdoutRaw: redactDeep(last.stdout),
      }, null, 2) + '\n', 'utf8')
      screenshotPath = await collectScreenshot(evidenceDir, budgetMs)
      evidenceMs = Date.now() - evidenceStarted
    }

    // DESIGN §5.7: durationMs = t1 - t0 (spawn → last child exit); totalMs is
    // the wall clock the user waits (checks + evidence tail included).
    // t11: the whole batch (steps + checks) is one roundtrip, so durationMs
    // already includes the checks. checksMs stays 0 for the merged path.
    const durationMs = last.durationMs
    const totalMs = Date.now() - started
    const runRecord = {
      runId,
      caseId: caseData.id,
      trigger,
      startedAt,
      durationMs,
      totalMs,
      batchMs: last.durationMs,
      checksMs,
      checksMerged: true,
      evidenceMs,
      attempts,
      retries: attempts - 1,
      outcome,
      checksPassed,
      exitCode: last.exitCode,
      timedOut: last.timedOut,
      coldStart,
      failedStep: failedStep || (checksPassed ? null : { index: null, command: null, error: 'a check failed' }),
      checkResults: redactDeep(checkResults),
      evidenceDir: outcome === STATUS.pass ? null : evidenceDir,
      screenshot: screenshotPath,
    }
    writeJson(join(RUNS_DIR, `${runId}.json`), runRecord)

    const historyEntry = {
      runId,
      at: new Date().toISOString(),
      status: outcome,
      durationMs,
      totalMs,
      retries: attempts - 1,
      failedStep: failedStep ? failedStep.index : null,
      error: failedStep ? failedStep.error : (checksPassed ? null : 'a check failed'),
    }
    caseData.status = outcome
    caseData.updatedAt = historyEntry.at
    caseData.history = [historyEntry, ...(Array.isArray(caseData.history) ? caseData.history : [])].slice(0, 20)
    writeJson(found.file, caseData)

    return { run: runRecord, case: summarizeCase(caseData) }
  })
}

/**
 * t18/t24: Run All — rerun every case in list order (createdAt desc), one at a
 * time on the same serial queue. Stop and ask the user once the failure ratio
 * exceeds 30%, but ONLY when the run has more than 5 cases in total; with ≤5
 * cases the whole list runs even if every case fails. Cases not reached stay
 * untouched (their status is unchanged). `stopReason` stays null unless the
 * early-stop rule actually fired.
 */
async function runAll(trigger) {
  const cases = loadCases()
  const summary = {
    total: cases.length, executed: 0, passed: 0, failed: 0,
    stoppedEarly: false, stopReason: null,
    failureRate: 0, failureRatio: 0, threshold: 0.3, minCasesForEarlyStop: 6,
    runs: [],
  }
  for (const c of cases) {
    let outcome = STATUS.fail
    let runInfo = null
    try {
      const result = await runCase(c.id, trigger)
      runInfo = result.run
      outcome = result.run.outcome
    } catch (error) {
      runInfo = { outcome: STATUS.fail, error: redact(String(error && error.message || error)), failedStep: null }
    }
    summary.executed++
    if (outcome === STATUS.pass) summary.passed++
    else summary.failed++
    summary.failureRate = summary.executed > 0 ? summary.failed / summary.executed : 0
    summary.failureRatio = summary.failureRate
    summary.runs.push({
      id: c.id,
      name: c.name,
      outcome,
      runId: runInfo.runId || null,
      durationMs: typeof runInfo.durationMs === 'number' ? runInfo.durationMs : null,
      totalMs: typeof runInfo.totalMs === 'number' ? runInfo.totalMs : null,
      error: outcome === STATUS.pass ? null : redact(String((runInfo.failedStep && runInfo.failedStep.error) || runInfo.error || 'a check failed')),
    })
    if (summary.total > 5 && summary.failureRatio > summary.threshold && summary.executed < cases.length) {
      summary.stoppedEarly = true
      summary.stopReason = 'failure-ratio-exceeded'
      break
    }
  }
  return summary
}

// ---------------------------------------------------------------- HTTP layer

function isLoopback(req) {
  const address = req.socket && req.socket.remoteAddress
  if (req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['forwarded']) return false
  if (!address) return false
  return address === '::1' || address === '127.0.0.1' || address.startsWith('::ffff:127.')
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2_000_000) { rejectBody(new Error('body too large')); req.destroy() }
    })
    req.on('end', () => {
      if (raw.trim() === '') return resolveBody({})
      const parsed = tryParse(raw)
      if (!parsed || typeof parsed !== 'object') return rejectBody(new Error('invalid JSON body'))
      resolveBody(parsed)
    })
    req.on('error', rejectBody)
  })
}

function guard(req, res, method) {
  if (!isLoopback(req)) { sendJson(res, 403, { error: 'forbidden: loopback only' }); return false }
  if (req.method !== method) { sendJson(res, 405, { error: `method not allowed: ${req.method}` }); return false }
  return true
}

function statePayload(envName) {
  const store = loadStore()
  const { env, vars, secrets } = loadVariables(envName)
  return {
    ok: true,
    title: projectTitle(),
    repoRoot: repoRoot(),
    casesDir: casesDir(),
    localRoot: LOCAL_ROOT,
    cases: loadCases().map(summarizeCase),
    variables: {
      activeEnv: store.activeEnv,
      env,
      envs: Object.keys(store.envs),
      keys: Object.keys(vars),
      secrets: Object.keys(secrets),
      entries: variablesEntries(vars, secrets),
      storePath: STORE_FILE,
      count: Object.keys(vars).length + Object.keys(secrets).length,
    },
  }
}

function variablesEntries(vars, secrets) {
  const entries = [
    ...Object.entries(vars).map(([key, value]) => ({ key, value: String(value ?? ''), secret: false, masked: null })),
    ...Object.keys(secrets).map((key) => ({ key, value: '', secret: true, masked: '••••••' })),
  ]
  return entries.sort((a, b) => a.key.localeCompare(b.key))
}

/** The panel's one-table view for one env. Secret cells are masked; plaintext needs /reveal. */
function variablesPayload(envName) {
  const store = loadStore()
  const { env, vars, secrets } = loadVariables(envName)
  return {
    ok: true,
    storePath: STORE_FILE,
    activeEnv: store.activeEnv,
    env,
    envs: Object.keys(store.envs),
    entries: variablesEntries(vars, secrets),
    vars,
    secrets: Object.keys(secrets).map((key) => ({ key, masked: '••••••' })),
  }
}

/** Environment management for the panel: switch / create / delete. */
function handleEnvAction(res, store, body) {
  const name = String(body.env || '').trim()
  if (body.action === 'setActive') {
    if (!store.envs[name]) return sendJson(res, 404, { ok: false, error: `unknown environment: ${name}` })
    store.activeEnv = name
    saveStore(store)
    return sendJson(res, 200, variablesPayload(name))
  }
  if (body.action === 'createEnv') {
    if (!ENV_NAME_RE.test(name)) {
      return sendJson(res, 400, { ok: false, error: 'invalid environment name: use 1-32 letters, digits, _ or -' })
    }
    if (store.envs[name]) return sendJson(res, 400, { ok: false, error: `environment already exists: ${name}` })
    store.envs[name] = {}
    store.activeEnv = name
    saveStore(store)
    return sendJson(res, 200, variablesPayload(name))
  }
  // deleteEnv
  if (name === 'default') return sendJson(res, 400, { ok: false, error: 'the default environment cannot be deleted' })
  if (!store.envs[name]) return sendJson(res, 404, { ok: false, error: `unknown environment: ${name}` })
  delete store.envs[name]
  if (store.activeEnv === name) store.activeEnv = 'default'
  saveStore(store)
  return sendJson(res, 200, variablesPayload(store.activeEnv))
}

function buildRoutes(logger) {
  return [
    {
      kind: 'exact',
      path: `${API}/state`,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        try {
          const url = new URL(req.url ?? '/', 'http://x')
          sendJson(res, 200, statePayload(url.searchParams.get('env') || undefined))
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/case`,
      handler: async (req, res) => {
        if (!guard(req, res, 'GET')) return
        try {
          const url = new URL(req.url ?? '/', 'http://x')
          const id = url.searchParams.get('id') || ''
          const found = findCase(id)
          if (!found) return sendJson(res, 404, { error: `case not found: ${id}` })
          const latestRun = readJson(join(RUNS_DIR, `${(found.data.history && found.data.history[0] && found.data.history[0].runId) || ''}.json`), null)
          sendJson(res, 200, {
            ok: true,
            case: { ...found.data, secrets: undefined },
            summary: summarizeCase(found.data),
            latestRun,
            variables: Object.keys(loadVariables().secrets),
          })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/run`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const body = await readJsonBody(req)
          const id = String(body.id || '')
          if (!id) return sendJson(res, 400, { error: 'id is required' })
          const result = await runCase(id, 'manual')
          sendJson(res, 200, { ok: true, ...result })
        } catch (error) {
          logger.warn('[auto-e2e] run failed: %s', String(error && error.message || error))
          sendJson(res, 500, { error: redact(String(error && error.message || error)) })
        }
      },
    },
    {
      kind: 'exact',
      path: `${API}/run-all`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const summary = await runAll('run-all')
          sendJson(res, 200, { ok: true, ...summary })
        } catch (error) {
          logger.warn('[auto-e2e] run-all failed: %s', String(error && error.message || error))
          sendJson(res, 500, { error: redact(String(error && error.message || error)) })
        }
      },
    },
    {
      kind: 'exact',
      path: `${API}/settings`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const body = await readJsonBody(req)
          let nextRoot = null
          if (body.repoRoot !== undefined) {
            const raw = String(body.repoRoot || '').trim()
            if (raw === '') return sendJson(res, 400, { ok: false, error: 'project path is required' })
            const resolved = resolve(raw)
            let isDir = false
            try { isDir = statSync(resolved).isDirectory() } catch { isDir = false }
            if (!isDir) return sendJson(res, 400, { ok: false, error: `project path does not exist or is not a directory: ${resolved}` })
            nextRoot = resolved
          }
          let title
          if (body.title !== undefined) {
            title = String(body.title ?? '').trim()
            if (title.length > 60) return sendJson(res, 400, { ok: false, error: 'title too long (max 60 characters)' })
          }
          // Apply repoRoot and title together in one atomic settings write; a
          // combined patch keys the title under the new root, not the old one.
          const patch = {}
          if (nextRoot) patch.repoRoot = nextRoot
          if (title !== undefined) patch.title = title
          if (Object.keys(patch).length > 0) saveSettingsPatch(patch, nextRoot || undefined)
          if (nextRoot) ensureDir(join(repoRoot(), '.dsh-auto-e2e', 'cases'))
          sendJson(res, 200, statePayload())
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/variables`,
      handler: async (req, res) => {
        if (!isLoopback(req)) return sendJson(res, 403, { error: 'forbidden: loopback only' })
        const url = new URL(req.url ?? '/', 'http://x')
        const requestedEnv = url.searchParams.get('env') || undefined
        if (req.method === 'GET') {
          try { return sendJson(res, 200, variablesPayload(requestedEnv)) } catch (error) { return sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
        }
        if (req.method !== 'POST') return sendJson(res, 405, { error: `method not allowed: ${req.method}` })
        try {
          const body = await readJsonBody(req)
          const store = loadStore()
          if (body.action === 'setActive' || body.action === 'createEnv' || body.action === 'deleteEnv') {
            return handleEnvAction(res, store, body)
          }
          const envName = resolveEnv(store, body.env)
          const previous = store.envs[envName] || {}
          const next = {}
          const invalid = []
          if (Array.isArray(body.entries)) {
            // One-table save: the submitted list is authoritative (absent = deleted);
            // an empty secret cell means "leave the stored value alone".
            // t16: an invalid key FAILS the whole save with its row number instead
            // of being silently dropped (the "save then the value disappears" bug).
            body.entries.forEach((item, index) => {
              const key = String((item && item.key) || '').trim()
              if (key === '') return
              if (!KEY_RE.test(key)) { invalid.push({ index, key }); return }
              const value = item && item.value !== undefined && item.value !== null ? String(item.value) : ''
              next[key] = value === '' && previous[key] !== undefined ? previous[key] : value
            })
          } else {
            // Legacy shape ({vars, secrets}) kept for older clients.
            Object.assign(next, previous)
            if (body.vars && typeof body.vars === 'object') Object.assign(next, body.vars)
            if (body.secrets && typeof body.secrets === 'object') {
              for (const [key, value] of Object.entries(body.secrets)) {
                if (typeof value === 'string' && value !== '') next[key] = value
              }
            }
          }
          if (invalid.length > 0) {
            return sendJson(res, 400, {
              ok: false,
              invalid,
              error: `invalid variable key on row ${invalid.map((bad) => `${bad.index + 1} ("${bad.key}")`).join(', ')}: keys must start with a letter or _ and contain only A-Z a-z 0-9 _; nothing was saved`,
            })
          }
          store.envs[envName] = next
          saveStore(store)
          sendJson(res, 200, variablesPayload(envName))
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/reveal`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          const body = await readJsonBody(req)
          const key = String(body.key || '')
          const all = loadVariables(typeof body.env === 'string' ? body.env : undefined).all
          if (!Object.prototype.hasOwnProperty.call(all, key)) return sendJson(res, 404, { error: `unknown variable: ${key}` })
          // Loopback + same-origin only; never logged, never written to evidence.
          sendJson(res, 200, { ok: true, key, value: String(all[key] ?? '') })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
    {
      kind: 'exact',
      path: `${API}/export-env`,
      handler: async (req, res) => {
        if (!guard(req, res, 'POST')) return
        try {
          // Export is a text hand-off: the panel offers copy/download; the host
          // never writes a .env into the project tree (captain's t10 contract).
          const body = await readJsonBody(req)
          const { env, all } = loadVariables(typeof body.env === 'string' ? body.env : undefined)
          sendJson(res, 200, {
            ok: true,
            env,
            envText: envText(all),
            keys: Object.keys(all).length,
            filename: env === 'default' ? '.env' : `.env.${env}`,
            plaintext: true,
            storePath: STORE_FILE,
          })
        } catch (error) { sendJson(res, 500, { error: redact(String(error && error.message || error)) }) }
      },
    },
  ]
}

export function apply(ctx) {
  ensureDir(WS_DIR)
  ensureDir(RUNS_DIR)
  ensureDir(EVIDENCE_DIR)
  ensureDir(casesDir())
  ctx.logger.info('[auto-e2e] ready: repoRoot=%s', repoRoot())
  ctx.effect(() => {
    const disposers = buildRoutes(ctx.logger).map((route) => ctx.webServer.register(route))
    return () => { for (const dispose of disposers) dispose() }
  }, 'auto-e2e: routes')
}

/** Test seam: exposed for node-level self-tests (no GUI needed). Not a public API. */
export const internals = {
  runCase,
  runAll,
  statePayload,
  loadCases,
  summarizeCase,
  parseBatch,
  substitute,
  redactDeep,
  agentEntry,
  loadVariables,
  loadStore,
  variablesPayload,
  projectTitle,
  storeFile: STORE_FILE,
  settingsFile: SETTINGS_FILE,
  envText,
  localRoot: LOCAL_ROOT,
  workspaceDir: WS_DIR,
}
