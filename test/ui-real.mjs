// 真实 GUI 验证（不是桩渲染器）：用 agent-browser 打开正在运行的 DSH GUI，
// 用真实 DOM + 真实 React + 真实插件路由，逐条复验 t16 的五个 UI 症状：
//   1) 环境下拉非空   2) 新建/删除环境可用   3) 变量表能出行（含空态）
//   4) 保存有回显     5) KEY 输入框打字不丢焦点
//
// 前置条件（人类一步）：在同一个 agent-browser 会话里先登录好 GUI。
//   cmd /c agent-browser open http://127.0.0.1:61617 --session auto-e2e-ui --headed
//   （登录墙出现时用令牌/配对批准登录；登录后本脚本直接可用，无需再开浏览器）
// 用法：
//   node test/ui-real.mjs
//   环境变量：AB_SESSION（默认 auto-e2e-ui）、GUI_URL（默认 http://127.0.0.1:61617）
// 退出码：0=全部通过；1=断言失败；2=未登录/面板加载不出来（环境问题，不是插件问题）
import { execFileSync } from 'node:child_process'

const SESSION = process.env.AB_SESSION || 'auto-e2e-ui'
const GUI = process.env.GUI_URL || 'http://127.0.0.1:61617'
// 直接跑 agent-browser 的 node 入口：绕过 WinGet 的 .CMD 垫片（cmd 会把含空格/
// 括号的 eval 表达式拆坏）；在 Windows 上 execFileSync 直接 spawn .cmd 会 EINVAL。
const AB_JS = process.env.AB_JS || 'C:/Users/lo2/AppData/Local/pnpm/global/v11/55dbf1fafa11b946b73899bcaa3075e8c774bc65e44302d2624ff82f8133f066/node_modules/agent-browser/bin/agent-browser.js'

function ab(...args) {
  return execFileSync(process.execPath, [AB_JS, ...args], {
    encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
  })
}

// 先确保会话停在这个 GUI（已登录的会话会直接复用，不重复登录）。
try {
  ab('open', GUI, '--session', SESSION)
} catch (e) {
  console.error(`无法打开 ${GUI}：${e.message}`)
  process.exit(2)
}

function evalJsonFull(expr) {
  const out = ab('eval', expr, '--session', SESSION).trim()
  if (out === '') throw new Error('agent-browser eval returned empty output')
  return JSON.parse(out)
}

let where
try {
  where = evalJsonFull('({ href: location.href, title: document.title, loginWall: document.body.innerText.includes("Connect to this Host") })')
} catch (e) {
  console.error(`无法在会话 ${SESSION} 里执行脚本：${e.message}`)
  console.error(`先打开并登录（保持同一会话名）：`)
  console.error(`  cmd /c agent-browser open ${GUI} --session ${SESSION} --headed`)
  process.exit(2)
}
if (where.loginWall) {
  console.error('未登录：当前页面是 "Connect to this Host" 登录墙。')
  console.error(`先在这个会话里登录（保持会话名 ${SESSION}），再重跑：`)
  console.error(`  cmd /c agent-browser open ${GUI} --session ${SESSION} --headed`)
  console.error('（桌面/网页端点配对批准或输入登录令牌；登录成功后无需重启，直接重跑本脚本。）')
  process.exit(2)
}

