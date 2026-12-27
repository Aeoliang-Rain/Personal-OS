# 课程闪卡与 SM-2 间隔记忆本（`modules/flashcards`）

自包含 `StandaloneModule`，无需 SQLite 迁移或新增 Electron IPC，用于在浏览器与桌面端离线管理课程问答闪卡并按 SM-2 间隔重复曲线安排每日复习。

## 公开入口与贡献点

- 模块注册：[manifest.ts](manifest.ts) 导出 `flashcards: StandaloneModule`，登记在 [application/module-registry.ts](../../application/module-registry.ts) 的 `standaloneModules`：
  - 模块 ID：`flashcards`
  - 页面槽位：`flashcards.page`（懒加载 [FlashcardsPage.tsx](FlashcardsPage.tsx)）
  - 导航入口：`flashcards.nav` → `flashcards.page`
  - 首页卡片：`flashcards.card`（懒加载 [FlashcardsCard.tsx](FlashcardsCard.tsx)）
  - AI 对话草稿上下文：`context`（标题 `引用课程闪卡摘要`，`readSummary` 返回不含内部 ID 与本机路径的摘要文本，由用户决定是否发送）
- 公开导出：[index.ts](index.ts) 导出纯领域模型 [model.ts](model.ts)、隔离存储 [store.ts](store.ts) 与 `flashcards` manifest（不静态引入 JSX/CSS）。

## 领域模型与 SM-2 调度

- 每张卡片归属课程/卡组与分类（`概念` / `公式` / `词汇` / `错题`），上限 500 张，包含正面问题、背面答案、可选记忆提示与标签。
- 北京时间 `YYYY-MM-DD` 统一经 [shared/time/clock.ts](../../shared/time/clock.ts) 的 `shanghaiClock` 计算，日期加减采用纯 UTC 日历算术（兼容闰年与跨月跨年）。
- `reviewCard(card, rating, todayDate)` 支持 `again`（重来）/ `hard`（困难）/ `good`（良好）/ `easy`（简单）：
  - `easeFactor` 严格钳制在 `[1.3, 3.5]`，初始 `2.5`；
  - `intervalDays` 为 `[0, 3650]` 整数，`again` 将 `repetitions` 归零、间隔置 0（当日移至队尾再练）并累加 `lapses`；
  - 掌握度分为 `new`（未复习）、`learning`（学习中）与 `mastered`（`repetitions >= 3 && intervalDays >= 14`），0 卡或 0 复习时百分比均为 `0`，绝不产生 `NaN`/`Infinity`。
- 批量粘贴解析 `parseBulkFlashcards` 支持 TSV 与 `Q :: A` 行格式，始终先输出含行级错误的校验预览，须用户显式点击确认后才写入。

## 隔离存储与容错

- 独立 `localStorage` 键名：`qishi-standalone-flashcards-v1`。
- 兼容 SSR（无 `window`/`localStorage`）、`SecurityError` 与跨 realm `QuotaExceededError`。
- 读取到损坏 JSON 或结构不合法数据时进入 `corrupt` 只读保护状态，完整保留 `rawBackup` 而不覆盖存储，直到用户显式覆盖导入有效备份或二次确认重置。
- 通过 `useSyncExternalStore` 保持快照引用稳定；跨标签 `storage` 监听器在最后一个订阅者卸载时自动移除。

## 架构模型与验证

- 模型文档：[docs/models/flashcards/README.md](../../docs/models/flashcards/README.md)
- 独立验证：`node --test desktop/verify-flashcards.cjs desktop/verify-module-host.cjs`
- 预览入口：`pnpm module:preview`，访问 `/?module=flashcards` 与 `/?module=dashboard`
