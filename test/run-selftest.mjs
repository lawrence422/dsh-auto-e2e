// Node-level self-test: drives the real runner (agent-browser + checks) without
// the GUI. Usage: node test/run-selftest.mjs <caseId> [<caseId> ...]
import { internals } from '../index.js'

const ids = process.argv.slice(2)
if (ids.length === 0) ids.push('homepage-smoke')

for (const id of ids) {
  const started = Date.now()
  try {
    const { run, case: summary } = await internals.runCase(id, 'selftest')
    console.log(`\n=== ${id} ===`)
    console.log(`outcome=${run.outcome} attempts=${run.attempts} exit=${run.exitCode} timedOut=${run.timedOut}`)
    console.log(`durationMs=${run.durationMs} (wall from script ${Date.now() - started}ms)`)
    console.log(`failedStep=${JSON.stringify(run.failedStep)}`)
    console.log(`checks=${JSON.stringify(run.checkResults)}`)
    console.log(`evidenceDir=${run.evidenceDir}`)
    console.log(`screenshot=${run.screenshot}`)
    console.log(`case status now: ${summary.status}, history len ${summary.lastRunAt ? 'ok' : 'none'}`)
  } catch (error) {
    console.error(`=== ${id} threw ===\n${error && error.stack || error}`)
    process.exitCode = 1
  }
}
