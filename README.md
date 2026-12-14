# dsh-auto-e2e

DeepSeek Harness 插件：给 agent 装上一条**确定性 E2E 闭环**。

```
开发完 → 写用例 → 批量跑（零 token） → 失败才叫模型诊断 → 修复 → 回归 → 沉淀
```

## 它解决什么

- agent 改完代码无法自证「真的能跑」，只能靠读代码或手写 Playwright。
- agent-browser 每条命令都是一次进程 + 模型往返，编译/回归慢到不可接受。
- 修过的 bug 没有回归网，下次改动容易复发。

插件把 E2E 变成插件内的一等公民：用例列表（按创建时间倒序）、单条 Run、Run All、失败诊断与一键交给会话里的 agent 修。

## 性能

- 编译后的用例是 **agent-browser token 数组**，整批经 stdin JSON 一次传给 `agent-browser batch --json`：一次进程启动跑完整条用例（项目内置三段用例：4 条命令/923ms、16 条/1165ms、66 条/3119ms）。
- **只有在用例失败时**才把失败原因交回会话让模型分析；跑绿零模型调用。
- 尚未用真实业务链做基准，`100x` 不承诺数字，只承诺「不把 LLM 放进执行路径」。

## 安装

插件以 local bundle 方式安装（`plugin_manager install_bundle`），宿主需 DSH 支持 `cordis.patch.yml` 的 client 入口。安装后左侧边栏出现 **Auto E2E**，主区域打开用例面板。

## 结构

- `index.js` — host：用例存储、执行编排、失败通知、REST 路由、agent 上下文注入
- `client.js` — web 面板：用例列表 / 详情 / 运行控制 / 环境变量
- `cordis.patch.yml` — 插件补丁（client 入口 + 图标）
- `test/` — 自测脚本（client-smoke、routes-smoke、run-selftest、t7/t9/t12 复审、verify-secret-keep、ui-real）
- `DESIGN.md` / `FACTS.md` / `VERIFY.md` — 设计决策、实测事实、验收证据

## 状态

核心闭环（用例编译、batch 执行、失败诊断、变量注入与打码、按时间倒序列表、单条/全局 Run）已实现并有脚本证据；**Web 面板的浏览器内交互验证尚未完成**（需要重启 DSH 加载新前端 bundle 并登录），详见 `VERIFY.md`。
