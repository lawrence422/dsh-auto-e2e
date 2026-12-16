# VERIFY.md — t5 独立验证报告

- 执行者：verifier（agent-4）；全部结论来自**自己造的临时用例 + 自己复跑**，不采信 builder 的自测输出。
- 环境：Windows 11 / Node 22.19 / agent-browser 0.45.0（`C:\Users\lo2\AppData\Local\pnpm\global\v11\…\agent-browser\bin\agent-browser.js`）/ DSH profile `desktop`。
- 时间：2026-12-13 21:30–21:42。

## 结论：needs_revision（有条件不通过）

竖切功能可用：5 条路由、三 tab 面板、判定/超时/排序/变量打码主链路都对。但发现 4 个缺陷，其中 1 个必须修：

| # | 严重度 | 缺陷 |
|---|---|---|
| F1 | **高** | 失败证据 `batch.json` 的 `items[].command` 保留变量替换后的**明文 secret**；`run.json`/`stdoutRaw` 已脱敏，唯此文件漏 |
| F2 | 中 | 超时后采集证据被阻塞：`timeoutMs=1200` 的用例端到端要 13.5–24.7s，`failure.png` 可能缺失（命中 20s 截图超时） |
| F3 | 低 | `coldStart` 恒为 `false`（`index.js:479`），测速无法区分冷/热 |
| F4 | 低 | `durationMs` 含证据采集+checks 尾巴，与 DESIGN §5.7「t1=exit」口径不同 |

## 复跑基线（全绿）

| 命令 | 结果 |
|---|---|
| `node test/client-smoke.mjs` | ✅ |
| `node test/routes-smoke.mjs` | ✅（首次失败是 fixture server 4517 未起，非代码问题；起 server 后 OK） |
| `node test/run-selftest.mjs` | ✅ homepage-smoke `通过验证`，1069–1084ms |
| 安装态 | `~/.dsh/profiles/desktop/package.json` 的 bundles 含 `@local/dsh-auto-e2e`（`link:D:/work/dsh-auto-e2e`）✅ |

## 优先级 1：判定不靠 exit code ✅

红底图 vs 浅色基线（临时用例 `zz-verify-red-vs-baseline`）：agent-browser **exit=0**，`mismatch 99.48271243945447%`，插件判 **不通过**，`exitCode:0` 如实记录。判定确实读 `data.match/mismatchPercentage`。

## 优先级 2：超时兜底 ✅ 判定 / ⚠️ 收尾慢

- `timeoutMs=1200`，`wait 60000`：`timedOut=true`、`attempts=2`（默认重试 1 次）、`failedStep.index=0`、证据落盘、判 `不通过`。判定正确。
- 但端到端 **13.5–24.7s**。探针定位：spawn→kill→close 仅 ~300ms（`taskkill` 正常），时间花在杀进程后的 `collectScreenshot`：一次 20.0s（命中 `SCREENSHOT_TIMEOUT_MS=20_000`，`failure.png` 缺失），一次 ~10.5s（截图成功）。普通失败（未杀进程）证据采集只要 ~0.3s。
- 影响：跑失败的用例要等很久才出结果，且最该看截图的超时场景反而没截图。

## 优先级 3：测速（同夹具，如实标场景）

| 场景 | 端到端 `durationMs` | agent 侧 `batchMs` |
|---|---|---|
| 热跑 ×5 | 523 / 547 / 589 / 590 / 731 → **P50 589ms** | 176 / 184 / 207 / 209 / 297 → P50 207ms |
| 冷跑（`agent-browser close` 后） | **4970ms**（batch 4614ms） | — |

对照（研究已记录）：Playwright 单测 0.95–1.7s、真实 CI 4.3s+4.8s；LLM 浏览器 agent 单任务 47–113s。

- 热态比 Playwright **单测**快 1.6–2.9×；但夹具/场景不同，**不能**当普适结论。
- 比 LLM agent 快约 **80–190×**，`100×` 量级成立。
- **冷启动（~5s）对 Playwright 无优势**；对用户/对外**不要**宣称「比市面上 E2E 快 100 倍」，只可宣称「比 LLM 驱动的浏览器 agent 快约 100 倍；比脚本型 E2E 快约 2 倍（热态）」。

## 优先级 4：脱敏

- ✅ `/api/auto-e2e/variables` 只回 `masked: "••••••"`；`run.json` 与 `stdoutRaw` 无明文。
- ❌ 证据 `batch.json` 的 `items[1].command = ["eval","document.title='VERIFY_MARKER_9f3a4c_DO_NOT_LEAK'"]`——变量替换后的明文进了证据文件。复现与固定证据见 `test/secret-leak-evidence.json`（marker 是假密钥）。
- 原因：`index.js:450-456` 落盘 `items: last.items` 未脱敏，`redact()` 只作用于 `stdout/stderr` 字符串。

## 其它核对

- 列表按 `createdAt` 倒序 ✅（`21:32` 在 `21:30` 前）。
- 面板列表只给状态，失败原因要点进「详情」看 `latestRun.failedStep.error`；能用，但「跑失败→一眼看到原因」偏弱。
- **未实现（对照 DESIGN 二期，不算竖切缺陷）**：Run All / 失败>30% 暂停询问、agent 回填修复循环、`待验证/修复中` 状态流转、TS/PW 脚本编译。`/run-all` 路由不存在，`index.js` 无 `agents.` 调用，Run All 按钮置灰。
- `get_goal` 无关；`homepage-smoke` 依赖 fixture server `127.0.0.1:4517`，server 不在时该用例会报 `ERR_CONNECTION_REFUSED` 判不通过（环境耦合，非缺陷）。

## 视觉确认：pending ⏳

左侧面板/图标需用户 `Ctrl+Shift+R` 后肉眼确认；本机 windows-mcp 缺失，无法截图，不冒充通过。

## 复现

```powershell
cd D:\work\dsh-auto-e2e
node test/fixture/server.mjs           # 另开一个进程常驻 4517
node test/verify-independent.mjs       # 红底图判定 / 超时 / 证据泄漏 / 热跑 5 次
node test/verify-secret-keep.mjs       # 固定泄漏证据 + 冷启动耗时
```

## 修复建议（按序）

1. **F1**：写 `batch.json` 前对 `items` 递归 `redact`（尤其 `command` 数组 join 成字符串再脱敏），或落盘改用 `--omit-command` + 单独存脱敏后的 steps。
2. **F2**：超时 kill 后先 `agent-browser close`（或重置会话）再截屏；或给 `collectScreenshot` 独立 3s 短超时并在 run 记录 `timeoutTailMs`，截图缺失时回退用 kill 前截屏。
3. **F3**：daemon 未运行 / `close` 后首跑时置 `coldStart=true`，为测速口径服务。
4. **F4**：`durationMs` 拆成 `batchMs / checksMs / evidenceMs` 三段，对外仍可报总耗时。

## 我新增的文件（未改任何实现）

- `test/verify-independent.mjs`（4 类独立验证，自删临时用例、恢复 secrets）
- `test/verify-secret-keep.mjs`（F1 固定证据 + 冷启动测量）
- `test/secret-leak-evidence.json`（F1 证据：marker、泄漏字段、`run.json` 未泄漏）

## 环境遗留

fixture server 仍由后台 job `pwsh-c6c30aa8cd284073` 常驻 4517，供后续复跑；不需要时关掉。

---

# t7 复审（round 2）：t6 对 F1–F4 的修复

- 执行者：verifier；2026-12-13 21:44–21:47；**全部自己复跑**，未改实现。
- 复跑脚本：`test/t7-review.mjs`（对抗性 secret / 超时收尾 / coldStart / 计时 / 红底图反证）。
- 结论：**needs_revision**。F2/F3/F4 成立，F1 **只修好一半**，出现 F5。

## 逐条结论

| 项 | 结论 | 证据 |
|---|---|---|
| F1 证据明文 secret | ❌ **部分失败**（argv 已修，error 与 stdoutRaw 仍泄漏） | 见 F5 |
| F2 超时收尾 | ✅ 成立 | wallMs **1759**、totalMs **1756**、durationMs 1491、evidenceMs **262**、timedOut=true、`failure.png` **9849B**；热态重跑 1764ms；t6 自测 `f2-timeout.mjs` 1986ms |
| F3 coldStart | ✅ 成立 | `close` 后首跑 `coldStart=true`、`batchMs=4443`；紧随其后 `false`、`batchMs=194`；f2 首跑 true / 热态 false |
| F4 计时口径 | ✅ 成立且 DESIGN 已同步更新 | `durationMs === batchMs`、`totalMs ≥ durationMs`、`totalMs-(durationMs+checksMs+evidenceMs)=3ms`；run.json 含 `totalMs/checksMs/evidenceMs`；DESIGN §5.7、§8 已写「t6 修正」口径 |
| 红底图反证 | ✅ 仍判不通过 | exit=0、mismatch 99.4827%、outcome 不通过 |
| 回归 | ✅ 全绿 | `client-smoke`、`routes-smoke`、`run-selftest`、`f2-timeout` 全 exit 0（routes-smoke 跑通时 homepage-smoke durationMs=502，纯执行） |

## F5（新，高）：secret 的「转义变体」仍会进证据与面板

- 测试 secret：`p@ss.word*[中文]^$|\/"&+?(){}$&`（含反斜杠、双引号、正则元字符、中文），用例 `eval` 抛错。
- `items[].command` / `failedStep.command` 已正确脱敏为 `***` ✅。
- 但 `batch.json` 里两处仍可读到密码：
  - `items[1].error`：`Evaluation error: Error: p@ss.word*[中文]^$|/"&+?(){}$& …`（JS 求值时丢掉了反斜杠，变成"脱掉转义"的变体）
  - `stdoutRaw`：同一条 error 的 JSON 转义形态
