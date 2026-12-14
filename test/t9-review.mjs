// t9 独立复审：不复用 routes-smoke 的用例，自己造 4 条对抗用例（控制字符/单引号语法错/长 secret/回显结果）。
import { internals } from '../index.js'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CASES = 'D:/work/.dsh-auto-e2e/cases'
const WS = 'C:/Users/lo2/.dsh/dsh-auto-e2e/workspace'
const RUNS = join(WS, 'runs')
const EV = join(WS, 'evidence')
const SEC = join(WS, 'secrets.json')
const FIX = 'file:///D:/work/dsh-auto-e2e/test/fixture'

// 含 tab / LF / CR / 单引号 / 双引号 / 反斜杠 / 中文 / 正则元字符
const S1 = ['A"b\'c', '\\', 'd', '\t', 'E', '\n', 'F', '\r', 'G中文${x}$&|()[]{}'].join('')
const S2 = `LONG_${'x'.repeat(280)}_END`
const backup = existsSync(SEC) ? readFileSync(SEC, 'utf8') : null
const temp = []
const out = {}

function writeCase(id, patch) {
  temp.push(id)
  writeFileSync(join(CASES, `${id}.json`), JSON.stringify({
    schemaVersion: 1, id, format: 'batch', status: '未运行', autoFixDisabled: true, pendingRecompile: false,
    history: [], checks: [], retries: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...patch,
  }, null, 2) + '\n')
}

function variants(secret) {
  const base = String(secret)
  const pick = [base, JSON.stringify(base).slice(1, -1),
    base.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t'),
    base.replaceAll('\\', ''), encodeURIComponent(base), encodeURI(base)]
  return [...new Set(pick.filter((v) => v.length >= 4))]
}

function stringsIn(value, path, acc = []) {
  if (typeof value === 'string') acc.push([path, value])
  else if (Array.isArray(value)) value.forEach((v, i) => stringsIn(v, `${path}[${i}]`, acc))
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) stringsIn(v, `${path}.${k}`, acc)
  return acc
}

function scan(label, file, secrets) {
  const raw = readFileSync(file, 'utf8')
  const hits = []
  for (const [name, secret] of Object.entries(secrets)) {
    for (const form of variants(secret)) {
      if (raw.includes(form)) hits.push(`${label}:${name}:raw:${JSON.stringify(form.slice(0, 30))}`)
    }
    for (const [p, value] of stringsIn(JSON.parse(raw), label)) {
      if (value.includes(secret)) hits.push(`${label}:${name}:parsed:${p}`)
    }
  }
  // 长 secret 的前缀截断泄漏
  if (secrets.S2 && raw.includes(secrets.S2.slice(0, 40))) hits.push(`${label}:S2:prefix`)
  return hits
}

try {
  writeFileSync(SEC, JSON.stringify({ E2E_PASSWORD: S1, E2E_LONG: S2 }, null, 2) + '\n')

  const cases = {
    'zz-t9-echo': {
      steps: [['open', `${FIX}/page.html`], ['click', '${E2E_PASSWORD}']],
      expect: 'selector 回显被抹，但命令名/步号/错误类型保留',
    },
    'zz-t9-eval': {
      steps: [['open', `${FIX}/page.html`], ['eval', "(()=>{throw new Error('${E2E_PASSWORD}')})()"]],
      expect: '单引号破坏 JS 后语法错回显源码也不泄漏',
    },
    'zz-t9-long': {
      steps: [['open', `${FIX}/page.html`], ['click', '${E2E_LONG}']],
      expect: '280 字符 secret 不被截断泄漏前缀',
    },
    'zz-t9-eval-ret': {
      steps: [['open', `${FIX}/page.html`], ['eval', '${E2E_PASSWORD}']],
      expect: 'eval 返回值里的 secret 在 items[].result 中被抹',
    },
  }
  for (const id of Object.keys(cases)) writeCase(id, { name: id, ...cases[id] })

  for (const id of Object.keys(cases)) {
    const res = await internals.runCase(id, 't9-review')
    const run = res.run
    const batchPath = join(run.evidenceDir, 'batch.json')
    const entry = {
      outcome: run.outcome,
      attempts: run.attempts,
      totalMs: run.totalMs,
      durationMs: run.durationMs,
      screenshot: run.screenshot,
      screenshotBytes: run.screenshot ? statSync(run.screenshot).size : 0,
      commandName: run.failedStep && run.failedStep.command && run.failedStep.command[0],
      index: run.failedStep && run.failedStep.index,
      error: run.failedStep && String(run.failedStep.error || '').slice(0, 120),
      hits: [
        ...scan('batch', batchPath, { S1, S2 }),
        ...scan('run', join(RUNS, `${run.runId}.json`), { S1, S2 }),
        ...scan('case', join(CASES, `${id}.json`), { S1, S2 }),
      ],
      maskedInBatch: readFileSync(batchPath, 'utf8').includes('***'),
      titleIntact: readFileSync(batchPath, 'utf8').includes('Auto E2E Fixture'),
    }
    // 2xx response body 直接扫一遍
    entry.responseLeak = JSON.stringify(run).includes(S1) || JSON.stringify(run).includes(S2)
    out[id] = entry
  }
} finally {
  for (const id of temp) {
    rmSync(join(CASES, `${id}.json`), { force: true })
    rmSync(join(EV, id), { recursive: true, force: true })
  }
  if (backup !== null) writeFileSync(SEC, backup)
  for (const f of (await import('node:fs')).readdirSync(RUNS)) {
    const p = join(RUNS, f)
    if (/"caseId": "zz-t9-/.test(readFileSync(p, 'utf8'))) rmSync(p, { force: true })
  }
}
console.log(JSON.stringify(out, null, 2))
