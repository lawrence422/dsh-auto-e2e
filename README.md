# dsh-auto-e2e

DeepSeek Harness 插件：给 agent 装上一条**确定性 E2E 闭环**。

```
开发完 → 写用例 → 批量跑（零 token） → 查看失败原因 → 修复 → 回归 → 沉淀
```

## 它解决什么

- agent 改完代码无法自证「真的能跑」，只能靠读代码或手写 Playwright。
- agent-browser 每条命令都是一次进程 + 模型往返，编译/回归慢到不可接受。
- 修过的 bug 没有回归网，下次改动容易复发。

插件把 E2E 变成插件内的一等公民：**用例列表（按创建时间倒序）、单条 Run、Run All、三类机器断言、环境变量、可定制的 AI 编写规范提示词、expect 点击编辑并由模型优化 steps/checks**。

## 功能

### 用例面板（左侧边栏 Auto E2E）

- 面板标题可改名（✎），项目位置可切换（读该项目自己的 `.dsh-auto-e2e/`）。
- 三个标签页：**用例 / 环境变量 / 提示词**。
- 用例列表**按创建时间倒序**；显示状态（未运行 / 通过验证 / 不通过）、耗时、步数/检查数、`bugRefs`。
- 单条 **Run**；顶部 **Run All** 按列表顺序串行重跑全部（用例总数超过 5 条且失败率超过 30% 时提前停止并提示）。
- 展开用例详情：步骤、每项检查结果、失败步骤/原因、失败截图证据。
- 详情里的 `expect` **点击即可编辑**，同一行最右侧有**保存**按钮；未保存（失焦/Esc）恢复原值；保存后插件先用你的提示词调用当前默认模型重写该用例的 `steps` 与 `checks`，校验通过后写回并刷新（状态回到「未运行」）；模型失败时 `expect` 已保存、旧 steps/checks 保留并显示失败原因。

### 零模型执行

- 用例编译为 **agent-browser token 数组**，整批经 stdin JSON 一次传给 `agent-browser batch --json`：**一次进程启动跑完整条用例**，执行路径里没有大模型。
- 三类机器断言（`checks`）：
  - `dom_text`：`wait --text` 文案断言（必须对应一个真实等待步骤，否则判 blocked）；
  - `network`：对请求结果求值 JS 表达式（默认 2xx/3xx，可断言结构/条数）；
  - `screenshot`：`diff screenshot --baseline` 基线比对（不匹配时 CLI 仍 exit 0，因此插件读 `match/mismatchPercentage` 判定）。
- 超时/失败时记录证据（失败截图、日志、检查明细），超时路径有短预算避免拖慢返回。

### 环境变量（按环境隔离）

- 支持多环境（`default` / 自建）；右上角「环境变量」下拉一键切换当前环境，用例可用 `env` 指定环境。
- 变量表每行只有**眼睛按钮**切换隐藏（`••••••` +「显示」）与显示（明文 + 带斜杠眼 +「隐藏」）；新行默认明文，点一下眼睛即隐藏并随保存持久化。
- 支持新增变量、删除变量、保存、**导出 .env**（明文导出会有提示）；新建/删除环境带确认。
- 变量只存在**本机插件存储** `~/.dsh/dsh-auto-e2e/variables.json`，**不进项目、不进 git**；面板与日志默认打码，按需点眼睛 `reveal` 明文（本地回环接口）。
- 执行时注入当前环境，脚本里写 `${KEY}`（如 `${BASE_URL}`）。

### 提示词

- 内置默认提示词：让 DSH 模型按本插件规范编写/修复 agent-browser E2E 脚本（步骤 JSON、三类断言、条件等待、定位器规范、失败自愈流程等）。
- 可在「提示词」标签页编辑保存、恢复默认、复制；自定义保存在 `~/.dsh/dsh-auto-e2e/prompt.json`（本机，不进项目）。

### 安全

- 密码/密钥只存本机变量库；用例 JSON 只引用 `${KEY}`，不落明文。
- 日志、证据、接口状态里敏感值脱敏；面板默认打码，点击眼睛才 reveal。
- 测试回归含 `verify-secret-keep` 防止明文回写项目。

### 当前未实现（写在明处）

- 失败后自动 `agent.followup` 唤起会话 agent 自动修复脚本/代码的闭环**尚未接线**（字段 `autoFixDisabled` / `bugRefs` / `history` 已预留，提示词与运行记录已就绪）；当前由人或 AI 读取失败记录后修改用例并重跑。
- 批量 expect 重编译、TS 用例、bug↔用例自动关联属于二期设计（见 `DESIGN.md`）；单条 `expect` 保存→模型优化 steps/checks 已实现（`POST /api/auto-e2e/recompile`）。

## 性能

- 编译后的用例是 **agent-browser token 数组**，整批经 stdin JSON 一次传给 `agent-browser batch --json`：一次进程启动跑完整条用例（项目内置三段用例：4 条命令/923ms、16 条/1165ms、66 条/3119ms）。
- **执行路径没有大模型**；失败信息只作为测试结果记录（`run.json` + `failure.png`）。
- 尚未用真实业务链做基准，`100x` 不承诺数字，只承诺「不把 LLM 放进执行路径」。