- 同一个 error 还进了 `run.json.failedStep.error`、`case.history[0].error`；面板详情与历史行会直接显示 → **用户可见密码**（`client.js:187/198`）。
- 根因：`redact()` 只做字面量 `split(secret).join('***')`（`index.js:98`），匹配不到 secret 的 JSON/JS 转义投影与「去反斜杠」投影。
- 复现：`test/t7-review.mjs`（F1 段）或探针输出（已写进本节）。

修复建议：`redact` 的替换集合扩为 `{原文, JSON.stringify 内层, JS 转义（\、'、"、\n）, secret.replaceAll('\\','')}`；并补一条含反斜杠/引号的对抗性 secret 自测断言（现有自测只用了普通 marker，漏掉这类）。

## 复现命令

```powershell
cd D:\work\dsh-auto-e2e
node test/fixture/server.mjs      # 常驻 4517（当前 pid=39596）
node test/t7-review.mjs           # F1 对抗 / F2 / F3 / F4 / 红底图
node test/routes-smoke.mjs && node test/run-selftest.mjs && node test/client-smoke.mjs && node test/f2-timeout.mjs
```

---

# t9 复审（round 3）：t8 对 F5 的修复

- 执行者：verifier；2026-12-13 21:51–21:54；**独立复跑**，未复用 t8 的用例，未改实现。
- 新增独立对抗脚本：`test/t9-review.mjs`（4 条自造用例，secret 含 `\t \n \r ' " \ 中文 ${x} $& | () [] {}` 与 280 字符超长值）；F1–F4 仍用 `test/t7-review.mjs` 复跑。
- 结论：**pass**。F1 彻底消除且可诊断性保留；F2/F3/F4 维持成立；回归全绿。

## 逐条结论

| 项 | 结论 | 证据 |
|---|---|---|
| F1 证据明文 secret | ✅ 彻底修复 | 4 条独立对抗用例全部无泄漏：batch.json 全文/递归字段、run.json、case 文件、2xx 响应体均未命中 raw/JSON 内层/JS 转义/去反斜杠/URL 编码/长值前 40 字符任一形态；`zz-t9-long`（280 字符）未截断泄漏 |
| F1 可诊断性 | ✅ 保留 | `failedStep.command[0]` 仍是 `click`/`eval`；`failedStep.index=1`；error 保留 `Element not found…` / `Evaluation error…` 且 selector 位置显示 `***`；页面标题 `Auto E2E Fixture` 未被误抹（无过度脱敏） |
| F2 超时收尾 | ✅ 成立 | t7 用例 wallMs=**1833**、totalMs=1830、durationMs=1462、evidenceMs=**365**、timedOut=true、`failure.png` **9849B**；t6 自测 f2-timeout 1946ms |
| F3 coldStart | ✅ 成立 | `close` 后首跑 `coldStart=true`、batchMs=**4291**；紧随 `false`、batchMs=**170** |
| F4 计时口径 | ✅ 成立 | `durationMs===batchMs`、`totalMs≥durationMs`、差额 3ms；run.json 含 totalMs/checksMs/evidenceMs；DESIGN §5.7 已与实现一致 |
| 回归 | ✅ 全绿 | 红底图 exit=0、mismatch 99.4827% 判不通过；routes-smoke（含 t8 的对抗 secret 段）OK；run-selftest OK（durationMs=387 纯执行）；client-smoke OK；f2-timeout OK |

## 残留观察（不构成失败，供二期参考）

- `secretVariants()` 未覆盖 URL 编码形态（`encodeURIComponent`）。当前用例都没有把 secret 塞进 URL，实测未见泄漏；若二期加 URL 场景，建议把两种 URL 编码也并入变体集。
- 强制 `--bail` 截断 stdout 时，理论上可能出现「secret 被截断成前缀」的形态；本轮 280 字符长值实测未截断，暂不成立。

## 复现命令

```powershell
cd D:\work\dsh-auto-e2e
node test/fixture/server.mjs          # 常驻 4517（当前 pid=39596）
node test/t9-review.mjs               # 独立对抗：控制字符/语法错/超长/回显结果
node test/t7-review.mjs               # F1–F4 + 红底图反证
node test/routes-smoke.mjs; node test/run-selftest.mjs; node test/client-smoke.mjs; node test/f2-timeout.mjs
```

---

# t11 性能冲刺：基线、优化与地板

- 执行者：builder；2026-12-13 22:20–22:47；只改 `index.js`（执行/计时）与 `test/`，未改 `client.js`、DESIGN、FACTS。
- 方法：固定用例 `homepage-smoke`（open + wait --text + eval + 3 项 check 含截图 diff），热态连跑 5 次（复测 7 次），冷启动 1 次；`test/t11-bench.mjs` 逐次记录 `wallMs/durationMs/batchMs/checksMs/totalMs` 并存 `test/t11-bench.json`；分段地板用 `test/probe-segments.mjs` 对原生 exe 拆开量。
- 结论：热态单条 **wall P50 272ms（5 次）/ 277ms（7 次）**、duration/batch P50 255–261ms；比改动前 939ms 快 **3.4–3.5×**。距 250ms 目标还差约 10–27ms，已在本机可测地板附近（见下），未虚报达标。

## 改动前的基线（`test/t11-bench.mjs homepage-smoke 5`）

| 项 | P50 | P95 |
|---|---|---|
| wallMs（HTTP 调用到返回） | **939** | 1001 |
| durationMs = batchMs（纯执行） | **325** | 348 |
| checksMs（两次额外 CLI） | **619** | 640 |
| totalMs | **926** | — |
| 冷启动 | wall **5755**（batch 5065） | — |

拆段：runCase 先跑 steps 的 CLI（~325ms），pass 后 network 与 screenshot **各起一次 CLI**（check 合计 ~619ms），两次进程往返吃掉了 2/3 的时间。

## 逐项优化（假设 → 实测）

| 优化 | 假设 | 实测 |
|---|---|---|
| ① checks 并入 steps 同一个 batch | 省两次 CLI spawn（~600ms） | 成立：`checksMerged:true`、`checksMs` 0–1ms；仍走 Node launcher 时 hot wall **939 → 398**（P50），纯执行 325 → 385（batch 变大但只跑一次） |
| ② 跳过 Node launcher，直接 spawn 原生 exe | launcher 每次多一次 Node 进程（~130ms） | 成立：`execAgent` 命中 `bin/agent-browser-win32-x64.exe` 时直接 spawn，否则退回 `node <js>`；hot wall **398 → 272**（P50，5 次）/ **277**（P95 346，7 次），7 次复测 duration P50 **261**、total P50 **264** |
| ③ 失败才截图（原有行为） | 现状已满足，pass 不写证据 | 确认：pass 时 `evidenceDir=null`、`screenshot=null`，无额外 IO |
| ④ wait 改事件驱动 | 现用 CLI `wait --text`，已是最快路径 | 不采纳：DOM 轮询由 CLI 内部完成，没有更省 spawn 的接口 |
| ⑤ 证据异步写盘 | 可省 1–3ms | 不采纳：证据只在失败路径写且需在返回前面板可见，收益小于复杂度 |

## 分段地板（`test/probe-segments.mjs`，原生 exe，热态 5 次取 P50）

| 段 | P50 | 说明 |
|---|---|---|
| spawn + eval（最小往返） | **140ms**（样本 251/242/140/103/92） | 一次原生进程启动 + 一次 daemon 往返 |
| open（同页） | 155ms | 页面加载 +15ms 左右 |
| open + wait --text | 168ms | wait 命中即可，开销很小 |
| diff only | 180ms | 截图 diff 增量约 50ms |
| eval + diff | 178ms | — |
| full：open+wait+eval+eval+diff | **271ms**（样本 356/282/259/238/271） | 与 272ms 热态实测一致 |

**本机地板：** 一次原生 CLI 往返 100–140ms（进程启动占大头，22.6MB 的 exe + daemon RPC 无法再省），页面加载 15–30ms，截图 diff ~50ms ⇒ 含截图用例的物理地板 ≈ **250–270ms**；无截图/极小页面（eval-only）可达 ~140ms。

## 目标与倍数判定

- 目标 hot 单条 ≤ 250ms：**未达标，实测 261–272ms（P50）/ 288–346ms（P95）**，距 250 约 10–20ms，已贴本机物理地板；再压只能砍功能（不做 diff / 不测页面），不算性能优化。
- 相对 Playwright 单条 0.95–1.7s（同机、同页面级别）⇒ **3.5–6.3×**。
- 相对本轮改动前 939ms ⇒ **3.45×**。
- **对 Playwright 的 100× 物理不可达**：需 ~10ms/条，低于本机一次 CLI 进程启动（100–140ms）与一次截图 diff（~50ms），任何基于真实浏览器进程的方案都做不到；100× 只在「对比 LLM agent 循环」口径成立——LLM agent 单任务约 113s ⇒ 272ms 约 **415×**。
- 口径分开写：`vs LLM agent loop ≈ 415×`、`vs Playwright 3.5–6.3×`、`vs 本插件旧实现 3.45×`。

## 回归（改动后全部 exit 0）

