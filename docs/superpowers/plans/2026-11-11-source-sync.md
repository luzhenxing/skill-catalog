# Skill 来源同步 Implementation Plan

> 历史实施记录（2026-11-11）：下面的复选框是当时计划的步骤，部分未回填，不代表当前完成度。当前兼容状态、已补改动与剩余限制见 `docs/STATUS-2026-12-23.md`。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 当前会话抽屉在刷新前提供显式来源同步，把 GitHub 同名候选长期保存而不误标自建/第三方。

**Architecture:** Host 重新查询当前会话 Skill 并批量进行限额 GitHub 仓库搜索，严格验收 canonical 链接；一个独立来源模块管理验证、官方 API、共享持久存储。UI 只显示候选和状态，原有验证过的 provenance 与手工分类不变。

**Tech Stack:** DSH Host Cordis service/webServer，Node.js ESM node:test，React Client 插槽，GitHub REST。

---

### Task 1: 搜索数据和安全存储
**Files:** Create `D:\code\plugins\skill-catalog\source-sync.js`, `D:\code\plugins\skill-catalog\test\source-sync.test.js`; Modify `D:\code\plugins\skill-catalog\package.json`.
- [ ] Step 1: 写 failing tests：只接收 GitHub 官方仓库规范 URL，输入同名/无结果/限流时状态分别 candidate/not-found/rate-limited，测试输入 query 只含 skill.name；identity key 由 provider/source/path/name 编码。
- [ ] Step 2: `node --test test\source-sync.test.js`，确认失败是缺失实现。
- [ ] Step 3: 实现 `searchCandidate(name,{fetch,signal})`，GitHub `/search/repositories?q=...&per_page=...`，在 response URL/JSON 校验 repo.full_name 和 html_url，timeout 与 redirect:error，少量候选；实现 `readSourceRecord(skill)`/`writeSourceRecord(skill,record)` 使用 DSH_HOME 的插件专属目录，文件名 identity sha256，不存正文，写入先同目录临时文件再 rename，文件大小与 schema 限制。
- [ ] Step 4: 运行独立测试、加恶意 URL/输入/损坏 JSON/并发案例，确认 green；将 source-sync.js 加入 package files。

### Task 2: Host API
**Files:** Modify `D:\code\plugins\skill-catalog\index.js`, `D:\code\plugins\skill-catalog\test\host.test.js`.
- [ ] Step 1: 写 failing tests：GET 附带 persisted search 且分类不变；POST owner-only、无授权不触发搜索，限定当前 Session、每轮最多 10 个未确认且未有新鲜缓存，错误部分返回，重复请求不会重复计数。
- [ ] Step 2: 运行 host test，确认 expected failure。
- [ ] Step 3: `readCatalog()` 增 `sourceSearch` 只读存储；新 `POST /skill-catalog/api/sync` route 复用 `ctx.connection.admit(req)` owner 认证、通过请求来源校验、会话重新查询；逐个搜索与保存，累积局部状态。不给 Client 原始安装记录或绝对路径。
- [ ] Step 4: host test green，重跑全量 test。

### Task 3: Client UI 与说明
**Files:** Modify `D:\code\plugins\skill-catalog\client.js`, `D:\code\plugins\skill-catalog\README.md`, `D:\code\plugins\skill-catalog\test\client-sync.test.js`.
- [ ] Step 1: 写 failing UI pure-state test 或 VM test：点击才 POST，loading 禁重入，session 改变不显示旧结果，分类仍为 unconfirmed。
- [ ] Step 2: 添加「同步来源」位于「刷新」前，显示进度和局部失败；候选 URL 用安全 https GitHub 链接、`target=_blank rel=noopener noreferrer`，标记「同名候选，未验证出处」；切换语言提供英文本；追加贴近现有 theme token 的布局。
- [ ] Step 3: 执行 VM test、全量 Node tests/语法/manifest check，更新 README 说明如何使用和保存位置。

### Task 4: 安装与实际检查
- [ ] Step 1: 通过 plugin_manager 更新 Desktop 当前 profile；通过支持的 DSH profile installer 更新现有 web profile（官方 npm registry，保留供应链校验，不手改 profile）。
- [ ] Step 2: 检查 live Slot 和认证 Web GUI：按钮位置、点击返回候选/空/限流、重新打开仍保留，既有多 Skill 交互无回归。Desktop 实机未能控制时报告 Web 实证与 Desktop 未验边界。
- [ ] Step 3: 删除本次带 token 的临时日志，关闭受管理服务并收集 job；写清网络失败/搜索证据强度。

仓库非 Git repo，无法生成提交；按步骤保存文件并做独立检查。
