# focus-review

DailyReviewPanel、useFocusTimer 与 FocusTimerDialog 从 `renderer.ts` 导出；纯番茄休息周期状态机（`pomodoro-cycle.ts`）与日复盘 Markdown 导出器（`review-export.ts`）从 `index.ts` 公开导出。`main.cjs` 管理专注会话、执行片段、首次计划快照及逐版日复盘，宿主注入日程和任务事实。

休息阶段仅使用本地单调时钟计时，不调用 `recordActivity`，不污染 `activity_sessions` 与 `daily_reviews`。切换离开进行中的专注会话时，先取消已记录的专注会话，取消失败则中止切换。

在仓库根目录运行 `pnpm module:preview`，选择 focus-review。预览使用内存数据。运行 `pnpm module:focus-review:test`、`node --test desktop/verify-focus-timer.cjs` 与 `node --test desktop/verify-focus-cycle-export.cjs` 执行该模块的回归。模块接入宿主的位置是 `application/module-registry.ts`。
