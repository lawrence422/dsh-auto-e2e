# DESIGN.md — dsh-auto-e2e 插件（v0.1 设计定稿）

> 日期：2026-12-13 ｜ 依据：22 条已定稿决策 + `FACTS.md`（已实测事实）。
> 本文不写实现代码；只定契约、数据形状、判定规则与边界。
> 竖切范围（本期实现）：用例存储 + 左栏倒序列表 + 变量页 + 单条 Run（agent-browser 零模型执行）+ 真实测速。
> 二期契约（本文写死形状，本期不实现）：expect→checks 编译、失败自动修复闭环、Run All、bug↔用例关联。

---

## 0. 一句话

**AI 改完代码 → 插件用 `agent-browser` 真浏览器跑一遍用例 → 绿就静默写记录，红就带证据回到会话让 agent 修。**
零模型跑通路径，只有失败才花 token。用例是仓库里的可读脚本文件，`git diff` 就能 review。

---

## 1. 22 条决策（Q1–Q22，逐条一句）

| # | 决策 | 一句话 |
|---|---|---|
| Q1 | **自验闭环**（A） | 开发者改完代码后，AI 能在 30 秒内知道「我是不是把主流程弄坏了」，不需要人切浏览器手点。 |
| Q2 | **用例 = 可读脚本文件**（A） | 用例是 `cases/*.json`（batch 命令序列）或 `.ts`，进 git、可 diff、可 review、agent 能直接改。 |
| Q3 | **凭据走变量表** | 脚本里只允许 `${E2E_USER}` 这种环境变量占位符，账号密码绝不进脚本；不带测试数据，只测流程点击。 |
| Q4 | **改脚本也改代码，但改代码先看 diff** | agent 拿到证据自己判定；动产品代码前必须在面板/会话里展示 diff 给用户看。 |
| Q5 | **不承诺 100×，按 100× 设计** | 性能目标先立为「行业基线 5–11s 级 → 目标亚秒级」，对外只报实测数字，不吹倍率。 |
| Q6 | **增量自动 + 全量手动**（A+B） | 代码改动后自动只跑受影响用例；全量跑只在手动点「Run All」或提交前跑。 |
| Q7 | **expect（自然语言）+ checks（机器断言）** | 人写「登录后能看到商品列表」，编译成「wait 文本 / 接口非空 / 截图 diff」三条具体 check；判定不靠模型。 |
| Q8 | **只读主流程 + API 造数**（A） | 主流程只用固定账号 + 环境已有数据；需要写操作的流程用非 UI setup（接口造数）+ teardown 清理。 |
| Q9 | **工作区级变量表**（A） | 一个工作区一份变量（`BASE_URL`/账号/token），存插件本地、GUI 可编辑、密码打码、可一键导出 `.env`；日志与证据脱敏。 |
| Q10 | **用例进仓库** | 用例存 `<repo>/.dsh-auto-e2e/cases/`；变量、运行记录、证据**不进仓库**。 |
| Q11 | **bug↔用例软强制**（A） | agent 修完 bug 应登记「这个 bug 由哪条用例守住」；没登记的用例打黄标提示，不阻断。 |
| Q12 | **Run All 失败率 ≥30% 暂停**（A） | 分母 = 本轮已执行；单条先重试 1 次，仍失败才计入；≥30% 立刻停并问用户继续/停止；skipped 不计。 |
| Q13 | **增量映射：标签优先，agent 兜底**（A+C） | 用例元数据记路由/源文件/模块标签，改动文件 → 标签匹配；匹配不到由 agent 判断影响面。 |
| Q14 | **存 expect + checks，改 expect 后批量重编译** | 用户批量改 expect 后点保存 → 一次模型调用把被改的 expect 重新编译成 checks；未重编译的标「待重编译」，**不得当作绿**。 |
| Q15 | **三类检查**（A） | ①网络断言（接口返回空/4xx）②DOM/文本断言（接口静默报错）③基线截图 diff（空白页/布局塌）；按用例场景选，截图 diff 只给关键页开。 |
| Q16 | **默认 batch，复杂流程升级 TS**（C） | batch 覆盖 90% 线性流程；要分支/循环/取变量时显式升级 `.ts`；TS 用例**首次运行需用户批准**。 |
| Q17 | **不自动归因，agent 看证据判**（B） | 插件只收集证据（失败步/error/截图/接口），由 agent 决定改脚本还是改代码；自动修完必须写简短原因 + 修复结果并通知。 |
| Q18 | **面板 = 列表 + 详情 + 变量页**（C） | 本期不做跨用例运行汇总。 |
| Q19 | **失败注入当前会话**（A） | 失败后向当前会话注入结构化文本消息（用例/失败步/证据路径/归因建议），同会话修；最多 2 轮；只有增量自动跑才自动修，全量手动只出报告。 |
| Q20 | **静默自动修复 + 五条护栏**（B） | 完全静默修，但必须：给简短修改原因、证明该用例确实需要修、状态转「待验证」、保留修复历史、通知用户；单用例可关闭自动修复。 |
| Q21 | **Loop 停止条件**（A） | 同会话 2 轮 **或** 单轮 10 分钟 **或** 连续两轮改同一文件同一处 → 停手出报告。 |
| Q22 | **先设计后竖切**（A+B） | 本文先行；竖切只交付「存用例 + 列用例 + 单条跑 + 测速」。 |