// 真正的页面脚本：base64 传递，避免 cmd/引号/括号转义问题。
const script = String.raw`
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const q = (sel) => document.querySelector(sel)
  const report = { ok: true, steps: [] }
  const fail = (m) => { report.ok = false; report.error = m }
  const setVal = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }

  if (!q('[data-dsh-auto-e2e-view]')) {
    const entry = q('[data-dsh-panel-entry="auto-e2e"]')
    if (!entry) return { ok: false, error: 'sidebar entry not found: auto-e2e 插件 client 可能没加载/没启用' }
    entry.click()
    await sleep(900)
  }
  if (!q('[data-dsh-auto-e2e-view]')) return { ok: false, error: 'panel did not mount after clicking sidebar entry' }
  report.steps.push('panel: mounted')

  const casesTab = q('[data-e2e-tab="cases"]')
  const varsTab = q('[data-e2e-tab="vars"]')
  if (!casesTab || !varsTab) return { ok: false, error: 'tabs missing' }
  if (!casesTab.getAttribute('data-e2e-tab-active') && casesTab.getAttribute('data-e2e-tab-active') !== '') {
    casesTab.click(); await sleep(400)
  }
  varsTab.click(); await sleep(1000)

  const select = q('[data-e2e-env-select]')
  if (!select) fail('env select missing')
  else if (select.options.length === 0) fail('env dropdown empty')
  else report.steps.push('envs: ' + [...select.options].map((o) => o.value).join(','))

  if (!q('[data-e2e-vars-table]')) fail('vars table missing')

  // 2) 新建环境：必须出现输入框而不是 window.prompt
  const create = q('[data-e2e-env-create]')
  if (!create) fail('env create button missing')
  else {
    create.click(); await sleep(250)
    const nameInput = q('[data-e2e-env-name]')
    if (!nameInput) fail('env name input missing after 新建环境')
    else {
      nameInput.focus()
      setVal(nameInput, 'ui-smoke'); await sleep(250)
      q('[data-e2e-env-confirm]').click(); await sleep(1500)
      const msg = q('[data-e2e-var-message]')
      const msgText = msg ? msg.textContent : '(no message)'
      report.steps.push('create-env: ' + msgText)
      if (!msg || !msgText.includes('ui-smoke')) fail('create env gave no success message')
      const sel2 = q('[data-e2e-env-select]')
      if (!sel2 || sel2.value !== 'ui-smoke') fail('env select did not switch to ui-smoke')

      // 新建的空环境里必须出现空态行（而不是一张空表）
      if (q('[data-e2e-vars-empty]')) report.steps.push('empty-state: visible after new env')
      else fail('empty state row missing on a fresh env')
    }
  }

  // 3)+5) 新增一行变量，逐字符输入 KEY，焦点必须留在原 input 上
  const add = q('[data-e2e-var-add]')
  if (!add) fail('add var button missing')
  else {
    add.click(); await sleep(200)
    const rows = [...document.querySelectorAll('[data-e2e-var-row]')]
    const row = rows[rows.length - 1]
    const inputs = row ? row.querySelectorAll('input') : []
    const keyInput = inputs[0]
    if (!keyInput) fail('new row input missing (empty state row not replaced?)')
    else {
      keyInput.focus()
      for (const ch of 'UI_SMOKE_KEY') { setVal(keyInput, keyInput.value + ch); await sleep(15) }
      await sleep(250)
      report.steps.push('focus-kept: ' + (document.activeElement === keyInput))
      if (document.activeElement !== keyInput) fail('KEY input lost focus while typing (row remounted)')
      const valueInput = row.querySelector('[data-e2e-var-value]')
      if (!valueInput) fail('VALUE input missing on new row')
      else { setVal(valueInput, 'hello'); await sleep(150) }
    }
  }

  // 4) 保存必须有回显，且能回读到值
  const save = q('[data-e2e-var-save]')
  if (!save) fail('save button missing')
  else {
    save.click(); await sleep(1600)
    const msg = q('[data-e2e-var-message]')
    const msgText = msg ? msg.textContent : '(no message)'
    report.steps.push('save: ' + msgText)
    if (!msg || !msgText.includes('已保存')) fail('save gave no success message')
    try {
      const body = await (await fetch('api/auto-e2e/variables?env=ui-smoke', { headers: { 'cache-control': 'no-cache' } })).json()
      const row = (body.entries || []).find((e) => e.key === 'UI_SMOKE_KEY')
      report.steps.push('server-readback: ' + (row ? String(row.value) : 'missing'))
      if (!row || String(row.value) !== 'hello') fail('server read-back missing UI_SMOKE_KEY=hello')
    } catch (e) { fail('read-back failed: ' + e.message) }
  }

  // 清理：删除 ui-smoke 环境，切回 default
  try {
    const del = q('[data-e2e-env-delete]')
    if (del) {
      del.click(); await sleep(250)
      const confirm = q('[data-e2e-env-delete-confirm]')
      if (confirm) { confirm.click(); await sleep(1500) }
      const msg = q('[data-e2e-var-message]')
      report.steps.push('delete-env: ' + (msg ? msg.textContent : '(no message)'))
    }
    const sel3 = q('[data-e2e-env-select]')
    if (sel3) {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
      setter.call(sel3, 'default')
      sel3.dispatchEvent(new Event('change', { bubbles: true }))
      await sleep(800)
      const opts = [...sel3.options].map((o) => o.value)
      if (opts.includes('ui-smoke')) fail('delete env did not remove ui-smoke from dropdown')
      else report.steps.push('delete-env: dropdown no longer lists ui-smoke')
    }
  } catch (e) { report.steps.push('cleanup: ' + e.message) }

  return report
})()
`

const b64 = Buffer.from(script, 'utf8').toString('base64')
let result
try {
  result = evalJsonFull(`eval(atob(${JSON.stringify(b64)}))`)
  // agent-browser eval 返回 Promise 结果时会包一层；容忍两种形状。
  if (result && result.result !== undefined) result = result.result
} catch {
  console.error('无法解析 eval 结果（见上一步输出）')
  process.exit(1)
}
console.log(JSON.stringify(result, null, 2))
process.exit(result && result.ok ? 0 : 1)
