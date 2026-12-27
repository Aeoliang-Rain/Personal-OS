# 申请投递追踪 · 独立模块

[模型首页](../README.md) · [领域与存储结构（UML 类图）](domain.puml) · [交互与隔离持久化时序](flow.mmd)

[applicationTracker](../../../modules/application-tracker/manifest.ts) 是自包含的 `StandaloneModule`（模块 ID：`application-tracker`），通过 [module-registry](../../../application/module-registry.ts) 的 `standaloneModules` 接入宿主，不修改 SQLite 架构，也不新增 IPC 通道。登记入口包括页面 `application-tracker.page`、导航 `application-tracker.nav`、首页卡片 `application-tracker.card`，以及向对话草稿注入纯文本摘要的 `context.readSummary`。

## 数据流、隔离存储与异常降级

```mermaid
flowchart TD
    U["用户操作 · 申请页或首页卡片"] --> P["ApplicationTrackerPage / ApplicationTrackerCard"]
    P -->|"useSyncExternalStore 订阅"| S["applicationTrackerStore"]
    S -->|"纯校验与统计"| M["model.ts · shanghaiClock 北京公历"]
    S -->|"隔离键 qishi-standalone-application-tracker-v1"| L["浏览器 localStorage"]
    L -->|"损坏 JSON"| C["corrupt 状态 · 保留 rawBackup 且禁止自动覆盖"]
    L -->|"QuotaExceededError"| Q["拒绝写入 · 保留原状态并提示清理或导出"]
    L -->|"SSR / SecurityError"| N["storage-unavailable · 内存会话降级"]
    L -->|"同源跨标签 storage 事件"| S
    M -->|"无内部编号 / 无本地路径"| R["Markdown 报告与 AI 对话摘要"]
```

## 入口与职责划分

| 入口或文件 | 职责与约束 |
| --- | --- |
| [manifest.ts](../../../modules/application-tracker/manifest.ts) | 纯 TypeScript 声明（无 JSX、无 CSS 导入），登记 `application-tracker`、`application-tracker.page`、`application-tracker.nav`、`application-tracker.card` 及 `context.readSummary`，页面与卡片均为动态懒加载 |
| [model.ts](../../../modules/application-tracker/model.ts) | 纯领域层，最多 200 条记录、单条最多 15 项纯文本材料清单，基于 [clock.ts](../../../shared/time/clock.ts) 计算北京时间公历倒计时与零 `NaN` 转化漏斗，严格校验导入 JSON 并生成无 ID、无本地路径的 Markdown 与 AI 摘要 |
| [store.ts](../../../modules/application-tracker/store.ts) | 隔离存储层，维护 `useSyncExternalStore` 所需的引用稳定快照；损坏数据保留 `rawBackup` 并阻断普通写入直至用户显式导入或二次确认清空；末次退订自动移除 `storage` 事件监听 |
| [ApplicationTrackerPage.tsx](../../../modules/application-tracker/ApplicationTrackerPage.tsx) | 完整增删改查、快捷推进阶段、行内 `<progress>` 清单切换、分类/阶段/关键词筛选、二次确认删除与清空、只读 `<textarea readOnly>` 报告复制回退、校验预览后再确认覆盖的 JSON 导入 |
| [ApplicationTrackerCard.tsx](../../../modules/application-tracker/ApplicationTrackerCard.tsx) | 首页摘要卡片，展示活跃申请数、整体材料完成度、投递转化漏斗与最近截止/面试倒计时 |
| [styles.css](../../../modules/application-tracker/styles.css) | 仅引用 `var(--color-*)` 语义主题令牌，仅在 UI `.tsx` 组件中导入 |

## 失败分支与保护机制

1. **损坏备份保护**：读取到无法通过 `parseApplicationTrackerImport` 的字符串时进入 `corrupt` 状态，不调用 `setItem` 或 `removeItem`，在页面展示只读 `rawBackup`，仅允许用户校验导入有效 JSON 或二次确认后清空。
2. **存储配额与权限降级**：跨 Realm 识别 `QuotaExceededError`（不依赖 `instanceof DOMException`），配额满时保留已提交记录并提示错误；SSR 或 `SecurityError` 场景降级为 `storage-unavailable` 内存会话模式。
3. **纯文本隐私边界**：所有记录字段、材料清单和备注拒绝本地磁盘路径，Markdown 报告与 AI 摘要不输出记录编号与本地路径。

## 验证入口

运行 `node --test desktop/verify-application-tracker.cjs desktop/verify-module-host.cjs` 与 `node desktop/verify-models.cjs` 验证 [领域、存储降级、清单契约与 SSR 回归](../../../desktop/verify-application-tracker.cjs)。
