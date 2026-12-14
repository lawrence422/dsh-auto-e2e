# FACTS.md — dsh-auto-e2e 事实底稿（t1，核实日期 2026-12-13）

> 只写已核实的事实与出处。每条都标明"从哪看见的"，方便 architect/builder 复核。
> 环境：DSH Desktop，`C:\Users\lo2\.dsh\profiles\desktop`，运行时 checkout 在 `...\resources\app.asar\dsh`。

---

## 1. 向当前会话注入一条 agent 可见消息

### 1a. Host 侧拿 Agent（按 sessionId）
- `ctx.agents.get(sessionId)` 取活着的 Agent；`ctx.agents.list()` 列举；`agent.status === 'running'` 判运行中。
  - 出处：`@deepseek-ai/dsh-agent` README「Create or resume an agent」「Drive an agent's conversation」。
  - 实测出处：`...\node_modules\@stofone\dsh-agent-roster\lib\captain-inject.js:471`（`const sessionId = typeof agent?.id === "string" ? agent.id : ""`）、`:527`（`agents.get(sessionId)`）。
  - 结论：**agent.id === sessionId**，面板里拿到 sessionId 就能直接 `ctx.agents.get()`。

### 1b. 唤醒与投递（三个不同的语义，别混）
| API | 语义 | 是否唤醒 |
|---|---|---|
| `agent.followup(msg)` | 排一轮新的 user 消息，唤醒驱动 | 是 |
| `agent.steer(msg)` | 作为"下一步输入"塞进去，正在跑的轮次吃掉 | 是（下一 step） |
| `agent.inject(msg)` | 只进上下文，不唤醒；等下一次被 admit 的 step | 否 |

- 出处：`dsh-agent/README.md`「Drive an agent's conversation」原文：`followup() queues an ordinary next-turn prompt and wakes the driver; steer() submits next-step input and wakes it; inject() adds model-facing context without waking the driver`；`practices.md:29` 再强调 "`agent.inject()` does not wake it"。
- **失败回填必须用 `followup` 或 `steer`；只用 `inject` 会静默躺在 inbox 里不动。**

### 1c. 消息怎么构造
```js
import { createUserMessage } from '@deepseek-ai/dsh-llm'
const agent = ctx.agents.get(sessionId)
agent.followup(createUserMessage({
  content: [{ type: 'text', text: '【auto-e2e 失败】用例 xxx 失败：…' }],
  source: { kind: 'user' },
}))
```
- `createUserMessage` 来自 **`@deepseek-ai/dsh-llm`**（`@nanmicoder/dsh-agent-teams/lib/index.js:22` 的 import）。
- 真实用例：`@nanmicoder/dsh-agent-teams/lib/command.js:92` 就是这样把 `/agent-teams …` 喂回队长的；`lib/index.js:307` 用 `captain.steer(createUserMessage({...}))` 送控制消息。
- `content` 是消息 part 数组；**实测只确认了 `{type:'text'}`**。其余 part 类型没验（见 §5）。

### 1d. "结构化"能做到什么程度
- 可以：text 里放 Markdown / JSON 代码块；`source.kind` 自定义成插件名（README 示例 `source: { kind: 'my-plugin' }`）。
- 不可以：往 Session 里写自定义事件类型。`practices.md:21` 原文：live `Session.append()` 无法设 `ignorable: true`，读者会拒绝重开 Session；`appendPluginRecord()` 留给官方实验包。→ **失败回填只能是普通 user 消息（文本），不能是自定义卡片事件**。想要卡片只能走 `conversation.chat.node` 挂已有事件（未验证）。

### 1e. Client → Host 自定义 HTTP 路由
```js
// host 侧（roster index.js:172-175）
ctx.inject(["webServer", "connection"], (webCtx) => {
  const guard = createAuthGate(webCtx)                       // 依赖 connection 服务做同源围栏
  webCtx.effect(() => webCtx.webServer.register({
    kind: "exact", path: "/plugins/dsh-agent-roster/library", handler: (req, res) => {…},
  }), "label")
})
```
- 路径约定 **`/plugins/<npm 包名>/<action>`**（roster client.js:31-44 一整排常量）。
- `kind` 实测有两种：`"exact"`（roster、agent-teams、dsh-pet）与 `"prefix"`（dsh-agent-team-ui-testing/index.js:1302）。同一路径重复注册会抛错（dsh-mobile-plugin/lib/impl.js:587 注释）。
- WebSocket 升级另走 `ctx.webServer.registerUpgrade(...)`（mobile-plugin lib/impl.js:246、better-sidebar lib/index.js:10536）。
- 鉴权：roster `createAuthGate(webCtx)`；agent-teams `authenticatedWebRoutes(webServer, () => ctx.get('connection'))`（lib/index.js:179）。**不要在插件里硬编码端口**——同源请求 + `ctx.webServer.port` 取当前端口。
- client 侧：
```js
const response = await fetch("/plugins/dsh-agent-roster/library", { credentials: "same-origin", cache: "no-store" })
```
  （roster client.js:90、:140 原文）——**相对路径、同源凭据**，别写 `http://127.0.0.1:61617`。

