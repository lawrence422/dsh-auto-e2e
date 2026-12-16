/**
 * dsh-auto-e2e — browser half.
 *
 * One left-rail entry (`sidebar.panellist`) + the panel it opens (`main`), same
 * PANEL_ID (FACTS.md §2d). Two tabs only: case list (createdAt desc, detail
 * expands inline) and the one-table workspace variables page (t10). All data
 * comes from the host over same-origin fetch (`api/auto-e2e/*`); this file keeps
 * no state across reloads and never logs variable values.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-auto-e2e',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const PANEL_ID = 'auto-e2e'
    const PANEL_ORDER = 41
    const API = 'api/auto-e2e'

    const STATUS_META = {
      '未运行': { color: '#8c8c8c', label: '未运行' },
      '待验证': { color: '#faad14', label: '待验证' },
      '通过验证': { color: '#52c41a', label: '通过验证' },
      '不通过': { color: '#ff4d4f', label: '不通过' },
    }

    async function apiGet(path) {
      const res = await fetch(`${API}/${path}`, { credentials: 'same-origin' })
      const body = await res.json().catch(() => null)
      if (!res.ok || (body && body.error)) throw new Error((body && body.error) || `HTTP ${res.status}`)
      return body
    }

    async function apiPost(path, payload) {
      const res = await fetch(`${API}/${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload || {}),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok || (body && body.error)) throw new Error((body && body.error) || `HTTP ${res.status}`)
      return body
    }

    function fmtDuration(ms) {
      if (typeof ms !== 'number') return '—'
      if (ms < 1000) return `${ms}ms`
      return `${(ms / 1000).toFixed(2)}s`
    }

    function fmtAgo(iso) {
      if (!iso) return ''
      const then = new Date(iso).getTime()
      if (!Number.isFinite(then)) return ''
      const diff = Math.max(0, Date.now() - then)
      const min = Math.floor(diff / 60000)
      if (min < 1) return '刚刚'
      if (min < 60) return `${min} 分钟前`
      const hours = Math.floor(min / 60)
      if (hours < 24) return `${hours} 小时前`
      return `${Math.floor(hours / 24)} 天前`
    }

    const S = {
      root: {
        display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0,
        fontFamily: 'var(--dsw-font-family)', color: 'var(--dsw-alias-label-primary)',
        fontSize: 13, background: 'var(--dsw-alias-bg-base, transparent)',
      },
      header: { padding: '10px 12px 8px', borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.22))' },
      titleRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
      title: { margin: 0, fontSize: 14, fontWeight: 700 },
      titleInput: {
        flex: 1, minWidth: 90, margin: 0, fontSize: 14, fontWeight: 700, padding: '2px 6px',
        borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.45))',
        background: 'transparent', color: 'inherit',
      },
      repo: { fontSize: 11, opacity: 0.55, marginTop: 2, wordBreak: 'break-all' },
      tabs: { display: 'flex', gap: 6, padding: '8px 12px 0' },
      tab: (active) => ({
        border: 'none', background: active ? 'var(--dsw-alias-bg-l2, rgba(127,127,127,.16))' : 'transparent',
        color: 'inherit', borderRadius: 6, padding: '4px 10px', cursor: 'pointer', fontSize: 12,
        fontWeight: active ? 600 : 400, opacity: active ? 1 : 0.7,
      }),
      body: { flex: 1, minHeight: 0, overflow: 'auto', padding: '8px 12px 14px' },
      row: (running, expanded) => ({
        display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 8px', borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.18))',
        marginBottom: 8, cursor: 'pointer',
        background: running ? 'rgba(22,119,255,.08)' : expanded ? 'rgba(127,127,127,.06)' : 'transparent',
      }),
      dot: (color) => ({ width: 8, height: 8, borderRadius: 4, background: color, marginTop: 5, flex: 'none' }),
      rowMain: { flex: 1, minWidth: 0 },
      name: { fontWeight: 600, wordBreak: 'break-word' },
      meta: { marginTop: 2, fontSize: 11, opacity: 0.62, display: 'flex', gap: 8, flexWrap: 'wrap' },
      runBtn: (disabled) => ({
        flex: 'none', border: '1px solid rgba(22,119,255,.5)', color: '#1677ff', background: 'transparent',
        borderRadius: 6, padding: '2px 9px', fontSize: 12, cursor: disabled ? 'progress' : 'pointer',
        opacity: disabled ? 0.45 : 1,
      }),
      btn: { border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.4))', background: 'transparent', color: 'inherit', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: 'pointer' },
      // Native <select> dropdowns are rendered by the OS/Chromium popup, not by
      // page CSS. In the dark theme the inherited light text landed on the
      // default white popup (white-on-white). Force light scheme + explicit
      // colors on the control and every option so the list is always readable.
      select: {
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.4))',
        background: '#fff', color: '#111', colorScheme: 'light',
        borderRadius: 6, padding: '3px 8px', fontSize: 12, cursor: 'pointer',
      },
      option: { background: '#fff', color: '#111' },
      block: { marginBottom: 12 },
      label: { fontSize: 11, opacity: 0.6, marginBottom: 3 },
      pre: { margin: 0, padding: 8, borderRadius: 6, background: 'rgba(127,127,127,.10)', fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 220, overflow: 'auto' },
      tag: { fontSize: 10.5, padding: '1px 6px', borderRadius: 10, background: 'rgba(127,127,127,.16)' },
      warn: { fontSize: 10.5, color: '#b8860b' },
      err: { color: '#ff4d4f', fontSize: 12, marginBottom: 8 },
      check: (ok) => ({ fontSize: 12, color: ok ? '#52c41a' : '#ff4d4f', marginBottom: 4 }),
      inline: {
        marginTop: 6, paddingTop: 8, borderTop: '1px dashed var(--dsw-alias-border-l1, rgba(127,127,127,.28))',
        cursor: 'default', maxWidth: '100%',
      },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: { textAlign: 'left', fontSize: 11, opacity: 0.6, fontWeight: 500, padding: '2px 4px 6px' },
      td: { padding: '2px 4px', verticalAlign: 'middle' },
      keyInput: {
        width: '100%', minWidth: 90, padding: '3px 8px', fontSize: 12, borderRadius: 6,
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.35))', background: 'transparent',
        color: 'inherit', fontFamily: 'ui-monospace, monospace',
      },
      valInput: {
        width: '100%', padding: '3px 8px', fontSize: 12, borderRadius: 6,
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.35))', background: 'transparent', color: 'inherit',
      },
      masked: { fontSize: 12, letterSpacing: 2, opacity: 0.8, padding: '3px 8px', display: 'block' },
      iconBtn: (active) => ({
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.35))', background: active ? 'rgba(22,119,255,.10)' : 'transparent',
        color: 'inherit', borderRadius: 6, padding: '2px 7px', fontSize: 11.5, cursor: 'pointer', lineHeight: 1.4,
        whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 3, flex: 'none',
      }),
      actionBtn: {
        border: 'none', background: 'transparent', color: '#ff4d4f', borderRadius: 6,
        padding: '2px 6px', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', flex: 'none',
      },
      opsRow: {
        display: 'flex', gap: 6, justifyContent: 'flex-end', alignItems: 'center',
        flexWrap: 'nowrap', whiteSpace: 'nowrap',
      },
      promptInput: {
        width: '100%', boxSizing: 'border-box', minHeight: 320, resize: 'vertical',
        border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.35))', borderRadius: 6,
        padding: '8px 10px', background: 'transparent', color: 'inherit',
        fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12, lineHeight: 1.6,
      },
      envPath: { fontSize: 11, opacity: 0.55, marginTop: 2, wordBreak: 'break-all' },
      hint: { fontSize: 11.5, opacity: 0.6, lineHeight: 1.7 },
    }

    function StatusDot({ status }) {
      const meta = STATUS_META[status] || STATUS_META['未运行']
      return h('span', { style: S.dot(meta.color), title: meta.label })
    }

    function DetailInline({ detail, onSaveExpect }) {
      const c = detail.case
      const run = detail.latestRun
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [saving, setSaving] = useState(false)
      const [note, setNote] = useState(null)
      const [noteError, setNoteError] = useState(null)
      const startEdit = () => {
        if (saving) return
        setDraft(c.expect || '')
        setNote(null)
        setNoteError(null)
        setEditing(true)
      }
      const cancelEdit = () => {
        if (saving) return
        setEditing(false)
        setDraft('')
      }
      const saveExpect = async () => {
        const text = draft.trim()
        if (!text) { setNoteError('expect 不能为空'); return }
        setSaving(true)
        setNote(null)
        setNoteError(null)
        try {
          const result = await onSaveExpect(c.id, text)
          setEditing(false)
          setDraft('')
          if (result && result.warning) setNoteError(`expect 已保存，但模型优化未完成：${result.warning}`)
          else setNote('已保存 expect，并已调用模型按提示词优化 steps 与 checks')
        } catch (e) {
          setNoteError(String(e && e.message || e))
        } finally {
          setSaving(false)
        }
      }
      return h('div', { style: S.inline, 'data-e2e-detail': c.id },
        h('div', { style: S.block, 'data-e2e-expect-block': c.id },
          h('div', { style: S.label }, 'expect（人写的需求）'),
          editing
            ? h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-start' } },
              h('textarea', {
                style: { ...S.pre, flex: 1, minWidth: 0, minHeight: 64, resize: 'vertical', boxSizing: 'border-box', fontFamily: 'inherit', color: 'inherit', border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.45))', cursor: 'text' },
                value: draft, autoFocus: true, readOnly: saving, 'data-e2e-expect-input': c.id,
                onChange: (e) => setDraft(e.target.value),
                onBlur: () => { if (!saving) cancelEdit() },
                onKeyDown: (e) => {
                  if (e.key === 'Escape') { e.preventDefault(); cancelEdit() }
                },
              }),
              h('button', {
                style: { ...S.btn, flex: 'none', opacity: saving ? 0.55 : 1, cursor: saving ? 'progress' : 'pointer' },
                disabled: saving, 'data-e2e-expect-save': c.id,
                onMouseDown: (e) => e.preventDefault(),
                onClick: () => { saveExpect() },
              }, saving ? '优化中…' : '保存'),
            )
            : h('div', {
              style: { ...S.pre, cursor: saving ? 'progress' : 'text' }, role: 'button', tabIndex: 0,
              title: '点击编辑 expect', 'data-e2e-expect': c.id,
              onClick: startEdit,
              onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startEdit() } },
            }, c.expect || '点击编辑 expect'),
          note ? h('div', { style: { fontSize: 11.5, marginTop: 5, color: '#2e7d32' }, 'data-e2e-expect-note': '' }, note) : null,
          noteError ? h('div', { style: { fontSize: 11.5, marginTop: 5, color: '#ff4d4f' }, 'data-e2e-expect-error': '' }, noteError) : null,
        ),
        h('div', { style: S.block },
          h('div', { style: S.label }, `steps（${(c.steps || []).length}）`),
          h('div', { style: S.pre }, (c.steps || []).map((s, i) => `${i}. ${JSON.stringify(s)}`).join('\n')),
        ),
        h('div', { style: S.block },
          h('div', { style: S.label }, `checks（${(c.checks || []).length}）`),
          (c.checks || []).length === 0 ? h('div', { style: { opacity: 0.6 } }, '无') : h('div', null,
            (c.checks || []).map((check) => {
              const result = (run && run.checkResults || []).find((r) => r.id === check.id)
              return h('div', { key: check.id, style: S.check(result ? result.ok : null) },
                `${result ? (result.blocked ? '⛔' : (result.ok ? '✓' : '✗')) : '·'} ${check.id} [${check.kind}] `,
                result ? result.detail : JSON.stringify(check.spec || {}),
              )
            }),
          ),
        ),
        run ? h('div', { style: S.block },
          h('div', { style: S.label }, '最近一次运行'),
          h('div', { style: S.pre },
            `runId     ${run.runId}\n` +
            `outcome   ${run.outcome}    attempts ${run.attempts}    exit ${run.exitCode}    timeout ${run.timedOut}\n` +
            `duration  ${run.durationMs}ms    total ${run.totalMs}ms    coldStart ${run.coldStart}\n` +
            (run.failedStep ? `failed    step ${run.failedStep.index} ${JSON.stringify(run.failedStep.command || '')}\n          ${run.failedStep.error || ''}\n` : '') +
            (run.screenshot ? `screenshot ${run.screenshot}\n` : '') +
            (run.evidenceDir ? `evidence  ${run.evidenceDir}` : ''),
          ),
        ) : null,
        h('div', { style: S.block },
          h('div', { style: S.label }, `history（${(c.history || []).length}）`),
          (c.history || []).length === 0 ? h('div', { style: { opacity: 0.6 } }, '从未运行') : h('div', null,
            (c.history || []).map((entry) => h('div', { key: entry.runId, style: { fontSize: 11.5, marginBottom: 4, opacity: 0.8 } },
              `${entry.at}  ${entry.status}  ${fmtDuration(entry.durationMs)}` +
              (entry.failedStep != null ? `  step ${entry.failedStep}` : '') +
              (entry.error ? `  ${entry.error}` : ''),
            )),
          ),
        ),
      )
    }

    function CaseRow({ item, expanded, detail, running, onToggle, onRun, onSaveExpect }) {
      return h('div', { 'data-e2e-case-row': item.id },
        h('div', {
          style: S.row(running, expanded), role: 'button', 'data-e2e-case-toggle': item.id,
          onClick: () => onToggle(item.id),
          title: expanded ? '收起详情' : '展开详情',
        },
          h(StatusDot, { status: item.status }),
          h('div', { style: S.rowMain },
            h('div', { style: S.name }, `${expanded ? '▾ ' : '▸ '}${item.name}`),
            h('div', { style: S.meta },
              h('span', null, item.status),
              h('span', null, '耗时 ', fmtDuration(item.lastDurationMs)),
              item.lastRunAt ? h('span', null, fmtAgo(item.lastRunAt)) : null,
              h('span', null, `${item.stepCount} 步 / ${item.checkCount} 检查`),
              item.pendingRecompile ? h('span', { style: S.warn }, '待重编译') : null,
              item.bugRefs && item.bugRefs.length ? h('span', { style: S.tag }, item.bugRefs.join(' · ')) : h('span', { style: S.warn }, '⚠ 未关联 bug'),
            ),
          ),
          h('button', {
            style: S.runBtn(running), disabled: running, 'data-e2e-run': item.id,
            onClick: (event) => { event.stopPropagation(); onRun(item.id) },
          }, running ? '跑…' : '▶ Run'),
        ),
        expanded
          ? (detail
            ? h(DetailInline, { detail, onSaveExpect })
            : h('div', { style: S.hint }, '加载详情…'))
          : null,
      )
    }

    function CasesTab({ state, runningId, expandedId, details, onToggle, onRun, onSaveExpect }) {
      if (!state) return h('div', { style: { opacity: 0.6 } }, '加载中…')
      if (!state.cases || state.cases.length === 0) {
        return h('div', { style: { opacity: 0.6, lineHeight: 1.7 } },
          '还没有用例。在 ', h('code', null, state.casesDir), ' 放一个 .json 用例后刷新。')
      }
      return h('div', { 'data-e2e-case-list': '' },
        state.cases.map((c) => h(CaseRow, {
          key: c.id, item: c, expanded: expandedId === c.id, detail: details[c.id] || null,
          running: runningId === c.id, onToggle, onRun, onSaveExpect,
        })),
      )
    }

    /** Inline eye / eye-off glyph (t26: no emoji; stays on one line). */
    function EyeIcon({ closed }) {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', style: { flex: 'none' },
      },
        h('path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z' }),
        h('circle', { cx: 12, cy: 12, r: 3 }),
        closed ? h('path', { d: 'M3 3l18 18' }) : null,
      )
    }

    /**
     * Per-environment variables (t16). One table for the selected env, a picker
     * to switch, and 新建/删除 for the env list. Saving posts the whole table
     * plus the env; an invalid key comes back as a 400 naming the row and every
     * typed row is kept on screen (the "saved value disappears" bug).
     * t28: the eye button is the only hide/show control; entry.secret is the
     * single state. A hidden row renders `••••••`, and turning a persisted
     * hidden row back to plain fetches its real value through reveal (loopback only).
     */
    function VarsTab({ onSaved, env: envProp }) {
      const [entries, setEntries] = useState(null)
      const [storePath, setStorePath] = useState('')
      const [envs, setEnvs] = useState([])
      const [envName, setEnvName] = useState(envProp || '')
      const [message, setMessage] = useState(null)
      const [exported, setExported] = useState(null)
      const [error, setError] = useState(null)
      const [saving, setSaving] = useState(false)
      const [creatingEnv, setCreatingEnv] = useState(false)
      const [confirmDelete, setConfirmDelete] = useState(false)
      const [newEnvName, setNewEnvName] = useState('')
      const rid = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
        ? crypto.randomUUID()
        : `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

      const load = useCallback(async (which) => {
        try {
          const query = which ? `?env=${encodeURIComponent(which)}` : ''
          const fresh = await apiGet(`variables${query}`)
          // The picker must never render empty: a host that predates env
          // support answers without `envs`, and the user still needs a table.
          setEnvs(Array.isArray(fresh.envs) && fresh.envs.length > 0 ? fresh.envs : ['default'])
          setEnvName(fresh.env || fresh.activeEnv || 'default')
          setEntries((fresh.entries || []).map((entry) => ({
            // Stable per-row id: the react key must NOT change while the user
            // types a KEY (key={`${index}:${entry.key}`} remounted the row on
            // every keystroke and stole focus).
            id: rid(),
            key: entry.key,
            value: entry.secret ? '' : String(entry.value ?? ''),
            secret: entry.secret === true,
            persisted: true,
          })))
          setStorePath(fresh.storePath || '')
          setError(null)
        } catch (e) { setError(String(e.message || e)) }
      }, [])

      // The env picker lives in the panel header (global, affects Run/Run All).
      // It persists activeEnv on the host, and the parent passes the new env down.
      useEffect(() => { load(envProp || undefined) }, [load, envProp])

      if (error && !entries) return h('div', { style: S.err }, error)
      if (!entries) return h('div', { style: { opacity: 0.6 } }, '加载中…')

      const patch = (index, next) => setEntries((prev) => prev.map((entry, i) => (i === index ? { ...entry, ...next } : entry)))
      const remove = (index) => setEntries((prev) => prev.filter((_, i) => i !== index))
      const add = () => setEntries((prev) => [...prev, { id: rid(), key: '', value: '', secret: false, persisted: false }])

      const envAction = async (payload, okText) => {
        setSaving(true)
        try {
          await apiPost('variables', payload)
          setMessage(okText)
          await load(payload.env || envName)
          if (onSaved) onSaved()
        } catch (e) { setError(String(e.message || e)) }
        finally { setSaving(false) }
      }

      // window.prompt is disabled inside Electron/webviews (it returns ''), so
      // the old "新建环境" button appeared dead. Create/delete use inline UI.
      const submitCreateEnv = () => {
        const name = newEnvName.trim()
        if (!name) { setError('请输入环境名称'); return }
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) {
          setError('环境名只能包含字母/数字/下划线/短横线，且以字母或下划线开头')
          return
        }
        setNewEnvName('')
        setCreatingEnv(false)
        envAction({ action: 'createEnv', env: name }, `已创建环境 ${name}`)
      }

      const confirmDeleteEnv = () => {
        const name = envName
        setConfirmDelete(false)
        if (name === 'default') return
        envAction({ action: 'deleteEnv', env: name }, `已删除环境 ${name}`)
      }

      // t28: the eye button toggles entry.secret directly (single state source;
      // no checkbox). Hidden -> shown on a persisted row with no loaded value
      // fetches the real value through /reveal; shown -> hidden keeps the
      // loaded value so a second click shows it again without refetching.
      const toggleSecret = async (entry, index) => {
        setError(null)
        if (entry.secret === true) {
          patch(index, { secret: false })
          if (entry.value === '' && entry.persisted && entry.key.trim() !== '') {
            try {
              const body = await apiPost('reveal', { key: entry.key.trim(), env: envName })
              patch(index, { value: String(body.value ?? '') })
            } catch (e) { setError(String(e.message || e)) }
          }
        } else {
          patch(index, { secret: true })
        }
      }

      const save = async () => {
        setSaving(true)
        setMessage(null)
        setError(null)
        const kept = entries
          .map((entry, index) => ({ entry, visibleRow: index + 1 }))
          .filter(({ entry }) => entry.key.trim() !== '')
        try {
          const payload = kept.map(({ entry }) => ({ key: entry.key.trim(), value: entry.value, secret: entry.secret === true }))
          await apiPost('variables', { entries: payload, env: envName })
          setMessage(`已保存到环境「${envName}」的本地变量库（导出可拷 .env）`)
          await load(envName)
          if (onSaved) onSaved()
        } catch (e) {
          // Keep the typed rows on screen: the server names the bad row.
          // Blank KEY rows are not submitted, so translate the server's
          // submitted-row number back to the row the user sees in the table.
          const message = String(e.message || e).replace(/\brow (\d+)\b/g, (whole, n) => {
            const hit = kept[Number(n) - 1]
            return hit ? `row ${hit.visibleRow}` : whole
          })
          setError(message)
        }
        finally { setSaving(false) }
      }

      const exportEnv = async () => {
        try {
          const body = await apiPost('export-env', { env: envName })
          setExported({ text: body.envText || '', filename: body.filename || '.env' })
          setMessage(`已生成环境「${body.env || envName}」的 .env 文本（${body.keys} 个变量）。用「复制」或「下载」，不要放进 git 仓库。`)
        } catch (e) { setError(String(e.message || e)) }
      }

      const copyEnv = async () => {
        try {
          await navigator.clipboard.writeText(exported.text)
          setMessage('已复制到剪贴板')
        } catch (e) { setError(`复制失败：${String(e.message || e)}`) }
      }

      const downloadEnv = () => {
        const blob = new Blob([exported.text], { type: 'text/plain;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = exported.filename
        document.body.appendChild(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }

      const isSecret = (entry) => entry.secret === true
      return h('div', { 'data-e2e-vars': '' },
        error ? h('div', { style: S.err }, error) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, margin: '2px 0 8px', flexWrap: 'wrap' } },
          h('span', { style: { ...S.hint, margin: 0 } }, `当前环境：${envName}`),
          h('button', {
            style: S.btn, disabled: saving, 'data-e2e-env-create': '',
            onClick: () => { setCreatingEnv((v) => !v); setConfirmDelete(false); setNewEnvName('') },
          }, '新建环境'),
          h('button', {
            style: S.btn, disabled: saving || envName === 'default', 'data-e2e-env-delete': '',
            onClick: () => { setConfirmDelete((v) => !v); setCreatingEnv(false) },
          }, '删除环境'),
        ),
        creatingEnv ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', margin: '0 0 8px' } },
          h('input', {
            style: S.keyInput, autoFocus: true, value: newEnvName, placeholder: '环境名，如 staging',
            'data-e2e-env-name': '',
            onChange: (e) => setNewEnvName(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') submitCreateEnv() },
          }),
          h('button', { style: S.btn, onClick: submitCreateEnv, disabled: saving, 'data-e2e-env-confirm': '' }, '创建'),
          h('button', { style: S.btn, onClick: () => { setCreatingEnv(false); setNewEnvName('') }, 'data-e2e-env-cancel': '' }, '取消'),
        ) : null,
        confirmDelete ? h('div', { style: { ...S.block, background: 'rgba(190,30,30,.08)' } },
          h('div', { style: S.label }, `确定删除环境「${envName}」及其全部变量？`),
          h('div', { style: { display: 'flex', gap: 6, marginTop: 6 } },
            h('button', { style: S.btn, onClick: confirmDeleteEnv, disabled: saving, 'data-e2e-env-delete-confirm': '' }, '确认删除'),
            h('button', { style: S.btn, onClick: () => setConfirmDelete(false), 'data-e2e-env-delete-cancel': '' }, '取消'),
          ),
        ) : null,
        h('div', { style: S.hint }, '所有变量（含密码）只存在本机插件存储（不进项目、不进 git）；按环境隔离，运行用例注入当前环境（用例可写 env 指定），脚本里写 ${KEY}。'),
        h('table', { style: S.table, 'data-e2e-vars-table': '' },
          h('thead', null, h('tr', null,
            h('th', { style: { ...S.th, width: '26%' } }, 'KEY'),
            h('th', { style: S.th }, 'VALUE'),
            h('th', { style: { ...S.th, width: 180, whiteSpace: 'nowrap' }, 'data-e2e-var-ops-head': '' }, '隐藏'),
          )),
          h('tbody', null, entries.length === 0
            ? h('tr', null, h('td', { colSpan: 3, style: { ...S.td, opacity: 0.6 }, 'data-e2e-vars-empty': '' },
              '这个环境还没有变量，点下面「+ 新增变量」。'))
            : entries.map((entry, index) => {
            const secret = isSecret(entry)
            return h('tr', { key: entry.id, 'data-e2e-var-row': entry.id },
              h('td', { style: S.td },
                h('input', {
                  style: S.keyInput, value: entry.key, placeholder: 'KEY',
                  'data-e2e-var-key': entry.id,
                  onChange: (e) => patch(index, { key: e.target.value }),
                }),
              ),
              h('td', { style: S.td },
                secret
                  ? h('span', { style: S.masked }, '••••••')
                  : h('input', {
                    style: S.valInput, value: entry.value,
                    type: 'text',
                    placeholder: 'VALUE',
                    'data-e2e-var-value': entry.id,
                    onChange: (e) => patch(index, { value: e.target.value }),
                  }),
              ),
              h('td', { style: { ...S.td, whiteSpace: 'nowrap' } },
                h('div', { style: S.opsRow },
                  h('button', {
                    style: S.iconBtn(secret === false), title: secret ? '显示明文（仅本机）' : '隐藏（掩码）',
                    'data-e2e-var-eye': entry.id, 'aria-label': secret ? '显示明文' : '隐藏该变量',
                    onClick: () => toggleSecret(entry, index),
                  }, h(EyeIcon, { closed: secret === false }), h('span', null, secret ? '显示' : '隐藏')),
                  h('button', {
                    style: S.actionBtn, title: '删除这一行', 'data-e2e-var-remove': entry.key,
                    onClick: () => remove(index),
                  }, '删除'),
                ),
              ),
            )
          })),
        ),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' } },
          h('button', { style: S.btn, onClick: add, 'data-e2e-var-add': '' }, '+ 新增变量'),
          h('button', { style: S.btn, onClick: save, disabled: saving, 'data-e2e-var-save': '' }, saving ? '保存中…' : '保存'),
          h('button', { style: S.btn, onClick: exportEnv }, '导出 .env'),
        ),
        message ? h('div', { style: { fontSize: 11.5, opacity: 0.85, marginTop: 8, color: '#2e7d32' }, 'data-e2e-var-message': '' }, message) : null,
        storePath ? h('div', { style: S.envPath }, `本地存储：${storePath}（不进项目、不进 git）`) : null,
        exported ? h('div', { style: S.block },
          h('div', { style: S.label }, '导出的 .env 文本（明文，请手动保存到本机安全位置）'),
          h('textarea', {
            readOnly: true, value: exported.text, rows: 6, spellCheck: false,
            style: { ...S.pre, width: '100%', boxSizing: 'border-box', fontFamily: 'ui-monospace, monospace' },
          }),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 6 } },
            h('button', { style: S.btn, onClick: copyEnv }, '复制'),
            h('button', { style: S.btn, onClick: downloadEnv }, '下载 .env'),
            h('button', { style: S.btn, onClick: () => setExported(null) }, '收起'),
          ),
        ) : null,
        null,
      )
    }

    /**
     * t26: editable prompt that drives the DSH model when authoring/repairing
     * E2E cases. Ships a default; a custom copy is stored on the host under
     * ~/.dsh/dsh-auto-e2e/prompt.json (global, outside the project tree).
     */
    function PromptTab() {
      const [info, setInfo] = useState(null)
      const [draft, setDraft] = useState('')
      const [saving, setSaving] = useState(false)
      const [message, setMessage] = useState(null)
      const [error, setError] = useState(null)

      const apply = (body, nextMessage) => {
        setInfo({
          prompt: body.prompt || '',
          defaultPrompt: body.defaultPrompt || '',
          isCustom: body.isCustom === true,
        })
        setDraft(body.prompt || '')
        setError(null)
        if (nextMessage !== undefined) setMessage(nextMessage)
      }

      useEffect(() => {
        let alive = true
        apiGet('prompt')
          .then((body) => { if (alive) apply(body) })
          .catch((e) => { if (alive) setError(String(e.message || e)) })
        return () => { alive = false }
      }, [])

      const save = async () => {
        setSaving(true)
        setMessage(null)
        setError(null)
        try {
          const body = await apiPost('prompt', { prompt: draft })
          apply(body, '已保存提示词（后续 AI 编写/修复 E2E 用例将使用它）')
        } catch (e) { setError(String(e.message || e)) }
        finally { setSaving(false) }
      }

      const reset = async () => {
        setSaving(true)
        setMessage(null)
        setError(null)
        try {
          const body = await apiPost('prompt', { reset: true })
          apply(body, '已恢复默认提示词')
        } catch (e) { setError(String(e.message || e)) }
        finally { setSaving(false) }
      }

      const copy = async () => {
        try {
          await navigator.clipboard.writeText(draft)
          setMessage('已复制提示词到剪贴板')
        } catch (e) { setError(`复制失败：${String(e.message || e)}`) }
      }

      return h('div', { 'data-e2e-prompt': '' },
        error ? h('div', { style: S.err, 'data-e2e-prompt-error': '' }, error) : null,
        h('div', { style: S.hint },
          '提示词用于 DSH 模型编写/修复基于 agent-browser 的 E2E 测试脚本（自动判断默认验收标准、失败自愈）；',
          '全局保存在本机插件目录，不进项目。留空保存或点「恢复默认」会回到默认提示词。',
        ),
        info
          ? h('div', { style: { ...S.hint, margin: '6px 0 8px', opacity: 0.8 }, 'data-e2e-prompt-state': '' },
            `当前：${info.isCustom ? '自定义提示词' : '默认提示词'}`)
          : h('div', { style: { opacity: 0.6, margin: '6px 0 8px' } }, '加载提示词…'),
        h('textarea', {
          style: S.promptInput, value: draft, rows: 18, spellCheck: false,
          'data-e2e-prompt-input': '', placeholder: '加载提示词…',
          onChange: (e) => setDraft(e.target.value),
        }),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
          h('button', { style: S.btn, disabled: saving, onClick: save, 'data-e2e-prompt-save': '' }, saving ? '保存中…' : '保存'),
          h('button', { style: S.btn, disabled: saving, onClick: reset, 'data-e2e-prompt-reset': '' }, '恢复默认'),
          h('button', { style: S.btn, onClick: copy, 'data-e2e-prompt-copy': '' }, '复制'),
        ),
        message
          ? h('div', { style: { fontSize: 11.5, opacity: 0.85, marginTop: 8, color: '#2e7d32' }, 'data-e2e-prompt-message': '' }, message)
          : null,
      )
    }

    function Panel() {
      const [tab, setTab] = useState('cases')
      const [state, setState] = useState(null)
      const [details, setDetails] = useState({})
      const [expandedId, setExpandedId] = useState(null)
      const [runningId, setRunningId] = useState(null)
      const [error, setError] = useState(null)
      const [titleEditing, setTitleEditing] = useState(false)
      const [titleDraft, setTitleDraft] = useState('')
      const [savingTitle, setSavingTitle] = useState(false)
      const [projectEditing, setProjectEditing] = useState(false)
      const [projectDraft, setProjectDraft] = useState('')
      const [savingProject, setSavingProject] = useState(false)
      const [switchingEnv, setSwitchingEnv] = useState(false)
      const [runningAll, setRunningAll] = useState(false)
      const [runAllMessage, setRunAllMessage] = useState(null)

      const refresh = useCallback(async () => {
        try { setState(await apiGet('state')); setError(null) }
        catch (e) { setError(String(e.message || e)) }
      }, [])

      useEffect(() => { refresh() }, [refresh])

      const loadDetail = useCallback(async (id) => {
        try {
          const body = await apiGet(`case?id=${encodeURIComponent(id)}`)
          setDetails((prev) => ({ ...prev, [id]: body }))
        } catch (e) { setError(String(e.message || e)) }
      }, [])

      const toggleCase = useCallback((id) => {
        setExpandedId((prev) => {
          if (prev === id) return null
          return id
        })
      }, [])

      const saveExpect = useCallback(async (id, expect) => {
        const result = await apiPost('recompile', { id, expect })
        await loadDetail(id)
        await refresh()
        return result
      }, [loadDetail, refresh])

      // Lazy detail fetch when a row expands (and no cached copy yet).
      useEffect(() => {
        if (expandedId && details[expandedId] === undefined) loadDetail(expandedId)
      }, [expandedId, details, loadDetail])

      const run = useCallback(async (id) => {
        setRunningId(id)
        setError(null)
        try {
          const result = await apiPost('run', { id })
          await refresh()
          if (result && result.case) {
            setDetails((prev) => {
              const existing = prev[id]
              if (!existing) return prev
              return { ...prev, [id]: { ...existing, case: { ...existing.case, ...result.case }, latestRun: result.run } }
            })
          }
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setRunningId(null)
        }
      }, [refresh])

      // Run All: rerun every case in list order (host serializes them and stops
      // once the failure ratio exceeds 30%, but only when the run has more than
      // 5 cases in total; asking the user to review first).
      const runAll = useCallback(async () => {
        setRunningAll(true)
        setError(null)
        setRunAllMessage(null)
        try {
          const result = await apiPost('run-all', {})
          await refresh()
          const parts = [`已重跑 ${result.executed}/${result.total} 条：通过 ${result.passed}，失败 ${result.failed}`]
          if (result.stoppedEarly) {
            parts.push(`失败率 ${Math.round((Number(result.failureRate) || 0) * 100)}% 超过 30%（仅当用例总数超过 5 条时才会提前停止），已提前停止——请先确认失败的用例，再决定是否继续重跑`)
          }
          setRunAllMessage(parts.join('；'))
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setRunningAll(false)
        }
      }, [refresh])

      const saveTitle = async () => {
        setSavingTitle(true)
        setError(null)
        try {
          await apiPost('settings', { title: titleDraft.trim() })
          setTitleEditing(false)
          await refresh()
        } catch (e) { setError(String(e.message || e)) }
        finally { setSavingTitle(false) }
      }

      const saveProject = async () => {
        const next = projectDraft.trim()
        if (!next) { setError('请输入项目路径'); return }
        setSavingProject(true)
        setError(null)
        try {
          await apiPost('settings', { repoRoot: next })
          setProjectEditing(false)
          setDetails({})
          setExpandedId(null)
          setRunAllMessage(null)
          await refresh()
        } catch (e) { setError(String(e.message || e)) }
        finally { setSavingProject(false) }
      }

      const switchEnv = useCallback(async (next) => {
        if (!next) return
        setSwitchingEnv(true)
        setError(null)
        try {
          await apiPost('variables', { action: 'setActive', env: next })
          await refresh()
        } catch (e) { setError(String(e.message || e)) }
        finally { setSwitchingEnv(false) }
      }, [refresh])

      const varsInfo = (state && state.variables) || {}
      const envs = Array.isArray(varsInfo.envs) && varsInfo.envs.length > 0 ? varsInfo.envs : ['default']
      const activeEnv = varsInfo.env || varsInfo.activeEnv || 'default'
      const customTitle = state && typeof state.title === 'string' ? state.title : ''
      const titleText = customTitle || 'E2E 用例'
      const count = state && Array.isArray(state.cases) ? state.cases.length : 0

      return h('div', { 'data-dsh-auto-e2e-view': '', style: S.root },
        h('div', { style: S.header },
          h('div', { style: S.titleRow },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 } },
              titleEditing
                ? [
                  h('input', {
                    key: 'title-input', style: S.titleInput, value: titleDraft, autoFocus: true,
                    'data-e2e-title-input': '', placeholder: 'E2E 用例（留空=恢复默认）',
                    onChange: (e) => setTitleDraft(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter') saveTitle()
                      if (e.key === 'Escape') { setTitleEditing(false); setTitleDraft('') }
                    },
                  }),
                  h('button', { key: 'title-save', style: S.btn, disabled: savingTitle, 'data-e2e-title-save': '', onClick: saveTitle }, '保存'),
                  h('button', { key: 'title-cancel', style: S.btn, 'data-e2e-title-cancel': '', onClick: () => { setTitleEditing(false); setTitleDraft('') } }, '取消'),
                ]
                : [
                  h('h2', { key: 'title', style: S.title, 'data-e2e-title': '' }, `${titleText}${state ? ` (${count})` : ''}`),
                  h('button', {
                    key: 'title-edit', style: S.iconBtn(false), title: '给面板改名', 'data-e2e-title-edit': '',
                    onClick: () => { setTitleDraft(customTitle); setTitleEditing(true) },
                  }, '✎'),
                ],
            ),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flex: 'none' } },
              h('span', { style: { ...S.hint, margin: 0 } }, '环境变量'),
              h('select', {
                style: S.select, value: activeEnv, 'data-e2e-env-select': '',
                disabled: switchingEnv || !state,
                onChange: (e) => switchEnv(e.target.value),
              }, envs.map((name) => h('option', { key: name, value: name, style: S.option }, name))),
            ),
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' } },
            h('span', { style: { ...S.hint, margin: 0 } }, '项目位置：'),
            projectEditing
              ? [
                h('input', {
                  key: 'proj-input', style: { ...S.keyInput, flex: 1, minWidth: 140 }, value: projectDraft, autoFocus: true,
                  'data-e2e-project-input': '', placeholder: '例如 D:\\work\\my-project',
                  onChange: (e) => setProjectDraft(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') saveProject()
                    if (e.key === 'Escape') { setProjectEditing(false); setProjectDraft('') }
                  },
                }),
                h('button', { key: 'proj-save', style: S.btn, disabled: savingProject, 'data-e2e-project-save': '', onClick: saveProject }, '保存'),
                h('button', { key: 'proj-cancel', style: S.btn, 'data-e2e-project-cancel': '', onClick: () => { setProjectEditing(false); setProjectDraft('') } }, '取消'),
              ]
              : [
                h('span', { key: 'proj-path', style: { ...S.repo, marginTop: 0 }, 'data-e2e-project-path': '' }, state ? state.repoRoot : ''),
                h('button', {
                  key: 'proj-edit', style: S.btn, title: '切换项目（用例/基线读自该项目的 .dsh-auto-e2e/）',
                  'data-e2e-project-edit': '',
                  onClick: () => { setProjectDraft(state ? state.repoRoot : ''); setProjectEditing(true) },
                }, '切换项目'),
              ],
          ),
        ),
        h('div', { style: S.tabs },
          [['cases', '用例'], ['vars', '环境变量'], ['prompt', '提示词']].map(([key, label]) => h('button', {
            key, style: S.tab(tab === key), onClick: () => setTab(key),
            'data-e2e-tab': key, 'data-e2e-tab-active': tab === key ? '' : undefined,
          }, label)),
        ),
        h('div', { style: S.body },
          error ? h('div', { style: S.err }, error) : null,
          // t22: the Run All bar sits outside both views (below the tabs, above
          // cases-view/vars-view) so it stays visible and right-aligned on either tab.
          h('div', {
            style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' },
            'data-e2e-run-all-bar': '',
          },
            runAllMessage
              ? h('span', { style: { fontSize: 11.5, opacity: 0.75, marginRight: 'auto', lineHeight: 1.6 }, 'data-e2e-run-all-message': '' }, runAllMessage)
              : null,
            h('button', {
              style: S.runBtn(runningAll || !state || count === 0),
              disabled: runningAll || !state || count === 0 || runningId !== null,
              'data-e2e-run-all': '', title: '按列表顺序重跑全部用例（用例总数超过 5 条且失败率超过 30% 时提前停止并询问）',
              onClick: runAll,
            }, runningAll ? 'Run All 中…' : 'Run All ▷'),
          ),
          // Both tab panes stay mounted and toggle with display:none so an
          // unsaved variable draft and its error survive a tab switch.
          h('div', { key: 'cases-view', style: tab === 'cases' ? undefined : { display: 'none' } },
            h(CasesTab, {
              state, runningId, expandedId, details, onToggle: toggleCase, onRun: run, onSaveExpect: saveExpect,
            }),
          ),
          h('div', { key: 'vars-view', style: tab === 'vars' ? undefined : { display: 'none' } },
            h(VarsTab, { onSaved: refresh, env: activeEnv }),
          ),
          h('div', { key: 'prompt-view', style: tab === 'prompt' ? undefined : { display: 'none' } },
            h(PromptTab),
          ),
        ),
      )
    }

    function Icon({ size }) {
      return h('svg', {
        'data-dsh-panel-entry': PANEL_ID,
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 7, cy: 7, r: 4.2 }),
        h('path', { d: 'M10.2 10.2 14 14' }),
        h('path', { d: 'M5.2 7.1 6.6 8.5 9 5.7' }),
      )
    }

    const inject = ['slots']

    function apply(ctx) {
      const disposers = []
      try {
        disposers.push(
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, label: () => 'Auto E2E' }, Icon),
          ),
        )
        disposers.push(
          ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel)),
        )
      } catch (error) {
        console.warn('[auto-e2e] panel registration failed:', error)
      }
      ctx.effect(() => () => { for (const dispose of disposers.splice(0)) dispose() }, 'auto-e2e: ui mounts')
    }

    return { apply, inject }
  },
})
