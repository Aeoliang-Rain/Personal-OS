# 考前冲刺 · 间隔重复与本地隔离存储

[模型首页](../README.md) · [领域与存储类图](domain.puml) · [排期、打卡与恢复时序](flow.mmd)

[examSprint](../../../modules/exam-sprint/manifest.ts) 是注册在 [模块注册表](../../../application/module-registry.ts) `standaloneModules` 中的自包含 `StandaloneModule`（`id: 'exam-sprint'`，`standalone: true`，`contractVersion: 1`，`requires` 与 `optional` 均为空）。模块仅依赖只读公开契约 [StandaloneModule](../../../shared/contracts/renderer-module.ts) 与 [shanghaiClock](../../../shared/time/clock.ts)，不新增主进程服务、SQLite 表结构或具名 IPC 通道。

## 清单入口与宿主挂载

| 入口 ID | 类型 | 目标与职责 |
| --- | --- | --- |
| `exam-sprint` | 模块 ID | 独立模块根标识，供 `validateRegistry` 与预览入口 `/?module=exam-sprint` 解析 |
| `exam-sprint.page` | 页面 | 按需加载 [ExamSprintPage](../../../modules/exam-sprint/ExamSprintPage.tsx)，提供考试与章节管理、今日队列、JSON 导入导出与损坏恢复 |
| `exam-sprint.nav` | 导航 | 侧栏标题「冲刺」（标签「考前冲刺」），指向 `exam-sprint.page` |
| `exam-sprint.card` | 首页卡片 | 按需加载 [ExamSprintCard](../../../modules/exam-sprint/ExamSprintCard.tsx)，展示进行中考试准备度与今日可打卡队列 |

模块同时声明 `context`（标题「引用考前复习摘要」）：点击后调用 `readSummary` 读取 [examSprintStore](../../../modules/exam-sprint/storage.ts) 快照；正常状态下通过 [formatExamSprintSummary](../../../modules/exam-sprint/scheduler.ts) 汇总逾期、今日待复习与活跃考试进度并写入可编辑的 AI 对话草稿；若本地存储处于 `corrupt` 状态，则返回安全提示而非覆盖原始数据。

## 间隔重复排期与每日队列

```mermaid
flowchart TD
    A["新增章节 · startDate / examDate / difficulty"] --> B["buildChapterCheckpoints · 纯 UTC 日期差值"]
    B --> C{"remainingDays <= 0 ?"}
    C -->|"是 · 考试当天或已过考期"| D["返回空节点列表 []"]
    C -->|"否"| E{"maxInterval > remainingDays - 1 ?"}
    E -->|"是"| F["按比例压缩至 [0, remainingDays - 1] 并同日去重"]
    E -->|"否"| G["采用难度预设间隔 · easy/medium/hard"]
    F --> H["所有复习节点严格落在 [startDate, examDate - 1]"]
    G --> H
    H --> I["dailyReviewQueue · 以北京时间今日分类"]
    I --> J["未结束考试 · overdue / dueToday / upcoming"]
    I --> K["已结束考试 · pastExams 隔离归档"]
    J --> L["examReadiness 加权准备度 与 suggestDailyPace 日均节奏"]
    J --> M["formatExamSprintSummary · 引用至可编辑 AI 对话草稿"]
```

- [scheduler.ts](../../../modules/exam-sprint/scheduler.ts) 默认使用 `shanghaiClock` 计算北京时间今日（`YYYY-MM-DD`），日期加减与差值通过纯 UTC 时间戳计算，避免本地时区与夏令时漂移，正确处理闰年与跨月跨年边界。
- 难度预设与权重：`easy`（基础，权重 `1`）为 `[2, 6, 14]` 天，`medium`（中等，权重 `2`）为 `[1, 3, 7, 14]` 天，`hard`（重点难点，权重 `3`）为 `[1, 2, 4, 7, 12]` 天。
- `examReadiness` 按难度权重计算 `[0, 100]` 准备度（0 章节安全返回 `0`）；`suggestDailyPace` 输出 `completed`、`on-track`、`intense`、`exam-day`、`past` 五种有限状态，不产生 `NaN` 或 `Infinity`。
- `advanceChapterReview` 与 `undoChapterReview` 均为纯函数，推进轮次时追加 `ReviewHistoryEntry` 快照以支持一键撤销。公共导出汇总见 [index.ts](../../../modules/exam-sprint/index.ts)。

## 隔离存储、约束与故障恢复

1. [createExamSprintStore](../../../modules/exam-sprint/storage.ts) 将数据隔离保存在浏览器 `localStorage` 键 `qishi-standalone-exam-sprint-v1`（`EXAM_SPRINT_SCHEMA_VERSION = 1`），不与宿主 SQLite 或其余 `localStorage` 键混写。
2. 写入校验强制上限：最多 `50` 场考试、单场最多 `100` 个章节、标题最长 `80` 字符、科目最长 `40` 字符，且每条 `checkpoint` 必须为有效 ISO 日期并严格早于所属 `examDate`。
3. SSR 或无 `localStorage` 环境通过 `getServerSnapshot` 与安全降级保证无异常渲染；捕获 `SecurityError`、`QuotaExceededError` 与常规写入异常，保留上次有效快照并更新 `status`（`storage-unavailable` / `quota-exceeded` / `write-error`）与 `error`。
4. **损坏数据非破坏保护**：读取到非法 JSON 或 Schema 校验失败时进入 `status: 'corrupt'` 且 `hasCorruptRawBackup: true`，**绝不自动覆盖或清空原始存储**；所有常规写入被阻断，用户可读取原始文本备份、经 `parseExamSprintImport` 预览校验后执行 `applyImport` 恢复，或在显式二次确认后调用 `resetAll` 重置。
5. `ExamSprintPage` 与 `ExamSprintCard` 通过 `useSyncExternalStore` 订阅 `examSprintStore.subscribe`；首个订阅者注册时绑定跨标签 `window.storage` 监听，最后一个订阅者卸载时自动解绑。删除考试、删除章节与清空数据均要求显式二次确认。

## 验证入口

运行 `node --test desktop/verify-exam-sprint.cjs desktop/verify-module-host.cjs` 查看 [考前冲刺排期、存储容错与契约测试](../../../desktop/verify-exam-sprint.cjs) 与 [模块宿主注册验证](../../../desktop/verify-module-host.cjs)。运行 `node desktop/verify-models.cjs` 核对 [模型一致性检查](../../../desktop/verify-models.cjs)，运行 `pnpm module:dashboard:test` 与 `pnpm module:check` 检查宿主组合与依赖边界。更多实现与回退说明见 [模块 README](../../../modules/exam-sprint/README.md)。