| 脚本 | 结果 |
|---|---|
| `client-smoke.mjs` | OK（面板契约未动） |
| `routes-smoke.mjs` | OK；对抗 secret 段 cleared；run outcome=通过验证、durationMs=618 |
| `run-selftest.mjs` | OK；homepage-smoke durationMs=709，c1/c2/c3 全 ok（detail：`match (mismatch 0%)`、`HTTP 200`） |
| `verify-secret-keep.mjs` | OK；coldStart=true |
| `t9-review.mjs` | OK；4 例 hits=[]、responseLeak=false |
| `t7-review.mjs` | OK；红底图仍不通过（mismatch 99.4827%）、totalMs=898、run 记录字段集合未变 |

脱敏不受影响：secret 只在 argv/error/stdoutRaw/证据里出现时被替换，合并 batch 后 checks 的 eval 脚本不含 secret（只有变量值，变量仍按原逻辑注入），t7/t9 对抗脚本覆盖了回显路径。

## 复现

```powershell
cd D:\work\dsh-auto-e2e
node test/fixture/server.mjs            # 常驻 4517
node test/t11-bench.mjs homepage-smoke 7  # 热态 7 次 + 冷启动 1 次，写 test/t11-bench.json
node test/probe-segments.mjs            # 分段地板
node test/routes-smoke.mjs; node test/run-selftest.mjs; node test/client-smoke.mjs; node test/verify-secret-keep.mjs; node test/t9-review.mjs; node test/t7-review.mjs
```

---

# t12 复审：证据 / 保真度 / 存储 / 性能（verifier 自跑，2026-12-13 23:0x）

**结论：通过（附带 4 项非阻塞观察，见 F5–F8）。** 全部数字来自我自己复跑，不采用 builder 自测输出。

## ① UI 五件套（test/t12-ui.mjs，OK）
- 三 tab 变两 tab（用例/变量），无「详情」tab；行点击**就地展开**详情、再点收起。
- 列表按 `createdAt` 倒序（homepage-smoke 21:30 在 homepage-missing-text 21:32 之后渲染）。
- 变量页：`E2E_PASSWORD` 只出现 1 行（不再有重复的 vars/secrets 两段）；密码列是掩码 span，非密码列是 input。
- 眼睛：点击后该行明文**恰好出现 1 次**（DOM 计数），console 0 行；`BASE_URL` 明文不受影响。
- 新增/编辑/删除：`BASE_URL` 改写、`ZZ_UI_NEW` 新增、`ZZ_TEMP` 新增后删除，保存 payload 恰好 1 次 POST，且不含 `ZZ_TEMP`。
- 脱敏：未 reveal 时 DOM 不含明文；保存成功后导出 textarea 含 `BASE_URL=`/`E2E_PASSWORD=`（设计如此，导出即明文）。
- 注：UI 测试用自建最小 React 渲染桩，不是真实浏览器 DOM；真实 DOM 侧仍需人工 Ctrl+Shift+R 一瞥。

## ② 存储 / 导出 / 注入（test/routes-smoke.mjs + test/t12-review.mjs，OK）
- 唯一存储：`C:/Users/lo2/.dsh/dsh-auto-e2e/variables.json`；导出只回文本不落盘；项目树无 `.dsh-auto-e2e/.env`。
- 变量即时生效（我的 t12-review 用真实 `wait --text` 验证）：新增 → 运行通过；清空保存 → 同一用例再跑**不通过**（占位符不再替换）。证明前面“注入成功”不是 vacuous pass —— 旧 routes-smoke 的 dom_text 注入断言本身是空转的（见 F6）。
- 不通过时证据 `batch.json` + `failure.png` 落盘；通过时不产生证据。

## ③ 性能复跑（test/t11-bench.mjs 5 hot + 1 cold；test/probe-segments.mjs）
| 场景 | wall | durationMs | 备注 |
|---|---|---|---|
| 热跑 ×5 P50 | **264ms** | **249ms** | P95 278 / 264 |
| 冷跑（close 后） | 5117ms | 5097ms | coldStart=true |
| spawn+eval 分段 | 125ms | — | 下界 |
| open / open+wait / diff only / eval+diff / full | 149 / 170 / 189 / 198 / 280ms | — | full≈CLI 全部段 |

- 倍数：对 Playwright 单测（0.95–1.7s）≈ 3.6–6.4×；对真实 e2e wall（约 4–6s）≈ 15–23×；对 LLM agent（47–113s）≈ 180–430×。
- **未达 100×（对脚本型 E2E）**，如实报告；对 LLM 驱动 agent 的 100× 量级成立。

## ④ 回归（5 个现有脚本全绿）
`client-smoke` OK；`routes-smoke` OK；`run-selftest` OK（homepage-smoke 597ms）；`verify-independent` OK（红底 99.48% 仍判不通过、timeout attempts=2、secretLeak=[]、热跑 326/266/281/278/223ms）；`verify-secret-keep` OK（证据无 marker、冷跑 10.3s）；`f2-timeout` OK。

## ⑤ 差距 / 观察（非阻塞，建议排期）
| # | 严重度 | 观察 |
|---|---|---|
| F5 | 中 | 声明 `dom_text` 检查但**没有对应 wait 步骤**时，evaluatePlannedChecks 静默返回 `ok:true`（"compiled into a batch wait --text step"，实际不存在该步骤）。UI 里看得到的断言可能空转通过。建议编译时校验 check.step 与 wait 步骤一一对应，对不上判「未执行」。 |
| F6 | 低 | routes-smoke 原「t10 变量注入」断言即 F5 空转（eval 改 title + dom_text），不能证明注入；已用 t12-review 的真实 `wait --text` 补证。修 F5 后该旧断言会变成真断言并仍应通过。 |
| F7 | 低 | 变量保存提示文案「已保存到 .env」与实际行为（存插件目录、不落盘）不符，误导用户；建议改为「已保存到本地变量库（导出可拷 .env）」。 |
| F8 | 低 | 「100 倍」无法对脚本型 E2E 达标；UI 是自建渲染桩验证；真实 GUI 视觉仍未人工确认（本机 windows-mcp 缺失）。 |

---

# t14 复审：对当前字节背书（round 1，verifier 自跑）

**本轮复审覆盖 sha256：**
- `index.js` = `31DBDA4192782019B98D1596B0C509C4665862F5123912472147F03FAEA218DD`
- `client.js` = `9186DC618FE3DD6F89789DCF8DB3E7E88DED81397FF2DC79DC4E09BB02D9948A`

**结论：pass。** t13 的 F5/F7 修复成立；对上述 sha 的实现字节重新背书（t9/t12 旧 sha 作废）。

## ① F5：dom_text 不再空转（test/t13-f5.mjs，独立构造，不复用 builder 用例）
| 用例 | 结果 | check detail |
|---|---|---|
| dom_text 无对应 wait 步骤 | **不通过**，`checksPassed=false`，`blocked:true` | `blocked: dom_text "商品列表" has no matching \`wait --text\` step (check.step=n/a); add a wait step or drop this check` |
| check.step=1 指向 wait --text | 通过，真执行 | `checked by \`wait --text\` step #1` |
| check.step 缺省、按文本兜底 | 通过，真执行 | `checked by \`wait --text\` step #1` |
| homepage-smoke | 通过，c1/c2/c3 全部执行 | c1 `checked by \`wait --text\` step #1`、c2 `HTTP 200`、c3 `match (mismatch 0%)` |

（旧行为是缺 wait 时静默 `ok:true`；本轮实测已改为 blocked 且判不通过。）

## ② F7：文案与真实存储一致
- `client.js` 含「已保存到本地插件变量库」，旧「已保存到 .env」已删。
- `test/t12-ui.mjs` 渲染真实 VarsTab 断言：保存后 DOM 出现新文案、旧文案不存在。

## ③ 回归（全部 exit 0）
| 命令 | 结果 |
|---|---|
| `node test/client-smoke.mjs` | OK |
| `node test/routes-smoke.mjs` | OK（对抗 secret cleared；homepage-missing-text 8667ms 判不通过） |
| `node test/run-selftest.mjs` | OK（c1–c3 全执行，654ms/685ms） |
| `node test/verify-independent.mjs` | OK（红底 99.4827% 仍判不通过、timeout attempts=2、secretLeak=[]、热跑 348/264/323/315/277ms） |
| `node test/verify-secret-keep.mjs` | OK（证据 0 marker、coldStart=true、冷跑 6361ms） |
| `node test/t12-ui.mjs` | OK（含新文案断言） |
| `node test/f2-timeout.mjs` | OK（timedOut=true、截图 9849B、evidenceMs=142） |
| `node test/t13-f5.mjs` | OK（见 ①） |
| `node test/t7-review.mjs` | 红底图 **exit=0 仍判不通过**（mismatch 99.4827%）、F2 截图 9849B、F3 冷热区分、F4 拆分一致 |

## ④ 性能（当前字节，t11-bench 5 hot + 1 cold）
| 场景 | wall | durationMs |
|---|---|---|
| 热跑 P50（5 次） | **332ms**（P95 383） | 317ms（P95 369） |
| 冷跑 | 6064ms | 6042ms |

- 较 t12 同口径 P50 264ms 偏高（本轮 316–383ms 区间），**仍未达 250ms 目标**（超 66–82ms，贴 CLI 启动地板 100–140ms）。
- 倍数不变：vs Playwright 单测约 3–5×，vs 真实 e2e wall 15–20×，100× 仅 LLM agent 口径成立。不虚报。

## ⑤ 仍存差距（不阻塞本轮）
- 250ms 目标未达，原因是 CLI 每次进程启动成本；不再优化则如实对外称「热态百毫秒级」而非「<250ms」。
- UI 视觉仍用渲染桩验证；真实 GUI 需用户 Ctrl+Shift+R 后肉眼确认（本机 windows-mcp 缺失）。
- 冷启动 ~6s，对 Playwright 无优势。

