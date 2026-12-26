# Multi-Skill Draft Implementation Plan

> 历史实施记录（2026-11-05）：下面的复选框是当时计划的步骤，部分未回填，不代表当前完成度。当前兼容状态、已补改动与剩余限制见 `docs/STATUS-2026-12-23.md`。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 连续点击“使用”把多个不同 Skill 加到当前消息；在目录抽屉逐项安全取消本插件加入且可精确核验的条目。

**Architecture:** 在自包含的 Client module factory 中定义小型纯草稿控制器（该浏览器脚本不支持未经构建的本地 ESM 导入）；通过 Node vm 加载同一份实际 client.js 验证控制器，避免两份逻辑。Session Trigger 订阅输入快照，Drawer 调用控制器。可取消列表只在当前草稿的版本、前缀、命令认领状态符合记录时展示。保留现有目录/分类/翻译结构。

**Tech Stack:** ESM Node 24 node:test、React Client module loader、DSH InputActions、plugin_manager。

---

### Task 1: 草稿追加和取消控制器

**Files:**
- Modify: `D:\code\plugins\skill-catalog\client.js`
- Create: `D:\code\plugins\skill-catalog\test\draft-skills.test.js`

- [x] **Step 1:** 写 node:test，以 `vm.runInNewContext` 载入真实 `client.js`，取 module factory 返回的 `__testDraftController`（仅测试 Harness 通过自定义 require 注入，生产不暴露全局）。actions fake 的 `captureInsertion()` 返回当前 `draftRev`，`insertText(text,{start,end,draftRev})` 检查版本、替换文本、累加版本。覆盖先后两个 Skill、同名不叠加、中间取消保留正文、外部编辑/版本变化/claim 时不修改、发送清空记录、Session 不串写和插入失败不更新记录。
- [x] **Step 2:** 执行 `node --test test/draft-skills.test.js`，确认 FAIL：工厂尚未提供控制器。
- [x] **Step 3:** 在 `client.js` 工厂内实现 `createDraftSkillController()` 返回 `{add(sessionId,name,input,actions),remove(sessionId,name,input,actions),selected(sessionId,input),clear(sessionId)}`；`input` 为 `{draft,draftRev,claim?}`，记录按 Session 维护。`add` 验证名称、输入快照版本和既有前缀、同名去重后 `insertText('/name ',{...captureInsertion(),start:0,end:0})`；`remove` 验证前缀且无 claimed command，再计算目标 `[start,end)`，`insertText('',{...captureInsertion(),start,end})`；仅成功更新记录。任何外部修改让原记录失去取消资格，后续仍可重新追加新前缀。仅测试 Harness 需要观测控制器时提供测试钩子，正常动态加载不额外导出。
- [x] **Step 4:** 再跑单文件测试，确认 PASS。

### Task 2: UI 订阅和取消按钮

**Files:**
- Modify: `D:\code\plugins\skill-catalog\client.js:60-66,74-90,151-175,185-230`
- Test: `D:\code\plugins\skill-catalog\test\draft-skills.test.js`

- [x] **Step 1:** 写失败的契约测试（读取 client.js 文本或可注入入口）核实 Header Trigger 使用 `useInput` 同会话读取 `draft`/`draftRev`/`claim`，Drawer 有逐个取消，连续使用不再调用 `lastInsertion` 阻挡；执行单文件测试确认 FAIL。
- [x] **Step 2:** Client module factory 内嵌同一份受测控制器，无未经构建的本地导入。Trigger 订阅 `useInput` 并携带当前快照；Drawer 调用 `add/remove/selected`，在结果上方渲染可确认的已选清单和逐项「取消」。记录再绑定 `inputActions` 身份防同 Session shell 重建误认。被拒绝不碰草稿、不全量 setDraft。
- [x] **Step 3:** 执行 `node --test test/*.test.js`、`node --check client.js`；补充断言注入的 revision 和 Session 只用当前输入快照，所有测试通过。

### Task 3: 文档、安装、验收

**Files:**
- Modify: `D:\code\plugins\skill-catalog\README.md:8-13`

- [x] **Step 1:** 文档写明连续追加、抽屉取消及版本不匹配时手动删除；更新本地测试数字。运行所有 Node 测试和语法、manifest 清单检查，确认 0 failure（2026-11-06：42/42，语法及 manifest 通过）。
- [x] **Step 2:** 经插件管理器先 `remove_bundle` 现有 `@local/skill-catalog`，再 `install_bundle` `link:D:\code\plugins\skill-catalog`，两次都使用本次获准 `https://registry.npmjs.org/`；若 remove 失败不做安装或 profile 手改。确认 `application:applied` 和 Client Slot `conversation.session.header.utilities`/`shell.overlay` active（2026-11-06 已确认）。
- [ ] **Step 3:** 请 Desktop 用户在未发送的草稿中选择 A 再 B、取消 A、检查 B 和正文保留；任何未经实际点击验证的 UI 限制如实报告。没有 Git 仓库，不能执行 commit。
