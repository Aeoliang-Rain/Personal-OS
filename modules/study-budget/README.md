# 学习预算簿（`study-budget`）

学生月度生活费与学习支出预算簿自包含扩展模块（`StandaloneModule`）。全程运行在浏览器/渲染器侧，不依赖银行接口或外部凭据，不修改桌面 SQLite 数据库结构与 IPC 通道，也不引入新的历史依赖白名单边。

## 职责与边界

- **纯领域模型**（[model.ts](model.ts)）：内部全程使用整数分（`fen`，例如 `1250` = `¥12.50`）运算，消除 IEEE-754 浮点漂移；通过 `shared/time/clock.ts` 的 `shanghaiClock` 统一按北京时间计算月份、闰年与当月天数；涵盖 6 大校园分类（`餐饮`、`教材与学习`、`考试与报名`、`交通出行`、`日用生活`、`其他`）、最多 1,000 条支出记录、仅在用户手动点击后入账的常用固定支出模板、零 `NaN`/`Infinity` 的月度汇总与消耗预测、版本化 JSON 导出/导入校验，以及不含内部 ID 与路径的 Markdown 报告与 AI 对话摘要。
- **隔离存储**（[store.ts](store.ts)）：独立持久化在 `localStorage` 键 `qishi-standalone-study-budget-v1`。兼容 SSR、`SecurityError` 降级会话内存、跨 realm `QuotaExceededError` 无损保留原快照、损坏数据无损保护态（保留 `rawBackup` 并阻断普通写操作直到用户二次确认清空或导入有效备份）、引用稳定的 `getState()` 以及随首/末位订阅自动挂载和清理的跨标签 `storage` 监听。
- **页面与首页卡片**（[StudyBudgetPage.tsx](StudyBudgetPage.tsx)、[StudyBudgetCard.tsx](StudyBudgetCard.tsx)、[styles.css](styles.css)）：仅在 UI 组件中引入样式，全部使用 `lib/theme/themes.css` 的语义 `var(--color-*)` 令牌。
- **模块声明与公开入口**（[manifest.ts](manifest.ts)、[index.ts](index.ts)）：纯 TypeScript，零 JSX、零 CSS 导入，在 [application/module-registry.ts](../../application/module-registry.ts) 的 `standaloneModules` 中注册 `studyBudget`。

## 验证命令

```sh
node --test desktop/verify-study-budget.cjs desktop/verify-module-host.cjs
node desktop/verify-models.cjs
pnpm module:dashboard:test
pnpm module:check
pnpm typecheck
pnpm desktop:renderer
```

架构模型与时序说明见 [docs/models/study-budget/README.md](../../docs/models/study-budget/README.md)。