## ⑥ t16：变量「保存后消失」根因与修复

- **根因 a（静默丢弃）**：旧 `POST /variables` 对非法 key 直接 `continue`，非法行（`api.url`、`E2E-USER`、带空格/中文）保存即消失且无提示。现改为**整单失败**：400 + 行号，如 `invalid variable key on row 4 ("api.url"): keys must start with a letter or _ … nothing was saved`，其余行仍留在屏幕上。
- **根因 b（legacy 回显）**：旧 `loadVariables()` 把 workspace 的 `variables.json`/`secrets.json` 与本地 store 合并，而保存只写 store，于是 GET 回显的是旧值。现 store v2（`schemaVersion:2, activeEnv, envs`）存在即为**唯一权威**；旧 v1 平铺 `{vars}` 读到即迁移；legacy 仅在 store 不存在时一次性导入 `default`。
- **环境维度**：每个 env 一套变量（`default/dev/test` + 自建）；面板环境下拉 + 新建/删除（`default` 禁删）；切换即 `setActive`；Run 取 `activeEnv`，用例可写 `"env": "dev"` 覆盖；`reveal` / `export-env` 均按 env。
- 用户视角复现：变量页放一行 `API_URL` + 一行 `api.url` → 保存 → 出现「invalid variable key on row 4 ("api.url") … nothing was saved」，两行都还在；改合法后保存 →「已保存到环境「default」的本地变量库」；切到 dev 存同名 key，再切回 default 值不变。

| 命令 | 结果 |
|---|---|
| `node test/repro-vars2.mjs` | OK：保存→GET 回读、非法 key 400 带行号、v1 迁移后 legacy 不再混入、env 隔离、run 注入 activeEnv |
| `node test/routes-smoke.mjs` | OK：新增 t16 段（400 行号 / state 回读 / 新建删除 env / default 禁删） |
| `node test/t12-ui.mjs` | OK：渲染真实 VarsTab——非法 key 保存后错误可见且行不丢，改好后保存成功 |
| `node test/t13-f5.mjs` | OK（F5 行为未受影响） |

## ⑦ t16：变量页五个 UI 症状修复（2026-12-14）

症状（captain 实测）：①环境下拉空；②新建/删除环境无反应；③表格只有表头；④保存无回显；⑤输入丢焦点。

根因与修复：
| # | 根因 | 修复 |
|---|---|---|
| ① | 旧 host 的 `/variables` 不回 `envs`，前端 `setEnvs(fresh.envs ?? [])` 变空 | `setEnvs(Array.isArray(fresh.envs) && fresh.envs.length ? fresh.envs : ['default'])` 兜底 |
| ② | Electron 里 `window.prompt` 返回空串，新建/删除都中止（删除还依赖 `env===null`） | 去掉 prompt，改 React 内联：`data-e2e-env-name` 输入 + `data-e2e-env-confirm/cancel`；删除二次确认 `data-e2e-env-delete-confirm/cancel`；default 禁删；环境名 `^[A-Za-z_][A-Za-z0-9_-]*$` 前端先校验 |
| ③ | 变量数组为空时只渲染表头 | 空态行 `data-e2e-vars-empty`（“还没有变量。点「+ 新增变量」…”） |
| ④ | 保存提示沿用旧说法，且保存后不重读 | 保存后 `await load()` 回读；提示在按钮下方渲染，`data-e2e-var-message`，成功文案“已保存到环境「default」的本地变量库” |
| ⑤ | 行 `key={index}:${entry.key}`，每次 render 全表重建 → 焦点丢、逐字符输入只剩最后一个字符 | 行 key 固定 `entry.id`（crypto.randomUUID 带回退）；`data-e2e-var-row/key/value/eye` 全用 id |

逻辑测试（渲染桩，**非真实 UI**）`test/t12-ui.mjs`：`setActive default`、密码行 1 行且默认 `••••••`、DOM/console 无明文、眼睛只解一行、新增/编辑/删除/保存一次提交、非法 key `broken` 保存后 400 可见且行不丢、保存成功后改文案、newRow 逐字符输入 `ZZ_UI_NEW` 焦点不丢 → **OK**。

真实浏览器自测 `test/ui-real.mjs`（agent-browser 驱动真实 GUI）：已就绪，脚本覆盖“侧栏入口→变量 tab→环境下拉非空→创建环境→加行→逐字符输入检查 activeElement→保存→回读→切回 default 清理”，未登录时 exit 2 并打印登录步骤；**当前卡在 GUI 登录墙，未完成真实浏览器跑通**，未附截图。此项如实记为「未验证」，需宿主批准配对请求或提供 token 后执行。

测试矩阵（本轮）：
| 命令 | 结果 |
|---|---|
| `node test/client-smoke.mjs` | OK |
| `node test/routes-smoke.mjs` | OK（6 路由 + 对抗 secret 打码 + 真实 agent-browser run 通过，含 merged checks） |
| `node test/run-selftest.mjs` | OK |
| `node test/verify-secret-keep.mjs` | OK |
| `node test/t9-review.mjs` / `t7-review.mjs` | OK（红底仍判不通过；F2/F3/F4 行为未变） |
| `node test/t12-ui.mjs` | OK（逻辑检查，非真实 UI） |


### 测试确定性补丁（同日）
- routes-smoke 曾因 agent-browser daemon 窗口被改为 1258x566（基线 1262x568）而 c3 100% mismatch；测试现先执行 `set viewport 1262 568` 固定再跑，重跑通过。
- seven-script 最新一次结果：全部 exit=0（client-smoke 93ms / routes-smoke 1339ms / run-selftest 520ms / verify-secret-keep 6559ms / t9-review 1421ms / t7-review 10723ms / t12-ui 445ms）。sha256：index.js 8bef1633f6fc3c903b94e4559819bf5f12783c158ab9d5e48d083a8853e987ad、client.js 58a69c02c313f051211228eb1be4e590e72d4ee75a0ded1595948571f54c3bc0。

## ⑧ t17 复审：t16 变量保存/导出/环境维度（2026-12-15 00:2x，verifier）

**结论：needs_revision（1 项必修 F1 + 1 项低危 F2）。**

覆盖字节 sha256：`index.js` = `8bef1633f6fc3c903b94e4559819bf5f12783c158ab9d5e48d083a8853e987ad`（42741B）；`client.js` = `91c5f44026c2d0146678983f62266d702a3627ae4780bc993092cbbd5151a8bb`（30274B）。与 builder 结单提的一致。

发布状态：GitHub 仓库 `lawrence422/dsh-auto-e2e` main 分支 HEAD `977bac3`（SHA-256 object format，本地 `git init --object-format=sha256` 后推送）。

### ① 真实桌面 UI 证据（操作者：captain 对 DSH 桌面窗口真实点按/键盘输入+截图；复核者：verifier 逐张读图核对）

| 项 | 证据文件（D:\work\.tmp\） | 画面要点（verifier 读图确认） |
|---|---|---|
| 用例列表 | win2.png | 两条用例按创建时间倒序显示，Run 按钮可见 |
| 空态 | win3.png / win6.png | 环境 ttt2 / 新建的 ui-verify 显示「这个环境还没有变量，点下面 [+ 新增变量]」 |
| 新建环境 | win4.png / win6.png | 点「新建环境」出内联输入框→输入 ui-verify→提示「已创建环境 ui-verify」，下拉切到 ui-verify |
| 丢焦点 | win8.png | 新增变量行后 KEY 框内为完整 `UI_SMOKE_KEY`、蓝色焦点框仍在 |
| 保存回显 | win9.png | VALUE=hello，提示「已保存到环境「ui-verify」的本地变量库（导出可拷 .env）」，值回显 |
| 删环境 | win10.png / win11.png | 红色内联确认条→确认后「已删除环境 ui-verify」、下拉切回 default、default 变量（BASE_URL / E2E_PASSWORD 打码 / E2E_USER）可见 |
| 颜色修复 | r2.png | Ctrl+R 重载 webview 后下拉弹出层白底黑字：default 蓝底高亮、test、ttt2 可读 |

证据文件 win2–win11 共 10 张 mtime 2026-12-15 00:06:38–00:09:37，r2.png mtime 00:12:09；未做系统级重启（用户有其他会话在跑），仅 webview 重载。

颜色修复审阅：仓库仅一个提交 `977bac3`，无法出历史 diff；按当前字节审阅，颜色修复仅落在 `client.js:100-109`（`S.select` / `S.option` 显式浅色 + `colorScheme:'light'` 及说明注释），未动其他逻辑。

### ② 七脚本回归（verifier 自跑，全部 exit 0）

| 命令 | 结果 |
|---|---|
| `node test/client-smoke.mjs` | exit 0 |
| `node test/routes-smoke.mjs` | exit 0（6 路由；case 列表+运行；对抗 secret 打码） |
| `node test/run-selftest.mjs` | exit 0（homepage-smoke 通过验证 / durationMs 468） |
| `node test/verify-secret-keep.mjs` | exit 0（冷跑 coldStart=true 4283ms；证据无明文） |
| `node test/t9-review.mjs` | exit 0（4 例全不通过、responseLeak=false） |
| `node test/t7-review.mjs` | exit 0（红底 exit0 仍判不通过 mismatch 99.48%） |
| `node test/t12-ui.mjs` | exit 0（逻辑检查，非真实 UI） |