---

## 2. 数据模型

### 2.1 仓库内（进 git）

```
<repo>/.dsh-auto-e2e/
  config.json                    # 项目级配置：默认超时、截图 diff 开关、基线容忍度
  cases/<caseId>.json            # 用例（batch 形态）
  cases/<caseId>.ts              # 用例（TS 形态，可执行脚本）
  baselines/<caseId>/<checkId>.png  # 基线截图（与用例一起 review）
```

`config.json`：
```json
{
  "schemaVersion": 1,
  "defaultTimeoutMs": 60000,
  "retries": 1,
  "screenshotDiff": { "enabled": false, "maxMismatchPct": 0.5 },
  "maxRunFailRatio": 0.3
}
```

### 2.2 用例 case JSON（核心结构）

```json
{
  "schemaVersion": 1,
  "id": "login-home-list",
  "name": "登录后进入首页并看到商品列表",
  "expect": "用测试账号登录成功后进入首页，商品列表至少展示 1 个商品，接口 /api/items 返回非空。",
  "format": "batch",
  "steps": [
    ["open", "${BASE_URL}/login"],
    ["find", "label", "邮箱", "fill", "${E2E_USER}"],
    ["find", "label", "密码", "fill", "${E2E_PASSWORD}"],
    ["click", "button[type=submit]"],
    ["wait", "--url", "**/home", "--timeout", "15000"]
  ],
  "checks": [
    { "id": "c1", "kind": "dom_text", "step": 4,
      "spec": { "text": "商品列表", "timeoutMs": 10000 } },
    { "id": "c2", "kind": "network", "step": 4,
      "spec": { "url": "/api/items", "assert": "json.items.length > 0" } }
  ],
  "tags": ["login", "home", "smoke"],
  "files": ["src/pages/login/**", "src/pages/home/**"],
  "bugRefs": ["BUG-1234"],
  "status": "未运行",
  "autoFixDisabled": false,
  "pendingRecompile": false,
  "createdAt": "2026-12-13T21:00:00+08:00",
  "updatedAt": "2026-12-13T21:00:00+08:00",
  "history": [
    { "runId": "r-20261213-2110-a1b2", "at": "2026-12-13T21:10:00+08:00",
      "status": "不通过", "durationMs": 1834, "retries": 1,
      "failedStep": 3, "error": "Element not found: button[type=submit]" }
  ]
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schemaVersion` | int | ✓ | 1 |
| `id` | string | ✓ | 文件名同源，`[a-z0-9-]`，全局唯一 |
| `name` | string | ✓ | 人读标题，列表主文案 |
| `expect` | string | ✓ | 自然语言，唯一「人写的需求」；编译源 |
| `format` | `"batch" \| "ts"` | ✓ | 决定执行器 |
| `steps` | array | ✓(batch) | agent-browser batch 的 argv 数组序列；`${VAR}` 运行时替换 |
| `checks` | array | — | 机器断言，`kind` 三选一（见 §5.3） |
| `tags` | string[] | — | 增量匹配第 1 优先级 |
| `files` | string[] (glob) | — | 增量匹配第 2 优先级；与 `tags` 取并集 |
| `bugRefs` | string[] | — | 关联 bug；空 → 列表黄标 |
| `status` | enum | ✓ | 四态，见 §3 |
| `autoFixDisabled` | bool | ✓ | 单用例关闭自动修复（Q20） |
| `pendingRecompile` | bool | ✓ | 改过 expect 未重编译（Q14） |
| `history` | array | ✓ | 只存**摘要**，最多 20 条；完整记录在 runs/ |
| `tsFirstRunApproved` | bool | — | TS 用例首次运行批准位（Q16） |