---

## 2. 本地插件从零到"左栏出现图标"

### 2a. 包清单（以已安装的 skill-explorer 为样板）
`C:\Users\lo2\.dsh\profiles\desktop\node_modules\@linxin666\dsh-client-ui-skill-explorer\package.json`：
```json
{
  "name": "@linxin666/dsh-client-ui-skill-explorer",
  "type": "module", "main": "lib/index.js", "icon": "icon.svg",
  "exports": { ".": {…}, "./client": { "default": "./lib/client.js" }, "./locale/zh.json": … },
  "dsh": {
    "engines": { "dsh": ">=0.3.0-alpha.1" },
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "inject": ["@deepseek-ai/dsh-client-locale", "…dsh-client-ui-renderer", "…dsh-client-ui-layout"] }
  },
  "peerDependencies": { "@deepseek-ai/dsh": ">=0.3.0-alpha.1", "react": "^19.3.1" }
}
```
配套 `cordis.patch.yml`（同目录，全文 7 行）：
```yaml
- insert:
    - id: ui-skill-explorer
      name: '@linxin666/dsh-client-ui-skill-explorer'
```
- 要点：`dsh.bundle.patch` 必须指向自己的 patch；`dsh.client.platform:"web"`；`exports["./client"]` 指向浏览器半边；`icon` 必须存在（显示检查会看）。

### 2b. 进 profile（三条等价路径）
1. **工具**（agent 用这条）：`plugin_manager { action:"install_bundle", target:"D:\\work\\dsh-auto-e2e" }`（target 是**绝对包目录**）。`application:"applied"` 才算生效；`warnings` 要看。
2. GUI：**Plugins → Add plugin → 选本地目录**。
3. CLI（样板 patch 注释里写的官方写法）：`dsh plugin --profile desktop add link:D:\work\dsh-auto-e2e`。
- 依据：`dsh-doc/references/plugin-development.md` 全文；skill-explorer `cordis.patch.yml` 第 3-4 行注释原文 `install with: dsh plugin --profile web add link:<repo>/packages/dsh-skill-explorer`。
- 安装会写入 profile 的 `package.json`：`dependencies` 增项 + `dsh.profile.bundles` 增项（现文件可见 `@linxin666/dsh-client-ui-skill-explorer` 在两边都有）。

### 2c. 改完怎么生效
- `install_bundle` 对**已安装同一 spec** 返回 `already-installed`，不会重装/重载。
- 本地 link 包改了文件后：对那一行再调 `plugin_manager { action:"set_plugin", target:"<row id>", enabled:true }` 触发重载，**不用重启**（plugin-development.md 第 11 节）；`application` 字段是唯一判据。
- 浏览器半边（client.js）改动：走 client 模块加载器，重载后新开的页面/刷新生效；本会话声明 `pnpm run dev:web` 只对源码 checkout 有效，不适用这里的 Desktop 安装。

### 2d. 左栏图标 + 主面板（两个槽，同一个 id）
```js
// client.js 入口（roster client.js:18 同款）
window.__ModuleLoader__.load({ id: "@stofone/dsh-agent-roster", factory(require) { … return defineClient() } })

// 列表槽：图标 + 标题
ctx.slots.inject("sidebar.panellist", () => ctx.slots.register(
  { name: "sidebar.panellist", id: PANEL_ID, order: 20, locale: NS, label: () => t("settings.nav") },
  function Icon(props) { /* React 组件，props.size, props.active */ },
))
// 主槽：面板本体，key 必须等于上面的 id
ctx.slots.register({ name: "main", key: PANEL_ID, locale: NS }, Panel)
```
- 出处：`...\@stofone\dsh-agent-roster\client.js:3853-3887`（逐行对得上）；文件头注释 :14-16 原文：``位置：`main` 键控槽 + `sidebar.panellist` 列表槽，同一个 PANEL_ID 关联``；:28-29 ``主面板身份：`main` 槽的 key 与 `sidebar.panellist` 的 id 必须一致``。
- 图标是**注册时传的第二个参数（React 组件）**，不是 manifest 字段；`order` 控制位置。
- 可抄的更小样板：`C:\Users\lo2\.dsh\profiles\desktop\node_modules\@linxin666\dsh-client-ui-skill-explorer\lib\client.js`。