另：`node test/repro-vars2.mjs` exit 0。新增 `node test/t17-review.mjs` exit 0：非法 key 整单 400 带行号且 nothing was saved、合法保存后可重读（GET/state == store）、导出仅当前环境且项目树无 .env、环境隔离/default 禁删、运行注入 activeEnv + 用例 env 优先。

### ③ 缺陷

| ID | 严重度 | 问题 | 修复要求 |
|---|---|---|---|
| F1 | 中 | 非法 key 保存 400 后，未保存的表格行与报错只存在 VarsTab 本地 state；切到「用例」tab 再切回时 VarsTab 被卸载重挂（client.js:585-588），草稿行（含合法 `API_URL` 行）与报错一并消失，页面回显旧存储（如空表）。按 t17 用户路径「填两行→保存→切 tab→切回」，合法值不在、也无报错。 | 保留跨 tab 的未保存草稿与报错：在 Panel 里让两个 tab 都保持挂载（用 `display:none` 切换）或把 entries/error 状态提升到 Panel/按 env 的模块级草稿；成功保存、切换环境、删除环境时清空草稿；在 t12-ui 逻辑测补「切 tab 再切回草稿+错误仍在」。 |
| F2 | 低 | 客户端保存前过滤空 KEY 行（client.js:362-364），服务端按过滤后的 entries 下标报「row N」，表格有空白行时行号与屏幕行不一致。 | 提交时带上可见行号（或把空行也编入错误映射），让报错行号对应用户看到的行。 |

## ⑨ t19 复审 t18（面板改造：标题命名 / 项目位置 / 环境变量 tab / 右上角环境切换 + Run All）

复审时间 2026-12-15 00:30–00:45（Asia/Shanghai）。

### ① 被审字节

- `index.js`：`C383EC0EC6324FF37FA770D4F4F2A91E3CC8999401303BFF4DBF5581B726D7EE`（47148B），与 t18 结单一致；t20 未改动此文件。
- `client.js`：t18 结单为 `190E6C2A0367E61ABB3D28D78D8532BDA842CF2B6F61D293166C4225D92BB54D`（37633B）。当前工作区为 `8EE1D93432D0CEADCD3BC61C8516AD8856596D7E57753BD96A94F3DA48B6D90D`（38314B）——t20（修 t17 的 F1/F2）在 t18 之后改写了 client.js。本节回归与独立复核按当前字节执行；t18 功能审阅同时对照了 t18 结单与当前代码。

### ② 功能逐项

| 验收点 | 结论 | 证据 |
|---|---|---|
| 左上标题可命名并持久化回显 | ✅ | 独立脚本 `D:\work\.tmp\t19-review.mjs`（工作区外，不碰仓库 test/）：POST `/settings {title:'t19独立复审标题'}` → GET `/state` 的 `title` 回显 → `C:/Users/lo2/.dsh/dsh-auto-e2e/settings.json` 中 `titles['D:/work']` 落盘；61 字标题返回 400；`{title:''}` 后 `state.title=''`（回退默认「E2E 用例 (n)」）。测试后 settings.json 备份恢复。 |
| 可选项目位置；用例/基线存于该项目 `.dsh-auto-e2e/`；切换后列表更新并显示当前路径 | ✅ | 独立脚本：不存在的目录 400 且 `state.repoRoot` 不变；切到临时项目后 `repoRoot=<temp>`、`casesDir=<temp>/.dsh-auto-e2e/cases`、列表按 createdAt 倒序 `p3-newest, f1-fail, p2-pass, p1-oldest`，并持久化；切回 `D:/work` 后旧用例 `homepage-missing-text, homepage-smoke` 仍可读。 |
| 「变量」tab 文案改为「环境变量」 | ✅ | client.js:704-708；`test/t12-ui.mjs` 断言通过。 |
| 右上角有环境切换下拉，Run All 位于用例列表上方靠右（全局可见） | ⚠️ 部分 | 环境下拉在 header 右侧（client.js:669-676），两 tab 均可见（t12-ui 用例 10 断言 case tab 下 `data-e2e-env-select` 仍有 1 个）。Run All 在 cases-view 内部（client.js:714-727），切到「环境变量」tab 时 cases-view `display:none`，Run All 随之不可见，与「全局可见」及结单「.toolbar 跨两 tab 顶部」不符（见 F1）。 |
| Run All 行为 | ✅ | 独立脚本：4 条临时用例（createdAt 倒序，第 1 条通过、第 2 条失败）→ `executed=2 total=4 passed=1 failed=1 failureRate=0.5 stoppedEarly=true`，`runs` 顺序 `[p3-newest, f1-fail]`；未执行的第 4 条 `status` 仍「未运行」、`lastRunAt=null`；2 条全通过项目 → `executed=2 passed=2 stoppedEarly=false` 顺序 `[a,b]`。与 `routes-smoke` 的 t18 区块一致。 |
| 安全 / 兼容 | ✅ | 独立脚本：`/state` 与 `GET /variables` 响应 JSON 均不含明文 `NotARealSecret`；secret 行仍 `value:''` + `masked:'••••••'`；settings.json 仅存 `repoRoot`/`titles`，无 secret；旧用例切回后仍可读。 |

### ③ 自跑回归（当前字节，全 exit 0）

`node --check index.js` / `node --check client.js`；`client-smoke`（688ms）、`routes-smoke`（4600ms，8 路由 + t18 块）、`run-selftest`（1348ms）、`verify-secret-keep`（11812ms）、`t9-review`（4647ms）、`t7-review`（12829ms）、`t12-ui`（1105ms，逻辑检查非真实 UI）；另 `t17-review`、`repro-vars2` 也 exit 0。日志在 `D:\work\.tmp\t19-*.log`。注：`t17-review` 的 6→8 路由数断言由 t20 附带修正，现已通过。

### ④ 真实桌面 UI 证据

captain 桌面真点截图（已逐张读图）：`D:\work\.tmp\t18c.png`（00:34:03）、`t18d.png`（00:34:38）、`t18e.png`（00:35:21）显示新面板：标题「E2E 用例 (2)」+编辑图标、项目位置「D:\work」+「切换项目」、tabs「用例 / 环境变量」、右上「环境变量 [default v]」下拉、Run All 在用例列表上方靠右、两条用例（BUG-1001 通过验证 / BUG-1002 不通过）各有 Run。`t18a/b.png` 为无关会话画面（QMT），不引用。

验收时尚未看到：标题改名保存、项目位置切换、环境切换、点 Run All／单条 Run、切到「环境变量」tab 的桌面操作证据——这些由 captain 后续补充；本机无桌面工具，verifier 未亲自真点，只能逻辑渲染（t12-ui）+ 读图。

### ⑤ 缺陷

| ID | 严重度 | 问题 | 修复要求 |
|---|---|---|---|
| F1 | 中 | Run All 条在 cases-view 内（client.js:714-727），切到「环境变量」tab 时 cases-view 被 `display:none` 隐藏，Run All 不可见；结单宣称「.toolbar 跨两 tab 顶部」不成立。任务要求「两者在面板顶部全局可见」。 | 把 Run All 条提到两个 view 之外（header 之下、cases-view/vars-view 之上），使两 tab 都可见且仍在用例列表上方靠右；t12-ui 增断言：切到 vars tab 后 `data-e2e-run-all` 仍存在且无 `display:none` 祖先。 |
| F2 | 低 | `/run-all` 响应实际字段为 `{ok,total,executed,passed,failed,stoppedEarly,failureRate,runs}`（index.js:821、1028），t18 结单声称 `failureRatio / threshold / cases / runs`。 | 在响应补 `failureRatio`（=failureRate）与 `threshold: 0.3`，或修正结单说明；在 routes-smoke 断言这些字段。 |
| F3 | 低 | POST `/settings` 同时带 `title` 与 `repoRoot` 时，先 `saveSettingsPatch({title})` 按旧 repoRoot 记 title，再切 repoRoot（index.js:1052-1059），标题落到旧项目下。 | 先应用 repoRoot 再写 title，或让 `saveSettingsPatch` 接收目标 root 一次原子写入；补一条同时带两字段的用例。 |

观察（非缺陷）：`GET /api/auto-e2e/state?env=dev` 返回的 `env` 为 `dev` 而 `activeEnv` 仍是 store 的 active（index.js:895-915、978-979）；UI 不传该参数，无用户可见影响。

**verdict：needs_revision**（F1 中未满足「两者在面板顶部全局可见」；F2/F3 低）。

## ⑩ t21 复审（t20 第 2 轮：F1/F2 修复 + t16 验收；2026-12-15 00:5x，verifier）

复审时间 2026-12-15 00:50–00:55（Asia/Shanghai）。按 captain 指令基于 t22 完成后的冻结字节执行（t20 之后 builder 又跑了 t22，且 t21 早期运行曾与 t22 半写文件撞车）。

### ① 被审字节（与 t22 结单一致，两次哈希未变）

- `index.js`：`455C910660A3695F371D26FEE66A4B949311B72277730BD894FCFC58758C248B`
- `client.js`：`26CD8EDE50B9FF70C6970F61C6BC08165C90D79E4BB2E8480013BD32F42D05EB`

### ② 功能逐项