`history[]` 只含：`runId / at / status / durationMs / retries / failedStep / error`——列表页/详情页用，避免读磁盘上的大文件。

### 2.3 插件本地（不进 git，`~/.dsh/dsh-auto-e2e/`）

```
~/.dsh/dsh-auto-e2e/
  settings.json                          # 全局开关：静默修复、通知方式
  workspaces/<workspaceId>/
    workspace.json                       # 工作区路径、显示名、最近一次增量水位
    variables.json                       # 变量表（见 2.4）
    runs/<runId>.json                    # 单次运行完整记录
    evidence/<caseId>/<runId>/
      batch.json                         # agent-browser --json 原始输出（脱敏后）
      failure.png                        # 失败瞬间截图
      console.txt                        # 页面 console（若可用，见 §7）
      run.json                           # 计时、重试、判定明细
```

`runId = r-<yyyymmdd>-<hhmm>-<4位随机>`；排序以 `startedAt` 为准，不靠文件名。

`runs/<runId>.json`：
```json
{
  "runId": "r-20261213-2110-a1b2",
  "caseId": "login-home-list",
  "trigger": "manual",
  "startedAt": "2026-12-13T21:10:00.123+08:00",
  "durationMs": 1834,
  "totalMs": 2150,
  "batchMs": 1834,
  "checksMs": 12,
  "evidenceMs": 304,
  "coldStart": false,
  "outcome": "不通过",
  "retries": 1,
  "failedStep": { "index": 3, "command": ["click", "button[type=submit]"],
                  "error": "Element not found: …" },
  "checkResults": [ { "id": "c1", "ok": true, "detail": "text found" } ],
  "evidenceDir": "…/evidence/login-home-list/r-20261213-2110-a1b2/"
}
```

### 2.4 变量表 variables.json

> **t16 修订（现行）**：变量按**环境**分组，store v2：
>
> ```json
> {
>   "schemaVersion": 2,
>   "activeEnv": "default",
>   "envs": {
>     "default": { "BASE_URL": "http://127.0.0.1:3000" },
>     "dev": { "BASE_URL": "http://127.0.0.1:4000" }
>   }
> }
> ```
>
> - 只有一份文件：`~/.dsh/dsh-auto-e2e/variables.json`；不进项目、不进 git。
> - **store 存在即唯一权威**：workspace 旧 `variables.json`/`secrets.json` 只在 store 不存在时一次性导入 `default`；旧 `schemaVersion:1` 的平铺 `{vars}` 与 v2 读到即迁移为 v3（t26）。
> - **v3 形状**：`{ schemaVersion:3, activeEnv, envs: { "<env>": { "<KEY>": { "value": "...", "secret": true|false } } } }`。`secret` 是显式布尔，由每行唯一的眼睛按钮切换（t28：无勾选框，不再按 `KEY` 名正则推断）；新增行默认 `secret:false`，点眼睛即隐藏。`secret:true` 时值仍只存 `variables.json`（本机明文，打码仅防误泄）；从隐藏切到显示且该行已保存、KEY 非空、VALUE 为空时自动调 `reveal` 回填真实值，切换回隐藏不清空已载入值。
> - 面板：环境下拉 + 新建/删除（`default` 不可删）；切换即 `setActive`；Run 默认取 `activeEnv`，用例可写 `"env": "dev"` 覆盖。
> - 保存整表提交 `{env, entries}`；**非法 KEY 让整单失败返回 400 并指出行号，不再静默丢弃**（t16 根因 a）。
> - `reveal` / `export-env` 都接受 `env`；导出只回文本（`.env` 或 `.env.<env>`），**不写项目目录**。
> - 注册的路由仍是 5 条（6 个 handler 项）：环境操作走 `POST /variables` 的 `action: setActive | createEnv | deleteEnv`。
>
> 下面的 v1 形状只作为迁移来源保留：

```json
{
  "schemaVersion": 1,
  "workspaceId": "D:\\work\\my-app",
  "updatedAt": "2026-12-13T21:00:00+08:00",
  "vars": {
    "BASE_URL": "http://localhost:3000",
    "E2E_USER": "tester@example.com"
  },
  "secrets": {
    "E2E_PASSWORD": { "storage": "dsh-credential", "ref": "dsh-auto-e2e/E2E_PASSWORD" }
  }
}
```