## 一键安装

前置：DeepSeek Harness 桌面版（或带插件管理的 Web 版）；`agent-browser` CLI 已在 PATH（本机实测 0.45.0，`agent-browser --version` 可查；Windows 建议用 `agent-browser.cmd`）。

**第 1 步（PowerShell，一行）：**

```powershell
git clone https://github.com/lawrence422/dsh-auto-e2e.git "$env:USERPROFILE\dsh-auto-e2e"
```

**第 2 步（二选一）：**

- **界面方式**：DSH 左侧「插件」→ 添加/安装本地插件（Add plugin）→ 选择目录 `C:\Users\<你>\dsh-auto-e2e` → 启用。安装后左侧边栏出现 **Auto E2E**。
- **对话方式**：在任意会话里对 agent 说：

  > 请用 plugin_manager 的 install_bundle 安装本地插件目录 `C:\Users\<你>\dsh-auto-e2e`

安装后若界面未出现或面板不是最新样式，重启 DSH（host 插件在启动时加载；前端 `client.js` 刷新/重启后生效）。

**更新：**

```powershell
cd "$env:USERPROFILE\dsh-auto-e2e"; git pull
```

然后在 DSH 里触发一次插件重载或重启 DSH。

## 使用方式

1. 在项目里准备用例文件：`<项目>/.dsh-auto-e2e/cases/*.json`（基线图在同目录 `baselines/`）。没思路时先打开「提示词」标签复制提示词，让 AI 按规范生成用例。最小示例：

```json
{
  "schemaVersion": 1,
  "id": "BUG-1001",
  "name": "首页加载并展示商品列表",
  "expect": "打开首页后能看到「商品列表」标题，列表至少 1 个商品，接口 /api/items 返回非空数组。",
  "format": "batch",
  "steps": [
    ["open", "${BASE_URL}/page.html"],
    ["wait", "--text", "商品列表", "--timeout", "8000"],
    ["eval", "document.querySelectorAll('#items li').length"]
  ],
  "checks": [
    { "id": "c1", "kind": "dom_text", "step": 1, "spec": { "text": "商品列表", "timeoutMs": 8000 } },
    { "id": "c2", "kind": "network", "step": 2, "spec": { "url": "${BASE_URL}/api/items", "assert": "data.status === 200 && Array.isArray(data.body) && data.body.length >= 1" } },
    { "id": "c3", "kind": "screenshot", "spec": { "baseline": "baselines/BUG-1001/c3.png", "maxMismatchPct": 0.5 } }
  ],
  "tags": ["smoke"],
  "files": ["src/pages/home/**"],
  "bugRefs": ["BUG-1001"],
  "status": "未运行",
  "autoFixDisabled": false,
  "pendingRecompile": false,
  "createdAt": "2026-12-16T00:00:00.000Z",
  "updatedAt": "2026-12-16T00:00:00.000Z",
  "history": []
}
```

2. 在「用例」标签页点单条 **Run** 或右上角 **Run All**；列表实时显示状态/耗时/失败原因，展开可看检查明细与失败截图。
3. 打开「环境变量」标签页：新建环境、添加变量（如 `BASE_URL`、`E2E_USER`、`E2E_PASSWORD`），用眼睛按钮控制掩码，**保存**后生效；可「导出 .env」到本机（明文，注意保管）。
4. 用例失败时：把展开的失败步骤/检查结果/截图给 agent（或自己看），修复代码或用例脚本后重新 Run；修过的 bug 建议沉淀成一条新用例，防止回归。
5. 想改写验收标准时，展开用例点 `expect` 直接编辑，点同一行最右侧的**保存**：插件会用你在「提示词」页保存的规范调用当前默认模型，自动优化下方的 `steps` 与 `checks` 并写回用例。
6. 「提示词」标签页可改默认规范（保存）、恢复默认、复制给 AI 使用；提示词全局保存在本机。

## 结构

- `index.js` — host：用例存储、执行编排、检查求值、变量/提示词接口、REST 路由（`/api/auto-e2e/*`）
- `client.js` — web 面板：用例列表 / 详情 / Run 控制 / 环境变量（眼睛切换）/ 提示词
- `cordis.patch.yml` — 插件补丁（client 入口 + 图标）
- `package.json`、`icon.svg`
- `test/` — 自测脚本（client-smoke、routes-smoke、run-selftest、recompile-smoke、t7/t9/t12/t17 复审、verify-secret-keep、ui-real、fixture 等）
- `DESIGN.md` / `FACTS.md` / `VERIFY.md` — 设计决策、实测事实、验收证据

## 开发与自测

```powershell
cd "$env:USERPROFILE\dsh-auto-e2e"
node --check index.js
node --check client.js
node test/client-smoke.mjs
node test/routes-smoke.mjs
node test/run-selftest.mjs
node test/recompile-smoke.mjs
node test/verify-secret-keep.mjs
node test/t9-review.mjs
node test/t7-review.mjs
node test/t12-ui.mjs
```

> 测试脚本会临时改动本机 DSH 变量/用例存储并恢复备份，请**串行**执行，不要与控制面板同时在跑用例时并发跑回归（会共享 `D:\work\.dsh-auto-e2e` 等用例目录）。

## 许可

MIT