| 验收点 | 结论 | 证据 |
|---|---|---|
| t20 F1：未保存草稿与报错跨 tab 保留 | ✅ | 两个 tab 均保持挂载、`display:none` 切换（client.js:730/735）；`test/t12-ui.mjs` 断言「切到用例 tab 再切回，草稿行 `ZZ_DRAFT` 与值仍在」（t12-ui 用例 13）通过；切换/删除环境清空草稿（用例 15）通过。 |
| t20 F2：报错行号对应用户可见行 | ✅ | client.js:356-381 提交前过滤空 KEY 行但保留 `visibleRow=index+1`，catch 中把服务端 `row N` 重写为可见行号；t12-ui 用例 14 断言「第 6 行非法报 row 6、不出现 row 5」通过。 |
| t22 F1：Run All 条两 tab 均可见 | ✅ | 已提到 cases-view/vars-view 之外（client.js:712-727）；t12-ui 用例 16 断言切 vars tab 后 `data-e2e-run-all`/`data-e2e-run-all-bar` 仍存在且无 `display:none` 祖先，通过。 |
| t22 F2：/run-all 响应字段 | ✅ | 独立脚本 `D:\work\.tmp\t21-review.mjs` B 段：临时项目两条用例（fail 新 / pass 旧）→ `total=2 executed=1 stoppedEarly=true failureRate=1 failureRatio=1 threshold=0.3 runs=[zz-21-fail]`（30% 规则生效）。 |
| t22 F3：/settings 同时带 repoRoot+title | ✅ | t21-review A 段：POST `{repoRoot:temp, title:'t21合并标题'}` → settings.json `repoRoot=temp` 且 `titles[temp]='t21合并标题'`，state.title 回显；测试后备份恢复 settings.json 为 `{"repoRoot":"D:\\work","titles":{}}`。 |
| t16 验收：保存→切 tab→持久化 | ✅ | test/t17-review 再次 exit 0：非法 key 400 带 row 且不落盘、合法保存可重载、GET/state 与 store 一致、未保存不伪造。 |
| t16 验收：凭据仅存本地 store；导出不落项目 | ✅ | index.js:1141-1165 导出只返回文本；index.js 仅 `writeJson` 与 evidence 两处 `writeFileSync`；泄漏扫描：仓库树仅 `test/t12-ui.mjs`（夹具）命中 `NotARealSecret`，workspace 仅 legacy `secrets.json`；D:\work 及 D:\work\.dsh-auto-e2e 无 `.env*` 文件。 |
| t16 验收：环境隔离 / default 不可删 | ✅ | t17-review 通过（同名 key default 与隔离 env 不串、default 不可删、activeEnv 注入、用例 env 优先）。 |
| t16 验收：legacy 仅空 store 导入一次 | ✅ | t21-review C 段（临时 DSH_HOME 子进程）：legacy vars+secrets 首次导入 default `{LEGACY_ONE, LEGACY_SECRET}`；改 legacy 后二次 loadStore 不重复导入。 |
| 七脚本回归 | ✅ | 最终字节上串行重跑：client-smoke / routes-smoke / run-selftest / verify-secret-keep / t9-review / t7-review / t12-ui 全 exit 0（日志 `D:\work\.tmp\t21g-*.log`）。另 t17-review、repro-vars2 也 exit 0。 |
| 真实桌面 UI | ✅（captain 提供） | captain 桌面真点：环境变量 tab 文案、右上环境切换 default↔test、Run All 条两 tab 均可见右对齐在列表上方、标题改名保存/持久化/清空回退默认、切换项目 D:\work→.tmp→D:\work（见 captain 消息与 `D:\work\.tmp\t18c/d/e.png`）；verifier 本机无桌面工具未亲自点击。 |

### ③ 观察（不阻塞 t20/t22 verdict）

- `test/t13-f5.mjs`（不在七脚本内）偶发失败：`homepage-smoke` 的 c3 截图检查对窗口尺寸敏感——基线 `D:\work\.dsh-auto-e2e\baselines\homepage-smoke\c3.png` 为 1262x568，冷启动/刚开浏览器偶发截出 1258x566（内容相同，已读图确认），agent-browser diff 报 `mismatch 100% > allowed 0.5%`；热态 0.4–1s 通过（0%）。该问题早于 t20/t22，建议后续给基线记录/容忍 2–4px 尺寸差或统一 viewport。
- t21 首轮曾跑在 builder t22 半写字节上导致多条脚本报 "case not found"/outcome undefined；这些失败不作数，已按 captain 指令在冻结字节上全部重跑。

**verdict：pass（t21 复审 t20 + t16 验收，冻结字节 455C9106…/26CD8EDE…）。**

## ⑪ t23 复审 t22（round-2：Run All 跨 tab / run-all 字段 / settings 原子写；2026-12-15 00:5x，verifier）

复审时间 2026-12-15 00:56–01:00（Asia/Shanghai）。与 ⑩ 同一份冻结字节（t22 之后无人再改）。

### ① 被审字节

- `index.js`：`455C910660A3695F371D26FEE66A4B949311B72277730BD894FCFC58758C248B`
- `client.js`：`26CD8EDE50B9FF70C6970F61C6BC08165C90D79E4BB2E8480013BD32F42D05EB`
- `test/routes-smoke.mjs`：`689667AF3BFCA777617E6CEA75309A7C0BA44650C41169F9CFB68B98ED348703`；`test/t12-ui.mjs`：`5CDA3D9C035E2A72DFFAED5396996BA5EC06F2FDA06494E35971E6FF807855D5`
- 对照 t18 结单：index.js 同（C383EC0E→455C9106 为 t22 改动后）；client.js 由 190E6C2A→8EE1D934（t20）→26CD8EDE（t22）。

### ② t22 三项修复逐项

| 项 | 结论 | 证据 |
|---|---|---|
| F1：Run All 条移出两 view，两 tab 可见 | ✅ | client.js:712-727 Run All 条位于 tabs 之下、cases-view/vars-view 之前；t12-ui 块 16 用 findPathTo 断言切 vars tab 后 Run All 按钮与条均存在、无任何祖先 `style.display==='none'`（exit 0）。桌面：v22e.png（00:46:05）显示「环境变量」tab 激活时右上 Run All 可见；v22d.png 显示标题内联编辑（保存/取消）时 Run All 仍在；v22a.png 显示「用例」tab 时 Run All 在列表上方靠右。 |
| F2：/run-all 响应含 failureRatio 与 threshold | ✅ | index.js:824-850 初始化 `{failureRatio:0, threshold:0.3}`，每轮 `failureRatio=failureRate`，停止用 `failureRatio > threshold`；我独立脚本 `D:\work\.tmp\t21-review.mjs` B 段输出 `failureRate=1 failureRatio=1 threshold=0.3 executed=1/2 stoppedEarly=true`（exit 0）；routes-smoke 的 t18 块断言通过。 |
| F3：/settings 同时带 repoRoot+title 原子写 | ✅ | index.js saveSettingsPatch(patch, rootOverride)/POST settings 收集 patch 一次写盘；t21-review A 段 `{repoRoot:temp,title}` → settings.json 中 `titles[temp]=标题`、`state.title` 回显，原根无残留（exit 0）；settings.json 现已恢复 `{"repoRoot":"D:\\work","titles":{}}`。 |

### ③ 验收项

- `node --check index.js`、`node --check client.js` exit 0。
- 七脚本在冻结字节上串行重跑全 exit 0（D:\work\.tmp\t21g-*.log）：client-smoke、routes-smoke、run-selftest、verify-secret-keep、t9-review、t7-review、t12-ui。另 t17-review、repro-vars2、独立 t21-review 均 exit 0。
- 真实桌面 UI：v22a/d/e（captain 真点、verifier 逐张读图确认）覆盖标题改名内联编辑、环境变量 tab 下 Run All 可见、用例 tab 下列表与 Run All 位置；verifier 本机无桌面自动化工具，未亲自点击，逻辑渲染证据为 t12-ui。
- 观察（非 t22 引入，不阻塞）：`test/t13-f5.mjs` 偶发失败——`homepage-smoke` c3 基线 1262x568 与冷启动偶发截图的 1258x566 尺寸差导致 diff 报 100% mismatch（内容相同）；建议后续给基线检查加尺寸容忍或固定 viewport。

**verdict：pass（t23 复审 t22，冻结字节 455C9106…/26CD8EDE…）。**

## ⑫ t25 复审 t24（Run All 30% 阈值仅 >5 条用例生效；2026-12-15 09:12–09:15，verifier）

### ① 被审字节（与 t24 结单一致）

- `index.js`：`58A2DAC45E8EECE1A0F8273DE9E037C07BE2138A668E99958720594408536E77`
- `client.js`：`394B7E5725650D162565B6301399919156147E3DF02B236652FE2A8A562819B1`
- `test/routes-smoke.mjs`：`67CEA8CE87B9A4CF5AB80F7990A6676F9EFA6B30DAC867BBADA86B5A74B418FC`；`test/t12-ui.mjs`：`DCEC4A841F228F2A158DC10A6FD6B2DA347244690BCEBEA8FBA9F46DFC1C12F8`

### ② 实现核对

- `index.js:816-863` runAll：`total = cases.length`（用例总数，不是已执行数）；`failureRatio = failureRate = failed/executed`；初始 `{stoppedEarly:false, stopReason:null, failureRatio:0, threshold:0.3, minCasesForEarlyStop:6}`；停止条件 `summary.total > 5 && summary.failureRatio > summary.threshold && summary.executed < cases.length`（index.js:856），触发时 `stoppedEarly=true`、`stopReason='failure-ratio-exceeded'`，未执行用例不写状态。
- 失败判定：`outcome = stepsPassed && checksPassed ? 通过验证 : 不通过`（index.js:738-739），不依赖进程 exit code；runAll 用 `result.run.outcome` 统计。
- 文案：`client.js:725` 按钮 title「按列表顺序重跑全部用例（用例总数超过 5 条且失败率超过 30% 时提前停止并询问）」；`client.js:587-590` 结果文案「已重跑 executed/total 条…失败率 N% 超过 30%（仅当用例总数超过 5 条时才会提前停止），已提前停止——请先确认失败的用例，再决定是否继续重跑」。与实现一致。
- 测试：`routes-smoke.mjs:385-458` 覆盖 4 条 50% 失败照常跑完（executed=4、stopReason=null、c-later 通过验证）、5 条全失败不暂停（executed=5、failureRatio=1）、6 条 1 过 1 败在第 2 条后停（executed=2、stoppedEarly=true、stopReason='failure-ratio-exceeded'、后续保持「未运行」）；`t12-ui.mjs:183,392-396` mock total=6/executed=2 并断言文案与按钮 title。