- `vars`：明文（非敏感）。
- `secrets`：**值不落 variables.json**，走 `ctx.credentials` 的 record（`credentialKey('dsh-auto-e2e', 'E2E_PASSWORD')`，`FACTS.md §4c`）。
- **诚实边界**：Windows 无 OS keychain、无 mode 检查，agent 进程与插件同 OS 用户——凭据文件 agent 可读。打码只防「误泄进日志/GUI/git」，不是隔离边界。
- 导出 `.env`：`<KEY>=<value>` 明文落用户选定路径，导出前弹确认并提示明文风险。
- 注入：runner 把 `vars` + 解密后的 `secrets` 合成**子进程环境变量**；脚本里只写 `${KEY}`，运行时替换，**替换结果永不写回 case 文件，也不进证据**。

---

## 3. 状态机（四态）

```
        ┌──────────┐   run 失败    ┌──────────┐
        │  未运行   │──────────────▶│  不通过   │
        └────┬─────┘               └────┬─────┘
             │ run 通过                 │ agent 修脚本/断言/步骤
             ▼                          ▼
        ┌──────────┐   ◀──────────  ┌──────────┐
        │ 通过验证  │   run 通过     │  待验证   │
        └────┬─────┘                └──────────┘
             │ 编辑 steps/checks/基线        ▲
             └──────────────────────────────┘
```

| 状态 | 含义 | 进入条件 |
|---|---|---|
| **未运行**（假设，待确认） | 新建/导入后，没有任何运行记录 | 创建用例 |
| **待验证** | 用例被改过（脚本/断言/expect/基线）或刚被 agent 修过，当前通过与否未知 | 任一次编辑；修复完成（Q20） |
| **通过验证** | 最近一次运行（含重试）通过 | run 通过 |
| **不通过** | 最近一次运行失败 | run 失败 |

规则：
1. 编辑 `steps` / `checks` / 基线图 → 立即转「待验证」，**不论上次是什么状态**。
2. 编辑 `expect` → 同时置 `pendingRecompile = true` 并转「待验证」；重编译成功后清 `pendingRecompile`（Q14）。
3. `pendingRecompile = true` 的用例**不得计入「绿」**（Run All 的分母也不含它，或算灰），UI 显示「待重编译」。
4. 状态只能由运行结果或编辑触发，**agent 不能手写状态**——防止「自称修好了」。

---

## 4. 面板（本期最小竖切）

左侧栏 `sidebar.panellist` 图标 + `main` 面板（同一 `PANEL_ID`，见 `FACTS.md §2d`）。三个 tab：

**① 用例列表（默认，按创建时间倒序）**
```
┌──────────────────────────────────────────────┐
│  E2E 用例 (12)                 [ Run All ▷ ] │
├──────────────────────────────────────────────┤
│ ● 登录后进入首页并看到商品列表      1.8s  ▷  │
│   通过验证 · 2 分钟前 · BUG-1234            │
│ ● 下单流程（含优惠券）              —    ▷  │
│   未运行 · 昨天 · ⚠ 未关联 bug              │
└──────────────────────────────────────────────┘
```
- 排序：`createdAt` **倒序**（固定，不做排序切换）。
- 每行：名称 / 状态点 / 最近耗时 / 最近运行时间 / 黄标（`bugRefs` 为空）/ 单条 `▶ Run`。
- `▶ Run`：**只跑这一条**，跑完就地更新状态与耗时，不刷新整页。
- `Run All` 在面板右上角（全局，用例/环境变量/提示词三个 tab 都可点）；串行重跑全部，跑完一条算一次失败率，失败率超过 30% 立即停止并提示「请先确认失败的用例，再决定是否继续重跑」。
- 禁用态：`autoFixDisabled = true` 时行尾显示「自动修复已关闭」小标记。

**② 用例详情**
- 头部：`expect` 原文（**点击或回车进入编辑**）/ 状态 / 最近耗时 / 重试次数。编辑态同一行最右侧有**保存**按钮；未点保存失焦或按 Esc 恢复原 `expect`；空 `expect` 拒绝保存；保存调用 `POST /api/auto-e2e/recompile`。保存后显示提示：成功「已保存 expect，并已调用模型按提示词优化 steps 与 checks」；模型失败显示「expect 已保存，但模型优化未完成：…」。
- 中段：`steps` 只读展示（带序号）+ `checks` 列表（每条对/错）。
- 证据区：最近一次运行的失败步 + `error` 原文 + 截图 + 原始 `batch.json` 折叠。
- 历史：`history[]` 时间线（含「agent 修复」条目及其原因）。
- 操作：`Run` / 点击 `expect` 编辑并保存（触发模型优化 steps+checks）/ `关闭自动修复` / `查看 diff`（Q4）。

