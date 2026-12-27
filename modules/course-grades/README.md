# CourseGrades · 课程平时分与期末保分计算器

`modules/course-grades` 是一个完全自包含的 `StandaloneModule`，用于按单门课程教学大纲管理平时作业、考勤、实验、期中与期末成绩占比，实时计算保底分、最高上限与各档位（及格 60 / 良 75 / 80 / 85 / 优 90 及自定义目标）所需的剩余得分率与原始分。它与学期级 GPA 规划互相独立，不修改桌面 SQLite 或 IPC 通道。

## 预览与验证

- 独立页面预览：运行 `pnpm module:preview`，访问 `http://127.0.0.1:5186/?module=course-grades`，切换到 `dashboard` 查看首页卡片联动。
- 单元测试：`node --test desktop/verify-course-grades.cjs desktop/verify-module-host.cjs`
- 模型与边界检查：`node desktop/verify-models.cjs`、`pnpm module:check`、`pnpm typecheck`

## 模块文件

- `calculator.ts`：纯函数考核权重模型、中国高校常用模板（`30/70`、`20/30/50`、`10/30/60`、`40/60`）、`evaluateCourseRubric` 保底/上限/目标阶梯计算、`summarizeCoursesForDashboard`、`formatCourseGradesMarkdown`、`formatCourseGradesAiSummary` 及 JSON 导出与严格导入校验。零 `.css`、零 DOM、零 Node 依赖。
- `store.ts`：隔离浏览器存储（键 `qishi-standalone-course-grades-v1`），对 SSR、`SecurityError` 与跨 realm `QuotaExceededError` 安全降级；遇到损坏 JSON 时非破坏性回退为空列表；提供 `subscribe()` 与幂等退订，配合 `useSyncExternalStore` 驱动页面与 Dashboard 卡片实时同步。
- `CourseGradesPage.tsx`：主交互页面，支持模板或自定义权重建课、行内实时录分、保底/上限区间条、目标保分阶梯与自定义目标试算、显式删除与清空确认、Markdown 报告导出（含剪贴板降级预览与 `.md` 下载）以及 JSON 导出与校验预览导入。
- `CourseGradesCard.tsx`：Dashboard 响应式卡片，按最紧迫的及格/目标分数线排序展示待考课程。
- `manifest.ts`：声明 `course-grades` 模块、`course-grades.page`、`course-grades.nav`、`course-grades.card` 与 `context.readSummary`（引用课程保分摘要），通过动态 `import()` 懒加载页面和卡片组件。
- `styles.css`：全部采用主题语义变量（`var(--color-*)`），自动适配全部主题预设。