---

## 3. agent-browser 0.45.0 的脚本契约（全部实测）

命令：`agent-browser.cmd`（`agent-browser.ps1` 会被 ExecutionPolicy 拦；`agent-browser --version` → `0.45.0`）。首次调用会拉起常驻 daemon（stderr `[agent-browser] launched browser`）。

### 3a. batch —— 一条脚本一次进程
```powershell
'[["open","file:///…/a.html"],["wait","--text","Hello A","--timeout","4000"],["get","title"],["click","#nope"]]' |
  agent-browser.cmd batch --json
```
实测四条（a.html 存在，`#nope` 不存在）：
- 输出**一个 JSON 数组**，每项 `{command, error, result, success}`；`--bail` 时数组**在首个失败项处截断**（4 项 vs 不 bail 的 5 项）。
- 任一命令失败 → **进程 exit 1**（`--bail` 与否都一样）。全成功 exit 0。
- `--bail` = 遇到第一个错误停止（默认继续跑完）。
- `--omit-command` 只把 command 换成 `index`，不改变 error/result。
- 失败项 `error` 是可直接展示的英文原因，如 `"Element not found: #nope. Verify the selector, role, or name is correct and the element exists in the DOM."`。
- 单条命令失败：stderr 打 `✗ …`，exit 1；成功 stdout `✓ …`，exit 0。

### 3b. wait —— 断言的主力（失败即 exit 1）
- 形态：`wait <selector>` / `wait <ms>` / `--text <str>` / `--fn <expr>` / `--url <pat>` / `--load <state>` / `--state visible|hidden|attached|detached` / `--download [path]`。
- `--timeout <ms>` 只作用于"会等"的形态（实测 `wait --text … --timeout 2000` 超时 → stderr `✗ Wait timed out after 2000ms`、exit 1）。
- **重要**：`is visible` 对**不存在的元素**返回 `{"success":false,"error":"Element not found: #nope…"}`、exit 1（本次实测）；对**存在但不可见**的元素返回 `visible:false` 且 `success:true`、exit 0（早前团队实测，本次未复验）。→ 断言若依赖"可见性"必须读 JSON 里的值，别把 exit 0 当通过。稳妥做法：统一用 wait 家族。

### 3c. diff screenshot —— 视觉基线，注意它不靠 exit code 报失败
```powershell
agent-browser.cmd diff screenshot --baseline base.png --json
```
实测（同尺寸两页，差 1641/716816 像素 = 0.229%）：
```json
{"success":true,"data":{"match":false,"mismatchPercentage":0.22892904176246065,
 "differentPixels":1641,"totalPixels":716816,"dimensionMismatch":null,"diffPath":null}, "error":null}
```
- **图像不匹配时 exit code 仍是 0**（实测两次都 `exit=0`）。→ 机器判定必须读 `data.match`（bool）/ `data.mismatchPercentage`；**exit code 只能判"命令跑没跑完"**。
- 选项：`-b/--baseline <file>` 必填；`-t/--threshold <0-1>` 是**颜色距离阈值**（默认 0.1），不是"允许差异百分比"；`-o/--output <file>` 存差异图；`--selector`、`--full`。
- `dimensionMismatch` 非 null 表示截图尺寸变了（布局级变化）。
- 相关的另两条：`diff snapshot`（DOM 快照，错误码 `no_baseline`/`baseline_mismatch`/`file_not_found`）、`diff url <u1> <u2>`。

### 3d. 边界
- `batch` 没有整体超时参数（`batch --help` 未列 `--timeout`；主帮助里的 `--timeout` 只挂在 webmcp/flow 下）→ **外层必须用宿主 jobs/子进程超时兜底**。
- 崩溃/超时后有没有证据：本次未构造出"命令卡住"的实例；已知失败路径都有 error 文本。列为待验（§5）。

---

