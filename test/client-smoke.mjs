// 客户端契约自测：加载 client.js 的模块工厂，用桩 React 跑一遍 apply()，
// 断言两个槽位注册（sidebar.panellist + main，同一 PANEL_ID）且组件都是函数。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let loaded = null
globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      const requireStub = (name) => {
        if (name !== 'react') throw new Error(`unexpected require: ${name}`)
        const createElement = (type, props, ...children) => ({ type, props: props || {}, children })
        return {
          createElement,
          useState: (value) => [value, () => {}],
          useEffect: () => {},
          useCallback: (fn) => fn,
        }
      }
      loaded = { id, exports: factory(requireStub) }
    },
  },
}
await import(new URL('../client.js', import.meta.url))
assert.ok(loaded, 'module loader never called')
assert.equal(loaded.id, '@local/dsh-auto-e2e')

const registrations = []
const disposers = []
const ctx = {
  slots: {
    inject(name, register) { disposers.push(register()) },
    register(spec, component) { registrations.push({ spec, component }); return () => {} },
  },
  effect(fn) { fn(); return () => {} },
}

loaded.exports.apply(ctx)
assert.equal(registrations.length, 2, 'expected panellist + main registrations')
const [panellist, main] = registrations
assert.equal(panellist.spec.name, 'sidebar.panellist')
assert.equal(main.spec.name, 'main')
assert.equal(panellist.spec.id, main.spec.key, 'panellist id and main key must be the same PANEL_ID')
assert.equal(typeof panellist.spec.label, 'function')
assert.equal(typeof panellist.spec.label(), 'string')
assert.equal(typeof panellist.component, 'function')
assert.equal(typeof main.component, 'function')

const icon = panellist.component({ size: 16 })
assert.equal(icon.props['data-dsh-panel-entry'], 'auto-e2e')
console.log('client-smoke: OK', loaded.id, panellist.spec.id, panellist.spec.label())