**③ 环境变量页（tab 文案：环境变量）**
- 环境维度（t16）：环境下拉（`default/dev/test` + 自建）+「新建环境 / 删除环境」；**内联输入框 + 二次确认**，不用 `window.prompt`（Electron 里它返回空串，会导致“点了没反应”）。`default` 禁删；每个环境一套变量；切换即 `setActive`；Run 注入当前环境，用例可写 `"env": "dev"` 覆盖。
- 表格：`KEY` / `VALUE` / 操作（t28：表头第三列「隐藏」；每行——包括 `+ 新增变量` 的空行——只有一个眼睛按钮 `data-e2e-var-eye`（内联 SVG）+「删除」，**没有隐藏勾选框**。`secret=true` 为隐藏态：VALUE 显示 `••••••`，眼睛为睁开眼+「显示」；`secret=false` 为显示态：VALUE 是可编辑明文 input，眼睛为带斜杠眼+「隐藏」。点眼睛即翻转该行 `secret`；隐藏→显示且该行已保存、KEY 非空、VALUE 为空时调 `/api/auto-e2e/reveal`（仅本机回环）取回真实值；显示→隐藏不清空已载入值。无 emoji，`aria-label`/`title` 带中文）。空表显示空态行“还没有变量”。`+ 新增变量`、`保存`（提交 `{key,value,secret}`）、`导出 .env`（只返回文本，不写文件）。
- 行 key 用稳定 `entry.id`，不用索引（否则输入逐字符重建丢焦点）；DOM 钩子 `data-e2e-var-row/key/value/eye/remove`、`data-e2e-var-ops-head`、`data-e2e-vars-empty`、`data-e2e-var-message`、`data-e2e-env-name/confirm/cancel/delete-confirm/delete-cancel` 供真实浏览器测试。
- 只作用于**当前工作区、本机插件存储**：`~/.dsh/dsh-auto-e2e/variables.json`（v3：`schemaVersion:3, activeEnv, envs`；本机实测路径 `C:\Users\lo2\.dsh\dsh-auto-e2e\variables.json`）；旧 v1/v2 读到即迁移；legacy workspace 变量仅在 store 不存在时一次性导入 `default`。**不写项目 `.env`、不改 `.gitignore`**。
- 非法 KEY（如 `api.url`、含空格/中文）整单拒绝：400 + 行号 + “nothing was saved”，行留在屏幕上。

**④ 提示词页（tab 文案：提示词）**
- `GET/POST /api/auto-e2e/prompt`：保存用户自定义提示词到 `~/.dsh/dsh-auto-e2e/prompt.json`（`prompt` 字符串，≤30000 字）；`POST {reset:true}` 或空串恢复默认——实现是把 `{"prompt":""}` 写入 `prompt.json`（文件保留不删），`isCustom=false`；有效提示词=`prompt.json` 存在且 `prompt` 去空白非空 ? 自定义 : `DEFAULT_PROMPT`。
- `DEFAULT_PROMPT`：随插件默认提示词，供 DSH 模型完成「根据需求/代码改动自动编写与修复基于 agent-browser 的 E2E 测试脚本」；内容覆盖三条首要原则（脚本即缓存 / 真实优先 / 确定性）、路径与环境变量占位、工作流程（侦察→编写→验证到「通过验证」→沉淀）、用例 JSON schema 与 batch step 示例、默认可判定验收标准、定位器规范（语义优先、禁脆弱定位）、等待规范（条件 wait、禁 sleep）、测试数据隔离、失败自愈（脚本过期/产品 bug/环境问题分类、2 轮或 10 分钟停止）、安全边界。用户修改提示词即可调整模型自动测试流程。
- DOM 钩子：`data-e2e-prompt-input/save/reset/copy/state/message`、`data-e2e-prompt`、`data-e2e-prompt-error`。

---

## 5. 运行契约

### 5.1 执行器
- **batch**（默认）：把 `steps` 序列化成 JSON 数组，一次性喂给 `agent-browser.cmd batch --json --bail`（stdin），**一个用例一个进程**。
- **ts**（升级）：`node/tsx <repo>/.dsh-auto-e2e/cases/<id>.ts`，脚本内部自己调 `agent-browser`；首次运行需用户批准（`tsFirstRunApproved`）。
- 本期只实现 `batch`。
- 串行：同一时刻只跑一条（避免抢占同一浏览器 daemon）；Run All 二期再做，仍保持串行以保计时可信。

