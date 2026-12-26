# skill-catalog

给 DeepSeek Harness（DSH）会话标题栏添加 Skills 入口的本地插件。右侧抽屉按当前会话的 Agent 作用域和工作目录列出可用 Skill，支持中文 / English 摘要、搜索筛选、来源分类、手动来源标记、草稿调用，以及按需用当前会话模型补完中文说明。

目标环境：DSH `0.3.0-rc.5`（Windows 实测）；已兼容当前 Web 的 owner 认证与旧版 connection 认证回退。当前状态与验证详见 [STATUS-2026-12-24](docs/STATUS-2026-12-24.md)。

## 当前功能

- **当前会话目录**：由 Host 读取当前 Session 与工作目录，不在浏览器自行猜测 Skill 路径；显示来源范围、简介、展开说明和正文。
- **双语展示**：按「名称 + 当前原描述」严格匹配已维护的中文条目。匹配成功时显示中文短简介 / 展开说明；English 显示 Skill 原文。中文条目缺失或原文已变化时保留原文并标明缺失，不伪造翻译。
- **搜索与筛选**：按名称、用途、来源、路径搜索；来源支持全部 / 我创建的 / 第三方安装 / DSH 内置 / 来源未确认。
- **安全使用**：对本插件刚加入且仍能核验的 `/<skill-name> ` 逐项取消；用户手工修改、发送或命令被认领后，拒绝取消并提示手动编辑。不操作编辑器 DOM，也不自动发送消息。
- **补完说明**：检测缺失或原描述变化的条目，调用当前会话模型（没有时回退全局默认模型）阅读 Skill 自身资料，生成并校验中文短简介与详细说明，按 5 条一批原子写回 `curated-summaries.json`。动画期间显示进度，可停止；同名原文冲突的条目跳过；已有且仍匹配的说明不重写。
- **来源自动核验**：详细状态见下节。

## 来源分类规则

1. `source === 'bundled'` 的 Skill 固定显示 **DSH 内置**。
2. 其余条目读取本机 skills CLI 的 lock v3 安装记录（仅支持 `github` 与 `well-known`），并要求规范路径及目录哈希匹配：
   - `github`：使用 Git 目录树 SHA1 核验；
   - `well-known`：使用目录中文件的 `sha256:<hex>` 内容摘要核验。
3. 安装记录、来源和路径匹配但当前目录哈希与安装时不一致，仍显示第三方安装来源及安装时间，并额外标明「目录与安装时不一致（已修改）」，不会声称与安装时完全相同。
4. 无法核验、未记录或不受支持的安装方式显示 **来源未确认**。本版本已移除 GitHub 同名仓库候选同步，不再通过猜测名字推断出处。
5. 用户可在每个条目上用下拉手动设置「我创建的」「第三方安装」或恢复「使用自动分类」。手动标记覆盖自动结果并显示「已手动标记来源分类」，清除后立即回到自动证据。

### 手动标记的保存位置

标记由 Host 保存在本机数据目录：

- 设置了 `DSH_HOME`：`DSH_HOME/storages/skill-catalog/marks.json`
- 否则：`~/.dsh/storages/skill-catalog/marks.json`

文件格式为 `{"version":1,"marks":{"<身份键>":"self|third-party"}}`。身份键由 Skill provider、来源、规范路径和名称组成。写入使用串行队列、临时文件、`fsync` 和原子替换；拒绝符号链接、非普通文件、格式错误以及超过 1 MiB / 2000 条的文件。读取失败时回退为空标记，不影响目录展示。手动标记仅对当前会话目录中存在的非内置 Skill 生效，不跨不同 `DSH_HOME` 或账号同步。

## 路由与权限

插件通过 `@local/skill-catalog` 安装，Host 入口为 `index.js`，Client 入口为 `./client`。当前路由：

| 路由 | 用途与限制 |
| --- | --- |
| `GET /skill-catalog/api` | 读取当前会话目录或单个 Skill 详情；仅 DSH owner。 |
| `POST /skill-catalog/api/marks` | 修改手动来源标记，正文不携带标记；仅 DSH owner，且必须带 `x-skill-catalog-request: mark`。只接受当前目录中的非内置 Skill，非法或过期身份返回 400 / 404。 |
| `POST /skill-catalog/api/summaries` | 按需补完说明；仅 DSH owner，且必须带 `x-skill-catalog-request: summarize`。写回前重新读取当前会话与说明，只保留仍缺失或原描述变化的条目。 |

认证优先使用当前 DSH WebServer 已认证并传入的 peer；在旧版 Host 中回退到 `ctx.connection.admit(req)`。错误响应均为有界 JSON，不向浏览器传递模型密钥或内部堆栈。`summarize` 路由需要插件目录写权限；模型调用会消耗会话额度。

## 安装与检查

```powershell
# 在目标 DSH profile 中通过 plugin manager 安装本地路径：
# link:D:\code\plugins\skill-catalog
cd D:\code\plugins\skill-catalog
npm test
npm run check
```

`npm test` 当前 **83 项全部通过**；`npm run check` 检查 `index.js`、`catalog-core.js`、`mark-store.js`、`client.js`、`bilingual.js`、`summary-completion.js` 的语法。Host 入口改动后需要停用再启用该 bundle（或重启 DSH）重新加载；Client 改动在开发监听可用时热更新，否则同样需要重载。

本轮真实桌面 DSH `0.3.0-rc.5` 已验证：71 个 Skill 的中文 / English 展示与展开、25 个可核验 well-known 安装目录匹配、已修改提示、手动标记保存 / 刷新保留 / 恢复自动、以及 1 条缺失说明的真实模型补完与写回后备份恢复。提示：测试期间为 `archify` 临时制造的缺失已恢复，没有保留测试标记或生成内容。

## 已知边界

- **原生蓝色 Skill 标签内的 × 未实现**：DSH 当前没有稳定的标签内部扩展点。只能取消本插件加入且仍可核验的草稿项目；不替换整份草稿。
- **“我创建的”没有自动判定**：没有可靠的作者签名，未通过 skills CLI 记录的 Skill 需要手动标记。
- **中文说明需要维护**：随插件维护的条目精确绑定原描述。新安装或更新描述的 Skill 会显示原文并提示缺失，可点击「补完说明」生成；同名原文歧义会被跳过，避免写错条目。生成说明的真实模型端到端仅点击验证过 1 条缺失项；多批、失败、中止、并发和冲突路径由自动化测试覆盖。
- **没有真实发送调用消息**：自动化只验证了草稿文本与取消逻辑，未真正发送含 `/skill` 的消息让模型执行。
- **旧版缓存**：旧版 GitHub 候选同步可能在 `~/.dsh/storages/skill-catalog/source-sync/` 留有缓存文件；当前版本已删除该同步功能，不再读取或写入该目录，可手动清理。

## 文档

- [当前状态与遗留说明（2026-12-24）](docs/STATUS-2026-12-24.md)
- [上一轮兼容性与优化记录（2026-12-23，历史）](docs/STATUS-2026-12-23.md)
- `docs/superpowers/`：更早的设计与计划记录；计划复选框已滞后，当前行为以本 README 与最新状态文档为准。
