# HabitTracker（每日习惯与连续打卡）

独立自包含的 `StandaloneModule`，提供每日习惯管理、今日/昨日打卡、连续打卡与完成率统计、28 日热力图、Markdown 报告导出、JSON 校验导入，以及首页 Dashboard 概览卡片和 AI 对话摘要引用。

## 独立预览

在仓库根目录运行 `pnpm module:preview`：

- 打开 `http://127.0.0.1:5186/?module=habit-tracker` 查看完整管理页面。
- 打开 `http://127.0.0.1:5186/?module=dashboard` 查看首页卡片联动（卡片通过 `useSyncExternalStore` 订阅本地存储，卸载时自动清理监听）。

## 文件职责

- `model.ts`：纯领域模型与北京时间日期计算（复用 `shared/time/clock.ts`），含习惯增改删归档、今日/昨日打卡与未来日期拒绝、跨闰年/跨月/跨年连续天数及 7 日/28 日/自然周统计、严格输入与快照校验、Markdown 与 AI 摘要生成。不引入 CSS、React 或 Node。
- `store.ts`：独立浏览器存储适配器，固定使用隔离键 `qishi-standalone-habit-tracker-v1`。兼容 SSR、`SecurityError`、跨 realm `QuotaExceededError`；遇到损坏 JSON 时进入 `corrupt` 只读保护态并保留原始字符串，不自动覆写；支持跨标签 `storage` 同步并在最后一位订阅者取消订阅时移除事件监听。
- `HabitTrackerPage.tsx`：完整管理页（新增/编辑/归档/二次确认删除、今日打卡与昨日补卡、28 日热力图、分类筛选、带只读文本框降级的 Markdown 报告、JSON 导出与校验预览导入、二次确认重置）。
- `HabitTrackerCard.tsx`：Dashboard 概览卡片，实时展示今日完成进度、当前最长连续记录及快捷打卡按钮。
- `styles.css`：仅使用主题语义变量（`var(--color-*)`），仅由 UI 组件按需导入。
- `index.ts`：对外公开纯领域与存储导出。
- `manifest.ts`：注册 `StandaloneModule` 入口（无 JSX、动态按需加载页面与卡片）。

## 存储与隔离边界

- 不修改主 SQLite 数据库结构，不新增 Electron IPC 通道，不依赖 `lib/personal-os-model.ts`。
- 独立存储键 `qishi-standalone-habit-tracker-v1` 与旧持久化映射完全隔离。

## 验证命令

- `node desktop/verify-models.cjs`
- `node --test desktop/verify-habit-tracker.cjs desktop/verify-module-host.cjs`
- `pnpm module:dashboard:test`
- `pnpm module:check`
- `pnpm typecheck`
- `pnpm desktop:renderer`
- `pnpm test`