### 5.2 batch 输入/输出
输入（stdin）：
```json
[["open","http://localhost:3000/login"],
 ["find","label","邮箱","fill","tester@example.com"],
 ["click","button[type=submit]"],
 ["wait","--url","**/home","--timeout","15000"]]
```
输出（stdout，`--json`）：`[{command, error, result, success}, …]`
- 全成功 → exit 0；任一失败 → **exit 1**（`--bail` 时数组在首个失败项处截断）。
- **解析必须容忍缺尾**：`--bail` 截断后数组长度可能小于 `steps.length`，缺失项按「未执行」处理，不得当成成功或抛解析错误。
- `error` 文本可直接展示（英文），插件不翻译、不改写，原样进证据。

### 5.3 判定规则（关键：exit code 不是全部）

| check.kind | 怎么判 | 依据 |
|---|---|---|
| `dom_text` | 编到 batch 里的 `wait --text <t> --timeout <ms>`：超时 → 进程 exit 1 → 该 check 失败 | `FACTS.md §3b` |
| `network` | batch 后单独发 `eval` 执行 `fetch(url)` 判定表达式，**读 `result`**，不信 exit code | 同 §3b「可见性类必须读值」 |
| `screenshot` | 单独跑 `diff screenshot --baseline <png> --json`，读 `data.match` / `data.mismatchPercentage`；**exit 0 不代表通过** | `FACTS.md §3c` 实测不匹配仍 exit 0 |
| 任意 | `is visible` **不作为断言**：存在但不可见时 `visible:false` 且 exit 0 | `FACTS.md §3b` |

统一表述：**进程退出码只判「跑没跑完」；通过与否由 check 结果决定。**

### 5.4 超时
- batch **没有整体超时参数**（`FACTS.md §3d`）→ 外层 `spawn` 设硬超时：`case.timeoutMs ?? config.defaultTimeoutMs（60s）`。
- 超时 = 杀子进程 + **按失败处理**（`outcome:"错误"`，用例转「不通过」）+ 保留已产出的证据并尽量补一张截图（见 5.5）。
- **杀的是 CLI 进程本身（pid，不带 `/T`）**：Chromium 是 detach 的，`/T` 会连浏览器一起杀掉，收尾截图就要多付 ~5s 冷启动；只杀 CLI 时浏览器保留，收尾截图实测 ~180ms（2026-12-13）。
- 单条命令级超时只能写在 `wait --timeout` 里，由用例作者给。

### 5.5 证据采集（失败时）
batch 返回非 0 或超时后，**另起一次调用**（同一浏览器会话）补证据：
1. `screenshot <evidenceDir>/failure.png`
2. 折叠展示原始 `batch.json`（脱敏后）——**脱敏必须递归进 `items[].command`**（变量替换后的 argv 就在那里；只脱敏外层字符串会泄漏，t5 F1）
3. 若 `console`/`errors` 命令可用则抓 `console.txt`（**未在 FACTS 核实，见 §7**）
4. `run.json`：计时、重试、判定明细

注：`--bail` 只截断 batch 数组，浏览器会话仍活着，补证据可行。

收尾预算（超时也必须在秒级返回）：普通失败给 `SCREENSHOT_TIMEOUT_MS`（20s）；**超时失败只给 `EVIDENCE_BUDGET_MS`（3s）**。若截图没赶上预算就留空并在 `run.json.screenshot` 记 `null`，原因写进 `failedStep.error`，不为了截图把超时拖成几十秒。

### 5.6 重试
- 失败后**自动重试 1 次**（Q12），两次都失败才算 `不通过`；`retries` 字段记录次数。
- 重试仍失败 → 证据取**第二次**的（更可能代表真实状态）。

### 5.7 计时点（测速口径，唯一口径）
```
t0 = spawn 前一刻（performance.now / Date.now）
t1 = 子进程 exit
durationMs = t1 - t0
totalMs    = 用户实际等待的墙钟（t0 → checks + 收尾证据都结束）
```
- 标记 `coldStart`：判定规则 = **本进程还没连过浏览器**，或**本次首个 batch 明显付了拉起 Chromium 的代价**（`batchMs ≥ 2500ms`；热态实测 150–300ms）。**性能宣称只用 `coldStart:false` 的样本**。
- batch JSON **不含逐命令耗时** → 本期不出「每步耗时」，只出「整条耗时」（待确认是否可加）。
- 面板显示的就是 `durationMs`（纯执行），与证据 `run.json` 同源，不允许前端自己计时；`totalMs` 只用于性能对照与 F2 验收（超时用例端到端 ≤5s）。

---

## 6. 二期契约（本期不实现，先把形状写死）

