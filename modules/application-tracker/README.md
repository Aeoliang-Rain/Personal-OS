# ApplicationTracker（申请投递追踪）

自包含 `StandaloneModule`，用于追踪学生视角的实习、科研进组、奖学金、竞赛与深造申请进度，仅保存纯文本元信息，不采集凭据、账号或本地磁盘路径，不修改 SQLite 架构，也不新增 IPC 通道。

## 运行与验证

- 预览：在仓库根目录运行 `pnpm module:preview`，选择 `application-tracker` 或切换 `dashboard` 查看首页卡片。
- 验证：
  - `node --test desktop/verify-application-tracker.cjs desktop/verify-module-host.cjs`
  - `node desktop/verify-models.cjs`
  - `pnpm module:check`
  - `pnpm typecheck`

## 模块组成

- `model.ts`：纯领域模型（无 DOM、CSS、Node 或旧模型依赖），提供 200 条记录上限与单条 15 项纯文本材料清单校验、基于 `shared/time/clock` 的北京时间公历倒计时、`summarizeApplications` 阶段统计与零 `NaN` 转化漏斗、版本化 JSON 导出/解析以及无内部编号/无本地路径的 Markdown 与 AI 摘要格式化。
- `store.ts`：隔离本地存储（键名 `qishi-standalone-application-tracker-v1`），兼容 SSR、`SecurityError`、跨 Realm `QuotaExceededError`，损坏数据采用非破坏性 `corrupt` 降级并保留 `rawBackup`，通过 `useSyncExternalStore` 所需引用稳定快照与末次退订自动清理的跨标签 `storage` 同步维护状态。
- `ApplicationTrackerPage.tsx`、`ApplicationTrackerCard.tsx`、`styles.css`：完整增删改查、快捷推进阶段、行内 `<progress>` 清单勾选、分类/阶段/关键词筛选、二次确认删除与清空、带只读 `<textarea readOnly>` 剪贴板回退的 Markdown 报告、校验预览后再覆盖的 JSON 导入，以及响应式 Dashboard 卡片。样式仅使用语义 `var(--color-*)` 主题令牌。
- `manifest.ts`：纯 TypeScript 清单，登记 `application-tracker`、`application-tracker.page`、`application-tracker.nav`、`application-tracker.card` 及 `context.readSummary`，采用动态懒加载接入 `application/module-registry.ts`。