### ③ 独立边界验证（`D:\work\.tmp\t25-review.mjs`，exit 0）

- S1：5 条全失败真实路由跑 → `total=5 executed=5 passed=0 failed=5 stoppedEarly=false stopReason=null failureRatio=1 failureRate=1 threshold=0.3 minCasesForEarlyStop=6`。
- S2：7 条（3 过 4 败，倒序 p1,p2,p3,ff1..ff4）→ 执行到第 5 条后失败率 2/5=0.4>0.3 停止：`executed=5 passed=3 failed=2 stoppedEarly=true stopReason='failure-ratio-exceeded' failureRatio=failureRate=0.4`，ff3/ff4 保持「未运行」。
- S3：6 条首条失败 → `executed=1 failed=1 stoppedEarly=true failureRatio=1 stopReason='failure-ratio-exceeded'`（total=6>5 立即触发）。
- 测试后 settings.json 已恢复 `{"repoRoot":"D:\\work","titles":{}}`；临时项目、运行记录、证据已清理。

### ④ 回归（fixture 4517=200）

`node --check index.js`、`node --check client.js` exit 0；`client-smoke`、`routes-smoke`、`run-selftest`、`verify-secret-keep`、`t9-review`、`t7-review`、`t12-ui`、`t17-review` 在 t24 字节上全部 exit 0（日志 `D:\work\.tmp\t25-*.log`）。

### ⑤ 说明

verifier 本机无桌面自动化工具，未亲自真点；t24 结单未附桌面真点证据（本轮仅文案/逻辑变更），UI 文案由 t12-ui 逻辑渲染断言覆盖，待 captain 桌面复验。t24 改动尚未 commit（captain 言明等 t25 pass + 桌面真点后提交）。

**verdict：pass（t25 复审 t24，字节 58A2DAC4…/394B7E57…）。**

---

## ⑬ t27 复审（t26：变量表隐藏勾选/眼睛图标 + 提示词功能）

### ① 覆盖字节（t26 冻结版本，claim 时验证；复审期间 t28 已开始改 client.js/t12-ui）

- index.js = `479D4F09249CDB06AAD5A083EC465155FFCC4A926FC32155537C21C9276D9770`（59688B）
- client.js = `3B382C950D006EA1B96DC25D7D3757D7BC793C09C54F21AA8963B137D3C70ABF`
- DESIGN.md = `07336520158279E5F1C19C7785B244C67A09E61397F23539253DE9161B84ABCA`（30421B）
- test/routes-smoke.mjs = `8DBAD6D3E38242CC29CE2C0F0B8FA7CE29ABA9314174ED631D8B7850A1261483`（31893B）
- test/t12-ui.mjs = `FF7A4782…`（t26 版；t28 已改为 CD20F4C6…）
- test/t17-review.mjs = `1804306BC40D2FA8387C0BA6BE3550CC50F6E3E5E1A0C49423B939D244A84448`（9373B，captain t26 结单前更新：routes 8→9、磁盘 store 改 v3 对象断言）
- VERIFY.md = `056DB2F221873734AEEC7B8FC1AB6AF01248CFC8CB58138E07B2BA2E9A9C32ED`（50397B，追加前）

> 复审期间（22:02）builder 已开始 t28（用户新反馈：去掉隐藏勾选框、眼睛按钮切换）：client.js 现为 B7E5DD12…、t12-ui.mjs 现为 CD20F4C6…。**本结论只绑定上述 t26 冻结字节**，新字节由 t29 复审。

### ② 命令与结果

- `node --check index.js` exit 0；`node --check client.js` exit 0（t26 字节）。
- 独立脚本 `D:\work\.tmp\t27-review.mjs`（隔离 DSH_HOME/仓库，走真实 apply 注册的 9 条 route，假 req/res 调用）：**45 PASS / exit 0**（日志 `D:\work\.tmp\t27-review.log`）。
  - prompt：GET 默认（isCustom=false、含 `${KEY}`/`通过验证`、长度 4090）；POST 自定义 trim 后落盘 prompt.json 并持久；空串/reset 回默认（观察：prompt.json 留 `{"prompt":""}`，未删除；见 F1）；30000 字接受、30001 字 400 且原值不变；PUT 405；非 loopback（10.1.2.3）403；默认提示词不含真实密钥值。
  - 存储 v3：v2 字符串 store（BASE_URL/E2E_PASSWORD/API_TOKEN/PLAIN）读取即迁 v3 对象 `{KEY:{value,secret}}`，正则推导 secret，磁盘改写 schemaVersion:3；v1 `{vars}` 迁移并保留值；legacy workspace variables/secrets 仅 store 缺失时导入一次（之后改写 legacy 不生效）；显式 `secret:true` 非敏感 key 仍打码、`secret:false` 的 PASSWORD_PLAIN 显示明文且磁盘保留 false；空 value 保留旧 secret 值；非法 key（BAD-KEY）整单 400 带 row 1 + nothing was saved 且 store 不变；createEnv verify2 切换 activeEnv，reveal 指定 env 可读 verify2 值而 default 不变；state 无 secret:true 明文。
