# 阅读进度 · 学术文献与阅读进度追踪器

[模型首页](../README.md) · [领域与存储结构（UML 类图）](domain.puml) · [读取、提交与跨标签同步时序](flow.mmd)

[readingLog](../../../modules/reading-log/manifest.ts) 是自包含的 `StandaloneModule`（`contractVersion: 1`，`requires: []`，`optional: []`），注册于 [模块注册表](../../../application/module-registry.ts) 的 `standaloneModules`：

- 模块标识：`reading-log`
- 主页面入口：`reading-log.page`（按需懒加载 [ReadingLogPage](../../../modules/reading-log/ReadingLogPage.tsx)）
- 侧栏导航：`reading-log.nav` → `reading-log.page`
- 首页卡片：`reading-log.card`（按需懒加载 [ReadingLogCard](../../../modules/reading-log/ReadingLogCard.tsx)）
- 对话上下文摘要：`context`（「引用阅读进度摘要」），调用 [formatReadingLogAiSummary](../../../modules/reading-log/model.ts) 将不含内部 ID 与本机路径的摘要写入可编辑对话草稿，由用户决定是否发送。

## 数据流与故障保护

```mermaid
flowchart TD
    U["用户操作 · ReadingLogPage"] --> M["纯领域校验 · model.ts"]
    M -->|"校验失败"| E["保留表单草稿并提示错误"]
    M -->|"校验通过"| S["隔离存储 · store.ts"]
    S -->|"localStorage · qishi-standalone-reading-log-v1"| L["浏览器本地存储"]
    S -->|"损坏 JSON / 架构错误"| C["corrupt 只读态 · 保留 rawBackup 不覆盖"]
    S -->|"QuotaExceededError / SecurityError"| F["保持快照一致并提示存储异常"]
    L -->|"storage 事件 · 最终退订时卸载"| S
    S -->|"useSyncExternalStore 引用稳定快照"| P["ReadingLogPage · 列表与分析"]
    S -->|"useSyncExternalStore 引用稳定快照"| D["ReadingLogCard · 首页卡片"]
    S -->|"按需读取"| A["context.readSummary · 对话草稿"]
```

## 领域规则与约束

- **日期与节奏计算**：[model.ts](../../../modules/reading-log/model.ts) 复用 [上海日历时钟](../../../shared/time/clock.ts) 获取北京时间当日，所有日期校验采用严格 UTC 公历往返校验（拒绝 `2026-02-29`、`2026-02-31` 等不存在日期），天数差值采用纯 UTC 日序号相减避免夏令时漂移。
- **确定性指标**：进度百分比钳位在 `[0, 100]`，剩余量非负；`daysLeft > 0` 时每日所需节奏为 `Math.ceil(remaining / daysLeft)`，`daysLeft === 0` 时等于剩余量，`daysLeft < 0` 或无截止日返回 `null`；近 7 日滚动速率统计 `[today - 6d, today]` 闭区间内的推进日志，所有指标零 `NaN` / `Infinity`。
- **边界与确认**：最多 100 条阅读条目，单条目最多 500 条推进日志。删除条目与清空全部均采用二步确认；版本化 JSON 导入先经 `parseReadingLogImport` 完整校验并展示预览，用户显式确认后才替换存储。
- **隔离持久化与降级**：[store.ts](../../../modules/reading-log/store.ts) 仅读写独立键 `qishi-standalone-reading-log-v1`，不触碰主进程 SQLite 或 IPC。SSR 与 `SecurityError` 自动降级为内存模式；跨领域 `QuotaExceededError` 保留上一份有效快照；Markdown 报告与 AI 摘要均剥离内部 ID 与本机路径，并提供 `<textarea readOnly>` 剪贴板降级。

## 验证入口

运行 [verify-reading-log.cjs](../../../desktop/verify-reading-log.cjs) 与 [verify-module-host.cjs](../../../desktop/verify-module-host.cjs) 覆盖日期/节奏/速率/零 `NaN` 数学、100 条上限与 JSON 校验、SSR/`SecurityError`/跨领域 `QuotaExceededError`/非破坏性损坏恢复、跨标签监听清理、清单纯度、语义令牌审计及 `react-dom/server` 渲染。架构一致性由 [verify-models.cjs](../../../desktop/verify-models.cjs) 与 `pnpm module:check` 校验。
