# 学分绩点规划 · gpa-planner

[模型首页](../README.md) · [领域与存储类图（PlantUML）](domain.puml) · [编辑、校验与损坏恢复时序（Mermaid）](flow.mmd)

[gpaPlanner](../../../modules/gpa-planner/manifest.ts) 是严格自包含的 `StandaloneModule`（`id: 'gpa-planner'`，`standalone: true`，`contractVersion: 1`，无 `requires` 与 `optional` 依赖），通过 [模块注册表](../../../application/module-registry.ts) 的 `standaloneModules` 接入宿主，不依赖 Electron Main、IPC 或 SQLite 档案。

- 页面入口 `gpa-planner.page` 按需加载 [GpaPlannerPage](../../../modules/gpa-planner/GpaPlannerPage.tsx)。
- 导航入口 `gpa-planner.nav` 指向 `gpa-planner.page`。
- Dashboard 卡片 `gpa-planner.card` 按需加载 [GpaDashboardCard](../../../modules/gpa-planner/GpaDashboardCard.tsx)。
- 上下文摘要由 [readGpaAiSummary](../../../modules/gpa-planner/storage.ts) 生成纯文本并填入可编辑对话草稿，不自动发送。

## 绩点计算与目标反推

```mermaid
flowchart TD
    S["GpaPlannerSnapshot · scale / courses / target"] --> D["summarizeGpa"]
    D -->|"completed + score >= 60"| E["earnedCredits · 已获学分"]
    D -->|"completed + graded"| C["confirmedGpa · weightedAvgScore · gradedCredits"]
    D -->|"planned + graded"| P["projectedGpa · 含 What-if 模拟预估"]
    D -->|"pass_fail 课程"| PF["仅计入 earnedCredits，不进入 GPA 分母"]
    C --> T["simulateTargetGpa · 目标线反推"]
    S -->|"targetGpa / remainingCredits"| T
    T --> R["achieved / feasible / impossible / invalid"]
    C --> V["GpaPlannerPage / GpaDashboardCard"]
    P --> V
    R --> V
    S --> AI["formatGpaSummaryText -> readGpaAiSummary"]
```

[domain.ts](../../../modules/gpa-planner/domain.ts) 为纯领域计算与校验层，公开导出汇集在 [index.ts](../../../modules/gpa-planner/index.ts)：

| 绩点制 | 满分 | 规则（60 分以下统一为 0） |
| --- | --- | --- |
| `standard_4`（标准 4.0 分段制） | `4.0` | 90→4.0 · 85→3.7 · 82→3.3 · 78→3.0 · 75→2.7 · 72→2.3 · 68→2.0 · 64→1.5 · 60→1.0 |
| `pku_4`（北大 4.0 连续算法） | `4.0` | `round2(4 - 3 * (100 - x)^2 / 1600)` |
| `scale_43`（4.3 分段制） | `4.3` | 95→4.3 · 90→4.0 · 85→3.7 · 82→3.3 · 78→3.0 · 75→2.7 · 72→2.3 · 68→2.0 · 64→1.5 · 60→1.0 |
| `scale_5`（5.0 连续算法） | `5.0` | `round2((x - 50) / 10)` |

- 课程模型区分 `status: 'completed' | 'planned'` 与 `grading: 'graded' | 'pass_fail'`。无计绩点学分时 `confirmedGpa`、`projectedGpa`、`weightedAvgScore` 返回 `null`，避免 `NaN`。
- [simulateTargetGpa](../../../modules/gpa-planner/domain.ts) 基于已确认计绩点学分、当前已确认绩点与剩余学分反推所需均绩，输出 `achieved`、`feasible`、`impossible` 或 `invalid` 及上下界。
- [validateCourseInput 与 validateGpaSnapshot](../../../modules/gpa-planner/domain.ts) 强制限制最多 `500` 门课、学分 `0.5..30`、成绩 `0..100`、剩余学分 `0..300`、课程 ID 唯一且快照版本固定为 `1`。

## 交互入口与确认边界

| 入口 | 读模型与操作 | 确认与边界 |
| --- | --- | --- |
| [GpaPlannerPage](../../../modules/gpa-planner/GpaPlannerPage.tsx) | 通过 `useSyncExternalStore` 订阅 [gpaStore](../../../modules/gpa-planner/storage.ts)，支持切换绩点制、课程增删改、一键切换已确认/模拟状态、加载合成示例、目标线反推、JSON 导出与导入 | 删除课程、全部重置需显式二次确认；JSON 导入先解析并校验预览，确认后再提交；遇到损坏存储可查看原文并决定导入或重置 |
| [GpaDashboardCard](../../../modules/gpa-planner/GpaDashboardCard.tsx) | 通过 `useSyncExternalStore` 订阅 `gpaStore`，展示已确认绩点、模拟预估或加权均分、已获学分与目标线状态 | 只读展示，组件卸载自动取消订阅；存储处于 `corrupted` 时给出恢复提示 |
| [readGpaAiSummary](../../../modules/gpa-planner/storage.ts) | 读取当前快照并调用 `formatGpaSummaryText` | 仅返回聚合摘要文本给宿主草稿，不触碰外部网络或主库 |

样式定义在 [styles.css](../../../modules/gpa-planner/styles.css)，仅使用 `--color-*` 与 `--shadow-*` 主题语义变量，不写死颜色值。

## 独立存储、降级与跨标签同步

1. [createGpaStore](../../../modules/gpa-planner/storage.ts) 使用独立浏览器键 `qishi-standalone-gpa-v1`（`GPA_STORAGE_KEY`），提供 `getState`、`getServerState`、`subscribe` 与全部校验后写入方法，绝不访问 `qishi-*` 既有键或主进程 SQLite。
2. 缺少 `window`/`localStorage` 或被安全策略拒绝（`SecurityError`）时自动降级为 `memory-only`，仅在本次会话内存中维护状态。
3. 遇到无法解析的 JSON 或 `validateGpaSnapshot` 失败时进入 `corrupted` 状态：以空白视图回退且**不覆盖原始存储**，拒绝普通编辑提交，仅允许显式 `resetAll` 或校验通过的 `importSnapshot` / `importJson` 覆写，并支持 `readRawCorrupted()` 查看原文。
4. 写入遇到 `QuotaExceededError` 时保留既有已持久化快照并进入 `write-error` 状态，返回失败错误提示。
5. `subscribe()` 仅在订阅数由 `0 → 1` 时绑定 `window` 的 `storage` 事件，在 `1 → 0` 时移除监听；收到同键或全清 `storage` 事件时重新读取并通知订阅者。

## 验证入口

运行 `node --test desktop/verify-gpa-planner.cjs desktop/verify-module-host.cjs` 验证 [四种绩点算法、目标反推、存储降级、订阅清理、主题令牌与注册契约](../../../desktop/verify-gpa-planner.cjs) 及 [宿主装配](../../../desktop/verify-module-host.cjs)。运行 `node desktop/verify-models.cjs` 核对模块模型与索引；`pnpm module:dashboard:test` 与 `pnpm test` 会覆盖模块注册与全套校验。详见 [模块说明](../../../modules/gpa-planner/README.md)。