### 6.1 expect → checks 编译（2026-12-16：单条保存即编译已落地，见 §4 ②/§9）
- 输入：`expect` 文本 + 用例旧 `steps` / 旧 `checks` + 环境变量名（不传明文值）+ 当前环境名；system = 插件当前提示词（自定义或默认）+ 本轮附加 JSON 输出规则。
- 输出：`{steps, checks}`（三类 checks：dom_text/network/screenshot）+ 必要时 steps 补充；经 `parseCompiledOutput`/`validateCompiled` 校验（非法整单拒绝，旧 steps/checks 不动）。
- 单条执行：用户编辑 `expect` 点保存 → 一次模型调用（`ctx.llm.stream`，当前默认模型/effort，单轮无工具，120s 超时）；成功后以 `pendingRecompile=false`、`status=未运行` 写回并刷新列表/详情；失败时保留旧 steps/checks、`expect` 已保存、`pendingRecompile=true`、返回 warning 不抛错。
- **批量重编译**：仍属未实现（用户改 N 条 expect 批量一次调用 + 失败项回滚）。

### 6.2 失败修复闭环（Q17/Q19/Q20/Q21）
- 触发：增量自动跑失败 且 `autoFixDisabled=false` 且 TS 已批准（若 ts）。
- 注入：`createUserMessage` + `agent.followup(...)`（`FACTS.md §1b/§1c`；`inject` 不唤醒，不能用）。
- 消息体：用例名 / 失败步 / `error` / 证据目录绝对路径 / 本次 diff 摘要 / 要求「先判断是用例错还是代码错」。
- agent 修完必须回报：**简短修改原因** + **为何这条用例确实需要修**（证明不是把断言改松蒙混）。
- 判定：修的是用例 → 状态转「待验证」+ 追加 `history` 修复记录 + 通知；修的是产品代码 → 同样记录。
- 停止：同一用例同会话 2 轮 / 单轮 10 分钟 / 连续两轮改同一文件同一处 → 停手，出报告等用户。
- 全量手动 Run All 失败**不自动修**，只出报告。

### 6.3 Run All
- 顺序串行跑全部 `status != 待重编译` 的用例。
- 分母 = 已执行；单条重试 1 次仍失败才计入失败。
- `失败数 / 已执行 ≥ 30%`（`config.maxRunFailRatio`）→ 立即暂停弹窗：`继续 / 停止 / 看失败清单`；用户不答则停在暂停态。

### 6.4 bug ↔ 用例
- agent 修完 bug 登记 `bugRefs`；未关联的用例列表黄标（Q11），不阻断运行。

---

## 7. 待确认项（实现前必须回答，或竖切中实测）

| # | 问题 | 当前假设 | 怎么解 |
|---|---|---|---|
| 1 | 第四态「不通过」（captain 补的那条）是否保留，四态命名是否成立 | 保留四态：未运行 / 待验证 / 通过验证 / 不通过 | 用户确认命名与语义 |
| 2 | 插件仓库是否就是 `D:\work\dsh-auto-e2e` | 是 | 用户确认 |
| 3 | 面板 props 里「当前会话 id / 当前工作区」字段名未核实（`FACTS.md §5.6`） | 设计层先按 `sessionId` 参数注入（回填走 `ctx.agents.get(sessionId)`），组件内不猜字段名 | t3 在骨架里打印 props 确认 |
| 4 | `runs/`、`evidence/` 放 `~/.dsh` 还是仓库内 | `~/.dsh`（不污染 git） | 用户确认 |
| 5 | batch 卡死时是否保留已完成步骤的证据 | 未知（`FACTS.md §3d`） | 横切时构造一个卡死用例实测 |
| 6 | `console` / `errors` 证据命令是否存在、参数如何 | 假设存在 | 跑 `agent-browser --help` 核 |
| 7 | 多会话隔离参数（`--session`）与超时后清理命令 | 单会话串行，不做隔离 | 核 CLI 帮助 |
| 8 | TS 用例执行宿主（node + tsx？还是别的） | 未定 | 二期再定，本期只 batch |
| 9 | 基线截图更新流程（通过后自动换基线 vs 用户手动批准） | 用户手动批准 | 用户确认 |

---

## 8. 竖切验收（本期 Definition of Done）

1. 插件装进 desktop profile，左栏出现图标，点开是面板。
2. 仓库放一条 `cases/*.json`，面板倒序列表能读到它。
3. 点该用例 `▶ Run` → 真浏览器跑完 → 面板显示状态 + `durationMs`（不是估的）。
4. 变量页能编辑 `BASE_URL` / `E2E_USER`，改动后立刻影响下次 Run；密码显示为 `••••`。
5. 失败时证据落盘（`batch.json` + `failure.png` + `run.json`），详情页能点开。
6. 同一用例连续跑 5 次，`durationMs` 有 5 个真实样本，可写出「比 Playwright 快/慢多少」的实测结论（Q5 只报实测）。