- 独立脚本 `D:\work\.tmp\t27-evidence.mjs`（临时仓库/DSH_HOME + 真实 fixture 4517，真跑 agent-browser）：**13 PASS / exit 0**（日志 `D:\work\.tmp\t27-evidence.log`）。
  - 显式 secret:true 的 CUSTOM_SECRET（含 `<>/"'\` 变体）代入失败步骤 `find text`：run 响应、evidence/batch.json（argv/error）、workspace/runs/<runId>.json、case 文件/历史、state 均无 raw/JSON 内层/去反斜杠变体；保留 `***` 脱敏标记与 “No element found by text '***' …” 可诊断文本；case 保留 `${CUSTOM_SECRET}` 占位；store 本地按设计保留明文；secret:false 的 PASSWORD_PLAIN 在 state 可见（显式 false 生效）。
- 仓库 10 脚本：`client-smoke`、`verify-secret-keep`、`t12-ui`、`run-selftest`、`t17-review`、`t9-review`、`t7-review`、`repro-vars2` exit 0；`routes-smoke`、`t13-f5` 首跑 exit 1——原因是 fixture 4517 在 21:49~21:55 间退出（run 报 `net::ERR_CONNECTION_REFUSED`，非实现缺陷）；重启 `node test/fixture/server.mjs`（pid 28904，4517=200）后两者均 exit 0（`routes-smoke: OK`、`t13-f5: OK`）。日志 `D:\work\.tmp\t27-*.log`。
- 新测试非空转核对：t12-ui.mjs:483-535 断言表头「隐藏」、无 🙈/👁、眼睛按钮含内联 SVG+文字、每个操作格 nowrap、新行 checkbox 默认 false、勾选打码/取消回明文、保存 payload 显式 secret:false/true、提示词 tab 默认加载/保存/重置；t17-review.mjs:118-119 断言磁盘 v3 对象 secret 布尔。

### ③ UI 断言

逻辑渲染（t12-ui，mock React/DOM）已覆盖上列 t26 行为；**真实 DSH 桌面点击未由我执行**（本机无桌面自动化），由 captain 重启后补验。

### ④ findings（全部低危、非阻塞）

- F1（低/文档-实现不一致）：`DESIGN.md:281` 写「POST {reset:true} 或空串恢复默认并**删除自定义文件**」，而 `index.js:182-184` 的 `savePrompt('')` 写 `{"prompt":""}`、`index.js:1203-1205` reset 也调它，prompt.json 不删除（实测复位后文件仍存在且内容为空串）。功能上已恢复默认（isCustom=false）；DESIGN 描述与实现不符。
- F2（低/文档）：`DESIGN.md:277` 写变量存储路径 `C:/Users/lo2/.dsh/dsh-auto-e2e/workspace/variables.json`，实际为 `~/.dsh/dsh-auto-e2e/variables.json`（`index.js:50` STORE_FILE=LOCAL_ROOT/variables.json；同文件 `DESIGN.md:182` 与 state.variables.storePath 均为实际路径）。
- F3（低/提示词内容）：`index.js:66` DEFAULT_PROMPT 写用例列表「按名字排序展示」，实际/需求为按 `createdAt` 倒序（`index.js:599`、`DESIGN.md:260`、用户原始要求）。仅误导模型对列表的认知，不影响运行。
- F4（低/文档）：`DESIGN.md:275` 写操作列「只保 icon … 删除为 X icon」，实现 `client.js:534-542` 为内联 SVG 眼睛+文字「显示/隐藏」、删除为文字「删除」；`test/t12-ui.mjs:493` 也断言眼睛按钮带文字 label。DESIGN 文案过期。
- O1（观察）：`loadPrompt()` 仅被 prompt 路由与 internals 导出消费（`index.js:1200,1205,1212`），当前 index.js/client.js 无 agent.followup 自动编写/修复流程；提示词是本机持久化配置，等待后续 AI 自动修复功能消费。

**verdict：pass（t27 复审 t26，字节 index.js 479D4F09… / client.js 3B382C95… / DESIGN 07336520…）。**

---

## ⑭ t28 复审：变量表隐藏控制收敛为眼睛按钮（t29，2026-12-16）

### ① 复审字节（当前）

- `client.js` = `B7E5DD1223BB0A299B9B25C033F41C663358FC4D0C8D02E082B0169325FA540F`（44006B）
- `index.js` = `BB23614657E05D9CB784939E2A6552677BC498C5F4CD561822B3811D273C4C3F`（59699B）——captain 报告仅在 479D4F09… 上修 t27 F3（DEFAULT_PROMPT 第 66 行「按名字排序展示」→「按 createdAt 倒序展示」）；已核第 66 行现文为 createdAt 倒序、全套回归通过；本地无旧字节副本，未做逐行 diff。
- `DESIGN.md` = `07F4BC00D61959C4CF6621DDD217AC0AA606AB371483D323A4B1A54A3425521B`（30985B）——修 t27 F1/F2/F4 并同步 t28 眼睛单一控件描述（:277 路径、:281 文件保留写 `{"prompt":""}`、:275 无勾选框）。
- `test/t12-ui.mjs` = `CD20F4C63AE587281F630D98ED49CB2FB16BB22686BDC75701B82BB94D4C0973`（38341B）
- `test/routes-smoke.mjs` = `8DBAD6D3…`、`test/t17-review.mjs` = `1804306B…`、`test/verify-secret-keep.mjs` = `53E2B523…`（未变）。

### ② 行为核对（client.js VarsTab 当前字节）

- 非阻塞入口全部无 `data-e2e-var-secret` 复选框、无 monkey/eye emoji；每行（**含 + 新增变量的空行**）恒有 `data-e2e-var-eye`（内联 SVG EyeIcon + 文案 显示/隐藏）+「删除」；表头第三列 `data-e2e-var-ops-head` = 「隐藏」；操作 td `whiteSpace: 'nowrap'`（`client.js:261,498-510`）。
- `secret===true`：VALUE 单元格只渲染掩码 `••••••`（无 input），按钮睁开眼+「显示」，title「显示明文（仅本机）」；`secret===false`：VALUE 为明文 input（placeholder VALUE），按钮带斜杠眼+「隐藏」，title「隐藏（掩码）」（`client.js:487-504`）。
- `toggleSecret`（`client.js:368-381`）：隐藏→显示时仅当 `persisted && key.trim()!=='' && value===''` 才 POST `/api/auto-e2e/reveal` 并写回 value；显示→隐藏只置 `secret:true`、保留已载入 value，再次显示不重取；错误清空；`add()` 默认 `secret:false`（`client.js:330`）；`save` payload 仍 `{key,value,secret: entry.secret===true}`（`client.js:391`）。
- `test/t12-ui.mjs` 断言真实：§4（`285-313`）初次 revealCalls=1、揭示后精确明文只出现一次、再点隐藏不重取且 DOM 无明文、按钮文案切换；§5（`315-322`）新行无 checkbox、有 1 个 eye；§17（`490-537`）全局无 `data-e2e-var-secret`、每行 eye 计数=行数、每操作 td nowrap、普通行点眼→掩码→再点恢复 `plain-ui`、`PASSWORD_PLAIN` 新行默认明文保存 `secret:false` 而 `E2E_PASSWORD` 保持 `secret:true`。

### ③ 命令与输出

12 条全部 exit 0：`node --check index.js`、`node --check client.js`、`client-smoke`、`routes-smoke`、`run-selftest`、`verify-secret-keep`、`t9-review`、`t7-review`、`t12-ui`、`repro-vars2`、`t13-f5`、`t17-review`。

- `routes-smoke` 首轮 exit 1：与 captain 并发跑同一脚本，共享 `D:\work/.dsh-auto-e2e/cases` 的 `zz-dom-blocked.json` 造成 `routes-smoke.mjs:503`「switching back restores the original case list」actual/expected 差一条；单独重跑 exit 0（`routes-smoke: OK`），结束后 cases 仅 homepage 两条。
- 证据输出：`verify-secret-keep` outcome=通过验证；`t12-ui` OK（`plaintextInDomBeforeReveal:false`、`logLines:0`、`revealCalls:1`）；`t17-review` OK；`t13-f5: OK`。日志：`D:\work\.tmp\t29-regress.log`、`D:\work\.tmp\t29-evidence.log`。

### ④ findings（低危、非阻塞）

- F5（低/文档-实现不一致）：`DESIGN.md:184` 仍写「`secret` 由用户行内**勾选**决定（默认按 `KEY` 名正则 `/(PASSWORD|SECRET|TOKEN)/i` 推断）；勾选隐藏后…**取消隐藏**且值为空时自动调 `reveal`」——t28 后已无勾选，新行默认 `secret:false`（`client.js:330`、`t12-ui:524-537`），`DESIGN.md:275` 才是当前准确描述。t27 的 F1/F2/F4 已随 DESIGN 07F4BC00 修复，F3 已随 index BB236146 修复，O1（提示词仅存储、无自动修复流程）仍成立。

**verdict：pass（t29 复审 t28 + t27 文档/提示词修复，字节如上；真实 DSH 桌面点击由 captain 复验）。**

---

## ⑩ expect 点击编辑 + 保存调用模型优化 steps/checks（2026-12-16）

### ⑩1 字节（本轮，dev 态）
- `index.js` = `7F5573996F41A3C6B10128E7BAEC51F87705072DEF1AAA6BC5B752F8A0586EA8`（68763B）
- `client.js` = `2579F87CD93D79BC5C71DBB9BDCA1087200FC7D429EBB084777AB9B144C2823E`（47343B）
- `test/recompile-smoke.mjs` = `69D7FF38548B2396707C2A40BEC201665D36E8ED5B1FF4EB6F13651470CC69A7`

### ⑩2 实现要点
- 新增 `POST /api/auto-e2e/recompile`（loopback 限制）：校验 id/expect 非空且 ≤8000 → 先保存 expect（`pendingRecompile=true`）→ 用插件当前提示词（自定义或默认）+ 本轮 JSON 输出规则，调用 `ctx.llm.stream`（`ctx.agentDefaultModel.currentSelection()` 的 provider/model/reasoningEffort，单轮无工具，120s 超时，AcabortController）→ 解析/校验 `{steps, checks}`（三类 kind、非空、缺 id 补齐、重复 id 加 `_N`）→ 成功写回 steps/checks、`status=未运行`、`pendingRecompile=false`；模型失败（抛错/非法 JSON/finish=error/aborted/无 finish/校验失败）返回 200 `{ok:true, saved:true, recompiled:false, warning}`，expect 已保存、旧 steps/checks 保留、`pendingRecompile=true`。
- 面板详情：`expect` 非编辑态点击/回车进入编辑（textarea + 同一行最右保存按钮）；未保存失焦/ Esc 恢复原值；空值拒存并提示「expect 不能为空」；保存中按钮「优化中…」；成功/失败/warning 提示文案；`readOnly` while saving 防止失焦误取消。
- 测试更新：`routes-smoke`/`repro-vars2`/`t17-review` 路由数 9→10；新增 `recompile-smoke.mjs`（临时 DSH_HOME/DSH_AUTO_E2E_ROOT + 自定义 prompt marker + 假 ctx/llm，覆盖成功/抛错/非法 JSON/finish=error/400/404）。

### ⑩3 命令与输出（2026-12-16 22:40，串行执行）
- `node --check index.js`、`node --check client.js` OK
- `node test/recompile-smoke.mjs` → `recompile-smoke: OK`
- `node test/routes-smoke.mjs` → OK（routes 10 条；case 用例跑通/预期失败）
- `node test/t12-ui.mjs` → `t12-ui(逻辑检查，非真实UI): OK`
- `node test/client-smoke.mjs` → OK
- `node test\repro-vars2.mjs` → `OK t16: ...`（先修了第 15 行路由数 10）
- `node test\t17-review.mjs` → `OK t17: ...`（先修了第 16 行 byPath.size=10）
- `node test\verify-secret-keep.mjs` → OK（evidence…）
- `node test\t9-review.mjs` → OK
- `node test\t7-review.mjs` → OK
- `node test\run-selftest.mjs` → homepage-smoke 通过验证（durationMs≈386ms/4.19s 冷启动等，随环境）
- 说明：测试脚本会改本机 store/用例并恢复；`run-selftest` 后 homepage-smoke 状态为通过验证。

### ⑩4 真实桌面端复验
- 重启 DSH 后打开 Auto E2E → 展开 `homepage-missing-text`：`expect` 点击进入编辑（textarea + 同一行最右「保存」按钮），失焦/Esc 恢复原值（截图 `.tmp/v3.png`、`.tmp/w4.png`、`.tmp/w5.png`）。
- 编辑 expect 并点「保存」：按钮变「优化中…」（`.tmp/v5.png`）；约数秒后真实默认模型调用返回，落盘 `pendingRecompile=false`、`status=未运行`，`steps` 2→3、`checks` 1→2；面板显示绿字「已保存 expect，并已调用模型按提示词优化 steps 与 checks」与新的 steps/checks（`.tmp/v6.png`）。`wait --fn` 为 agent-browser 合法参数（`agent-browser wait --help` 确认）。
- 使用插件默认提示词（`~/.dsh/dsh-auto-e2e/prompt.json` 不存在）。
- 验证后用备份还原 `homepage-missing-text.json`（人为失败样例保持原样），重载 webview 并重新打开面板（`.tmp/v8.png`）。
- 提交：`262f3bf`（已推送 main）。
