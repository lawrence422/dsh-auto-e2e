// 独立验证（verifier）。不改实现，只造临时用例验证判定/超时/脱敏/测速，用完自删并恢复 secrets。
import { internals } from '../index.js'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CASES = 'D:/work/.dsh-auto-e2e/cases'
const WORKSPACE = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace'
const SECRETS = join(WORKSPACE, 'secrets.json')
const MARKER = 'VERIFY_MARKER_9f3a4c_DO_NOT_LEAK'
const FIXTURE = 'file:///D:/work/dsh-auto-e2e/test/fixture'
const tempIds = []
const backupSecrets = existsSync(SECRETS) ? readFileSync(SECRETS, 'utf8') : null

function writeCase(id, patch) {
  tempIds.push(id)
  const body = {
    schemaVersion: 1,
    id,
    format: 'batch',
    status: '未运行',
    autoFixDisabled: true,
    pendingRecompile: false,
    history: [],
    tags: ['verifier-temp'],
    files: [],
    bugRefs: [],
    checks: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...patch,
  }
  writeFileSync(join(CASES, `${id}.json`), JSON.stringify(body, null, 2), 'utf8')
}

function walkJson(dir, hit) {
  const acc = []
  if (!existsSync(dir)) return acc
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) acc.push(...walkJson(p, hit))
    else if (name.endsWith('.json')) {
      let text = ''
      try { text = readFileSync(p, 'utf8') } catch { continue }
      if (hit(text)) acc.push(p)
    }
  }
  return acc
}

async function safe(label, id) {
  try {
    const res = await internals.runCase(id, 'verifier-independent')
    const r = res.run
    return {
      label,
      caseId: id,
      outcome: r.outcome,
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      attempts: r.attempts,
      retries: r.retries,
      durationMs: r.durationMs,
      batchMs: r.batchMs,
      checksPassed: r.checksPassed,
      coldStart: r.coldStart,
      failedStep: r.failedStep,
      checks: (r.checkResults || []).map((c) => ({ id: c.id, kind: c.kind, ok: c.ok, detail: c.detail })),
      evidenceDir: r.evidenceDir,
      screenshot: r.screenshot,
    }
  } catch (error) {
    return { label, caseId: id, error: String((error && error.stack) || error) }
  }
}

const results = {}
try {
  // ① 红底图 vs 浅色基线：内容明显不同，必须判不通过；agent-browser 自身 exit code 仍应是 0。
  writeCase('zz-verify-red-vs-baseline', {
    name: '验证：红底图与浅色基线不一致必须判不通过',
    expect: '截图差异约 100%，面板应判不通过，而 agent-browser exit code 仍为 0。',
    steps: [['open', `${FIXTURE}/page-red.html`]],
    checks: [{ id: 'c1', kind: 'screenshot', spec: { baseline: 'baselines/homepage-smoke/c3.png', maxMismatchPct: 0.5 } }],
  })
  results.redBaseline = await safe('redBaseline', 'zz-verify-red-vs-baseline')

  // ② 超时兜底：wait 60s，1200ms 外层超时必须杀掉。
  writeCase('zz-verify-timeout', {
    name: '验证：超时必须被外层杀掉且判不通过',
    expect: 'wait 60000ms，timeoutMs=1200 → timedOut=true、判不通过、有证据。',
    steps: [['open', `${FIXTURE}/page.html`], ['wait', '60000']],
    timeoutMs: 1200,
  })
  results.timeout = await safe('timeout', 'zz-verify-timeout')

  // ③ 证据脱敏：把 secret 替换进失败用例的命令行，检查证据/运行记录是否泄漏明文。
  writeFileSync(SECRETS, JSON.stringify({ E2E_PASSWORD: MARKER }, null, 2) + '\n', 'utf8')
  writeCase('zz-verify-secret-leak', {
    name: '验证：吞了 secret 的失败证据不得留明文',
    expect: 'eval 注入 ${E2E_PASSWORD} 后故意失败，证据与运行记录不得出现 marker 明文。',
    steps: [
      ['open', `${FIXTURE}/page.html`],
      ['eval', "document.title='${E2E_PASSWORD}'"],
      ['wait', '--text', '绝对不存在-xyz-123', '--timeout', '800'],
    ],
  })
  results.secret = await safe('secret', 'zz-verify-secret-leak')
  results.secretLeak = {
    evidenceFilesWithMarker: walkJson(join(WORKSPACE, 'evidence'), (t) => t.includes(MARKER)),
    runFilesWithMarker: walkJson(join(WORKSPACE, 'runs'), (t) => t.includes(MARKER)),
  }
  if (results.secret && results.secret.evidenceDir) {
    try {
      const batch = JSON.parse(readFileSync(join(results.secret.evidenceDir, 'batch.json'), 'utf8'))
      results.secret.evidenceBatch = {
        keys: Object.keys(batch),
        itemKeys: Array.isArray(batch.items) && batch.items[0] ? Object.keys(batch.items[0]) : null,
        firstItem: Array.isArray(batch.items) ? batch.items[0] : null,
      }
    } catch (error) {
      results.secret.evidenceBatch = { readError: String((error && error.message) || error) }
    }
  }

  // ④ 5 次连跑 homepage-smoke（热），记录端到端耗时与 agent 侧耗时。
  results.timing = []
  for (let i = 1; i <= 5; i += 1) {
    const r = await safe(`smoke${i}`, 'homepage-smoke')
    results.timing.push({ i, outcome: r.outcome, durationMs: r.durationMs, batchMs: r.batchMs, attempts: r.attempts, error: r.error })
  }
} finally {
  for (const id of tempIds) {
    rmSync(join(CASES, `${id}.json`), { force: true })
    rmSync(join(WORKSPACE, 'evidence', id), { recursive: true, force: true })
  }
  if (backupSecrets !== null) writeFileSync(SECRETS, backupSecrets, 'utf8')
  const tempRuns = walkJson(join(WORKSPACE, 'runs'), (t) => /"caseId"\s*:\s*"zz-verify-/.test(t))
  for (const p of tempRuns) rmSync(p, { force: true })
  results.cleanup = { removedCases: tempIds, removedRuns: tempRuns.length, secretsRestored: backupSecrets !== null }
}

console.log(JSON.stringify(results, null, 2))