不包含：agent 自动修复、Run All、expect→checks 编译、bug 关联、TS 用例。

---

## 9. 实现备注（t4 落地偏差，2026-12-13 实测）

- **路由 5 条**：`state` / `case` / `run` / `variables`（GET+POST 同路径按 method 分派）/ `export-env`。全部只放行 loopback（`127.x` / `::1` / `::ffff:127.x`，带 `x-forwarded-for` 等代理头一律拒）。
- **JSON 形状实测**：batch `--json` 是数组；**单命令 `--json` 是对象**（`{success,data}`）；`--bail` 时数组在失败命令处截断。`parseBatch` 先整段 parse，失败才做花括号扫描。
- **截图判定**：`diff screenshot --baseline` 返回 `match/mismatchPercentage`，**不匹配时 exit code 仍为 0**，因此 check 以 `match===true` 或 `mismatchPercentage<=maxMismatchPct` 判定（实测红底基线 mismatch 99.9% → 判「不通过」而 exit 0）。`diff screenshot` 不支持 `--url`。
- **超时下限夹到 1000ms**（`Math.max(1000, timeoutMs)`），用例写更小值无效；超时判失败、杀进程、照样落证据。
- **重试**：仅 batch 失败/超时重试 1 次（attempts 最多 2）；check 失败不重试。`durationMs` 的口径见下条 t6 修正（纯执行，不含 checks/证据）。
- **计时口径（t6 修正）**：`durationMs = t1 - t0`（末次 attempt 的子进程执行），另记 `totalMs`（含 checks 与收尾证据的墙钟）、`checksMs`、`evidenceMs`；列表显示 `durationMs`。`history[].durationMs` 同样是纯执行耗时。
- **超时收尾（t6 修正）**：耗时卡在原 `killTree(/T)`——`/T` 会连 detach 的 Chromium 一起杀，收尾 `screenshot` 变成 ~20s 冷启动并超时、`failure.png` 缺失。改成只杀 CLI pid 后，Chromium 保留、收尾截图实测 **181ms**；超时路径给 3s 预算，实测 timeoutMs=1200 的用例 `totalMs` ≈ **1.5–1.7s** 且 `failure.png` 存在。仍可能缺图的唯一情形：用例自己的 `wait --timeout` 比外层超时长得多（浏览器被那条 in-flight 命令占住），此时 `screenshot` 记 `null` 并在 `failedStep.error` 说明。
- **脱敏递归（t6 修正）**：`batch.json` 的 `items[]` 用 `redactDeep` 递归替换字符串；`failedStep.command` 同样处理。
- **coldStart（t6 修正）**：`!browserWarm || 首个 batch batchMs ≥ 2500ms`；`browserWarm` 是本进程内是否已连过浏览器的标志。
- **证据**：失败时 `evidence/<caseId>/<runId>/` 下 `batch.json`（原始 stdout/items/stderr）+ `failure.png`（现场截图）+ `run.json`。
- **密码永不回显**：明文只存 `~/.dsh/dsh-auto-e2e/workspace/secrets.json`（写入时 0600），面板/接口只回 key 与 `••••••`；实测全目录 grep 仅 secrets.json 命中。
- **批量 expect 重编译、agent 自动修复、bug 关联**仍属二期；Run All 与单条 `expect` 保存→模型编译/优化 steps+checks 已实现（2026-12-16，见 §4 ②/§6.1：`POST /api/auto-e2e/recompile`，`ctx.llm.stream` + `ctx.agentDefaultModel.currentSelection()`，单轮无工具、120s 超时、输出 JSON 校验后写回）。
- **路由 10 条**（2026-12-16）：在 9 条基础上新增 `POST /api/auto-e2e/recompile`（仅 loopback；`expect` ≤ 8000 字；模型失败返回 200 + `warning`，expect 已保存、旧 steps/checks 保留、`pendingRecompile=true`）。`recompile-smoke.mjs` 覆盖成功/抛错/非法 JSON/finish=error/400/404 六条路径。
- **装载时机**：bundle 在 DSH 启动时合并 patch，装完必须重启 DSH 才会出现左栏图标（运行中的进程内看不到新 bundle，`plugin_manager` 会报 `unknown-plugin`）。
