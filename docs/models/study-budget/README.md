# 学习预算 · 月度生活费与学习支出预算簿

[模型首页](../README.md) · [领域与存储结构（UML 类图）](domain.puml) · [记账、模板入账、恢复与跨标签同步时序](flow.mmd)

[studyBudget](../../../modules/study-budget/manifest.ts) 是注册在 [module-registry](../../../application/module-registry.ts) `standaloneModules` 中的自包含 `StandaloneModule`。它声明模块 ID `study-budget`、页面 `study-budget.page`、导航 `study-budget.nav`、首页卡片 `study-budget.card` 及对话摘要上下文 `引用学习预算摘要`，全程在浏览器侧以整数分运算运行，不接入任何银行凭据，也不修改主数据库与桌面 IPC。

## 数据流与状态边界

```mermaid
flowchart TD
    U["用户操作（页面或首页卡片）"] --> P["StudyBudgetPage / StudyBudgetCard"]
    P -->|"useSyncExternalStore 订阅"| S["studyBudgetStore（qishi-standalone-study-budget-v1）"]
    S -->|"纯函数整数分校验与汇总"| M["model.ts（整数分 / 北京月份 / 消耗速率 / 导入校验）"]
    M --> C["shared/time/clock.ts · shanghaiClock"]
    S -->|"读写隔离键"| L["Browser localStorage（独立键）"]
    L -->|"损坏 JSON / Schema 异常"| R["corrupt 保护态（保留 rawBackup，阻断普通写入）"]
    S -->|"跨标签 storage 事件"| P
    S -->|"readStudyBudgetSummary"| A["AI 对话草稿（用户确认后发送）"]
```

## 入口与职责

| 注册入口 | 类型 | 实现与行为 |
| --- | --- | --- |
| `study-budget` | `StandaloneModule` | [manifest.ts](../../../modules/study-budget/manifest.ts)，`standalone: true`、`contractVersion: 1`、无强依赖与可选依赖 |
| `study-budget.page` | 页面 | 动态加载 [StudyBudgetPage.tsx](../../../modules/study-budget/StudyBudgetPage.tsx)，提供月份切换、6 分类预算包进度条、支出增删改（二次确认删除）、手动点击式固定模板、分类筛选、Markdown 月报及 JSON 校验预览导入 |
| `study-budget.nav` | 导航 | 指向 `study-budget.page`，由宿主侧边栏自动渲染为「预算」入口 |
| `study-budget.card` | Dashboard 卡片 | 动态加载 [StudyBudgetCard.tsx](../../../modules/study-budget/StudyBudgetCard.tsx)，通过 `useSyncExternalStore` 实时展示当月已支出、剩余预算、剩余天数日均安全可用额度及超支提醒 |
| `context.readSummary` | 对话摘要 | 调用 [store.ts](../../../modules/study-budget/store.ts) 中的 `readStudyBudgetSummary`，将无内部 ID、无路径的月度预算摘要填入可编辑对话草稿，由用户决定是否发送 |

## 领域规则与失败分支

1. **整数分运算与北京时间月历**：[model.ts](../../../modules/study-budget/model.ts) 内所有金额均以安全整数分（`fen`）存储和运算，经由 `parseAmountToCents` 与 `formatCents` 往返转换，彻底消除 `0.1 + 0.2` 类浮点误差。日期与月份通过 `shanghaiClock` 统一取北京时间，精准区分闰年二月（`2024-02` 29 天）与平年二月（`2026-02` 28 天）。当总预算为 `0`、分类预算为 `0` 或未来月份已过天数为 `0` 时，均安全返回有限整数并标记 `unbudgeted`，杜绝 `NaN` 与 `Infinity`。
2. **记录上限与显式点击模板**：支出记录上限 `MAX_EXPENSES = 1000`，固定模板上限 `MAX_TEMPLATES = 50`，月度计划上限 `MAX_MONTHLY_PLANS = 120`。固定支出模板仅在用户显式点击「记入本月」或「填入表单」后入账（并将超出当月天数的默认日如 31 日夹紧至当月最后一天），加载、切换月份或读取汇总绝不自动生成支出。
3. **存储降级与无损恢复**：[store.ts](../../../modules/study-budget/store.ts) 隔离使用 `qishi-standalone-study-budget-v1`。SSR 或 `SecurityError` 时自动降级为内存会话态；写入遇跨 realm `QuotaExceededError` 时原子保留原快照并返回错误提示；读取遇损坏 JSON 或非法结构时进入 `status: 'corrupt'` 并完整保留 `rawBackup`，阻断普通写操作直至用户二次确认清空或导入有效 JSON 备份。
4. **跨标签同步与订阅清理**：仅在首位订阅者注册时挂载 `storage` 监听，无关存储键事件直接忽略；最后一位订阅者取消订阅时立即调用 `removeEventListener` 释放监听。

## 验证入口

运行 `node --test desktop/verify-study-budget.cjs desktop/verify-module-host.cjs` 查看 [学习预算领域、存储、注册契约与 SSR 验证](../../../desktop/verify-study-budget.cjs)，运行 `node desktop/verify-models.cjs` 验证模型索引与 manifest 入口一致性。公开导出说明见 [模块 README](../../../modules/study-budget/README.md)。