## 4. 持久化与凭据

### 4a. `~/.dsh` 实况（`C:\Users\lo2\.dsh`）
```
.credentials.yaml        ← 凭据文件（见 4c）
profiles\desktop\        ← 当前 profile（package.json + cordis.patch.yml + node_modules）
profiles\web\
sessions\  attachments\  logs\  cache\
storages\                ← 见 4b
dsh-market\ dsh-pet\ dsh-ops\ ui-testing\ agent-roster\ …   ← 每个插件自己的目录
```
- 惯例：**插件自己的状态放 `~/.dsh/<plugin-id>/`**（实测上列目录都是插件自建，非框架约定文件）。

### 4b. `ctx.storageDomain`（如果要用框架存储）
- `~/.dsh/storages\` 下现有：`dsh-context\`、`mobile-plugin\`、`remote_config\`、`session_projcache\`、`workspace.json`。
- 机制：`@deepseek-ai/dsh-storage` hub + `dsh-storage-json` 后端 + `dsh-storage-domain`，消费者 `ctx.storageDomain` 开域读写（storage README「A minimal composition」）。域是 JSON 值、原子写、带版本。
- 判断：auto-e2e 的用例/运行记录是**插件私有数据**，用 `~/.dsh/dsh-auto-e2e/` 直接读写更简单；只有要走框架缓存/多进程并发时才用 storageDomain。

### 4c. 凭据接口（密码/系统凭据）
- 文件：`~/.dsh/.credentials.yaml`，`version: 1`，两节：`refs`（环境变量名 → 值）+ `records`（`<owner>/<id>` → `kind: api-key|grant`，grant payload 原样存）。
- API：`ctx.credentials.set/unset/resolve/describe`（值永不暴露给 UI）与 `readRecord/describeRecord/listRecords/modifyRecord/deleteRecord`；`modifyRecord` 是**唯一**记录写路径。
  - 插件写自己的：`ctx.credentials.modifyRecord(credentialKey('<owner>','<id>'), async () => ({ kind:'grant', payload:{…} }))`（credentials README）。
- 权限：POSIX 只允许 owner 读，**Windows 没有 mode 检查、直接跳过**；**没有 OS keychain provider**（README「Who can read the file」+ Dev Note，官方 deferred）。
- 重要限制：agent 的工具进程和你是同一个 OS 用户，**agent 能读这个文件**——它不是隔离边界。
- 对 auto-e2e 的结论：本插件不需要密码；若测试站点要登录，用 agent-browser 自己的 `auth save/login` 或 `--state` 登录态文件，不要动 DSH 凭据。要存 token 才用 records。

---

## 5. 不可行 / 未知（先别设计成依赖）
1. **`cordis_inspect` 的 query 参数在这个部署里失效**：`{}`、`{service:"agents"}`、`{service:"credentials"}` 三次返回同一份 provider 目录，`input` 被忽略 → 契约只能读包 README/源码。
2. **不能写自定义 Session 事件类型**（`practices.md:21`），失败回填只能是普通 user 消息。
3. **batch 无整体超时**；超时后是否保留已完成步骤的证据，未构造实例验证。
4. **`diff screenshot` 没有"不匹配即非零退出"开关**，runner 必须解析 `--json`。
5. `createUserMessage` 的 content part 全类型未确认（只实测 `{type:'text'}`）。
6. 面板 props 里"当前会话 id"的确切字段名没验证（t3 在竖切里确认；备选：`ctx.get('sessionController')` 列会话，roster 的 library 路由就这么干，index.js:187）。
7. Web 端与 Host 端口：GUI 当前是 `http://127.0.0.1:61617`，但插件必须用同源相对路径（§1e），端口变化不敏感。

---

## 6. 补充核实（captain，2026-12-13，解 DESIGN §7 第 6/7 条）

`agent-browser.cmd --help` 实际列出（帮助本身 exit 1，正常）：
- `console [--clear]` 查看页面 console 日志；`errors [--clear]` 查看页面 JS 错误 → **证据采集的 console.txt 可用**。
- `state save/load/list/clear/show/clean`、`--state <path>`（cookies + storage 登录态文件）→ 登录态可复用，不必把密码塞进每一步。
- `trace start/stop [path]`（Chrome DevTools trace）、`network`、`snapshot`、`react inspect` 亦可作为追加证据来源。
- 多会话隔离：帮助里没有 `--session`；**沿用单会话串行**设计即可。
