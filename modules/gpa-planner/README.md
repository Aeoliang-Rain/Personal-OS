# 学分绩点规划（GPA Planner）

`modules/gpa-planner` 是一个严格隔离的 `StandaloneModule` 自包含渲染端模块，通过 `application/module-registry.ts` 的 `standaloneModules` 一行接入导航栏、Dashboard 概览卡片、独立预览与 AI 对话可编辑摘要引用，不涉及 SQLite、Electron Main、IPC 或依赖白名单变更。

## 预览与独立验证

- 运行 `pnpm module:preview` 后访问 `http://127.0.0.1:5186/?module=gpa-planner` 查看主页面，切换至 `/?module=dashboard` 查看响应式 Dashboard 卡片。
- 运行 `node --test desktop/verify-gpa-planner.cjs desktop/verify-module-host.cjs` 验证全部 4 种绩点算法边界值、Pass/Fail 与模拟课程分离、目标线反推、损坏 JSON 非破坏回退、订阅卸载与宿主清单契约。
- `pnpm test` 会自动执行 `desktop/verify-gpa-planner.cjs`。

## 文件职责

- `domain.ts`：纯领域计算与严格校验，零外部依赖。
  - 4 种高校常见绩点算法：
    - `standard_4`（标准 4.0 分段制）：90–100→4.0，85–89→3.7，82–84→3.3，78–81→3.0，75–77→2.7，72–74→2.3，68–71→2.0，64–67→1.5，60–63→1.0，<60→0。
    - `pku_4`（北大 4.0 连续算法）：`x >= 60 ? round2(4 - 3 * (100 - x)^2 / 1600) : 0`。
    - `scale_43`（4.3 分段制）：95–100→4.3，90–94→4.0，85–89→3.7，82–84→3.3，78–81→3.0，75–77→2.7，72–74→2.3，68–71→2.0，64–67→1.5，60–63→1.0，<60→0。
    - `scale_5`（5.0 连续算法）：`x >= 60 ? round2((x - 50) / 10) : 0`。
  - 课程模型严格区分 `status: 'completed' | 'planned'`（已确认 vs What-if 模拟）与 `grading: 'graded' | 'pass_fail'`（P/F 通过后计入 `earnedCredits`，绝不进入 GPA 分母）。无计绩点学分时返回 `null` 而非 `NaN`。
  - `simulateTargetGpa` 精确计算剩余学分所需均绩，并区分 `'achieved' | 'feasible' | 'impossible' | 'invalid'`。
  - `validateCourseInput` 与 `validateGpaSnapshot` 强制校验上限 500 门课、学分 `0.5..30`、成绩 `0..100`、合法版本与算法枚举。
- `storage.ts`：独立浏览器存储与响应式发布订阅（存储键 `qishi-standalone-gpa-v1`）。
  - 缺少 `window`/`localStorage` 或遇到 `SecurityError` 时安全降级为内存会话态；遇到 `QuotaExceededError` 时保留既有已持久化快照并提示错误。
  - 遇到损坏 JSON 或校验不通过数据时，采用非破坏性回退：不自动覆写原始存储，显示明确提示，待用户显式重置或导入有效备份后再写入。
  - `subscribe()` 仅在有订阅者时监听跨标签页 `storage` 事件，最后一个订阅者卸载时自动移除监听。
- `GpaPlannerPage.tsx`：主页面（算法切换、课程增删改、显式删除/重置二次确认、What-if 一键切换、保研/奖学金目标线反推、JSON 导出与校验预览后确认导入）。
- `GpaDashboardCard.tsx`：基于 `useSyncExternalStore` 的响应式 Dashboard 卡片，组件卸载自动清理订阅。
- `manifest.ts`：`StandaloneModule` 声明，包含页面、导航、Dashboard 卡片及 `context`（`引用学分绩点摘要` 返回聚合文本填入可编辑 AI 对话草稿）。
- `index.ts`：模块公开导出入口。
- `styles.css`：仅引用主题语义变量（`--color-*`），兼容全部主题与窄屏布局。

## 存储隔离与回退方案

- 存储完全隔离在浏览器 `localStorage` 的独立键 `qishi-standalone-gpa-v1` 中，不接触主 SQLite 档案、托管资料库或既有 `localStorage` 键。
- 架构模型与状态流转详见 [docs/models/gpa-planner/README.md](../../docs/models/gpa-planner/README.md)。
- 回退方法：从 `application/module-registry.ts` 的 `standaloneModules` 数组移除 `gpaPlanner`（并删除导入行），即可零影响下线模块，无需任何数据库迁移或数据清理；如需完全清除源代码，再删除 `modules/gpa-planner/`、`docs/models/gpa-planner/`、`docs/models/README.md` 中对应索引行与 `desktop/verify-gpa-planner.cjs`。
