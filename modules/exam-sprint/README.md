# 考前冲刺模块（exam-sprint）

`modules/exam-sprint` 是一个完全自包含的 `StandaloneModule`，用于按间隔重复节奏规划考前复习、跟踪章节准备度，并将待复习摘要一键引用至可编辑的 AI 对话草稿中辅助排程。

## 模块范围与边界

- **无主进程 / SQLite / IPC 侵入**：不新增数据库表、不修改 `desktop/personal-os-store.cjs`、不添加 `lib/personal-os-model.ts` 或其他模块私有依赖。
- **单一宿主注册点**：仅在 `application/module-registry.ts` 的 `standaloneModules` 数组中登记 `examSprint`，自动接入侧栏导航、独立页面（`/?module=exam-sprint`）、Dashboard 卡片以及 AI 对话草稿引用按钮（`引用考前复习摘要`）。
- **只读公开契约**：仅依赖 `shared/contracts/renderer-module.ts` 与 `shared/time/clock.ts`。

## 间隔重复排期算法（`scheduler.ts`）

- **时间基准**：使用 `shared/time/clock.ts` 的 `shanghaiClock` 获取默认北京时间日期（`YYYY-MM-DD`），所有日期加减与差值计算采用纯 UTC 日期运算，规避本地时区与夏令时漂移，正确处理闰年与跨月/跨年边界。
- **难度间隔预设**：
  - `easy`（基础，权重 `1`）：`[2, 6, 14]` 天
  - `medium`（中等，权重 `2`）：`[1, 3, 7, 14]` 天
  - `hard`（重点难点，权重 `3`）：`[1, 2, 4, 7, 12]` 天
- **考前严格约束与比例压缩（`buildChapterCheckpoints`）**：
  - 所有复习节点严格落在 `[startDate, examDate - 1]` 区间内，绝不排定在考试当天或之后。
  - 当距考天数 `remainingDays <= maxInterval` 时，按 `round((interval / maxInterval) * (remainingDays - 1))` 等比例压缩并同日去重。
  - 当 `examDate <= startDate`（考试当天或已过考期）时，安全返回 `[]` 且不抛出异常。
- **每日队列分类（`dailyReviewQueue`）**：
  - 未结束考试（`examDate >= todayIso`）的未完成节点分为 `overdue`（已逾期）、`dueToday`（今日待复习）、`upcoming`（近期预告）。
  - 已结束考试（`examDate < todayIso`）自动归入 `pastExams`。
- **加权准备度与日均节奏**：
  - `examReadiness(exam)` 按 `easy: 1, medium: 2, hard: 3` 计算 `[0, 100]` 准备度（0 章节时为 `0`，无 `NaN`）。
  - `suggestDailyPace(exam, todayIso)` 计算每日建议完成轮数，对 `remainingDays <= 0` 与 0 剩余轮次提供有限安全值（无 `Infinity`/`NaN`）。
- **纯函数打卡与撤销**：`advanceChapterReview` 与 `undoChapterReview` 不修改原对象，通过 `history` 快照栈支持一键撤销误打卡。

## 隔离存储与恢复（`storage.ts`）

- **独立键名**：浏览器 `localStorage` 键固定为 `'qishi-standalone-exam-sprint-v1'`，不与宿主数据混写。
- **故障容错**：
  - SSR / 无 `localStorage` 环境安全降级。
  - 捕获 `SecurityError`、`QuotaExceededError` 及写入异常，保留上次有效状态并向 UI 暴露显式错误状态。
  - **损坏 JSON 非破坏降级**：读取到无法解析或校验失败的存储内容时，进入 `status: 'corrupt'` 并返回空视图，**绝不自动覆盖或删除原始存储内容**；提供原始文本查看/复制、JSON 导入恢复及显式二次确认重置。
- **严格校验上限**：最多 50 场考试、单场考试最多 100 个章节、严格校验有效日期、`checkpoints < examDate` 与难度枚举。
- **响应式订阅与卸载清理**：`ExamSprintPage` 与 `ExamSprintCard` 通过 `useSyncExternalStore` 订阅，卸载时自动释放订阅及跨标签 `storage` 监听器。

## 验证命令

```bash
node desktop/verify-models.cjs
node --test desktop/verify-exam-sprint.cjs desktop/verify-module-host.cjs
pnpm module:dashboard:test
pnpm module:check
pnpm typecheck
pnpm desktop:renderer
```

在独立预览中访问 `pnpm module:preview` 后选择「考前冲刺」（`/?module=exam-sprint`）或切换至 `dashboard` 查看卡片。模块现状模型与图源见 [考前冲刺模型文档](../../docs/models/exam-sprint/README.md)。

## 回退方法

本模块无数据库迁移、无 IPC 契约变更、无主进程打包依赖。如需回退：

1. 从 `application/module-registry.ts` 移除 `examSprint` 导入与 `standaloneModules` 中的条目；
2. 删除 `modules/exam-sprint/`、`docs/models/exam-sprint/` 与 `desktop/verify-exam-sprint.cjs`，并移除 `docs/models/README.md` 中的对应索引行。

浏览器侧独立键 `'qishi-standalone-exam-sprint-v1'` 与宿主数据完全隔离，无需任何数据迁移或清理步骤。
