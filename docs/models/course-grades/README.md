# 课程平时分与期末保分计算器

[模型首页](../README.md) · [领域与存储结构（UML 类图）](domain.puml) · [录分、持久化与联动时序](flow.mmd)

[courseGrades](../../../modules/course-grades/manifest.ts) 是注册在 [module-registry.ts](../../../application/module-registry.ts) `standaloneModules` 中的自包含模块，不依赖主进程 SQLite 或 IPC，全部数据保存在隔离的浏览器本地存储键 `qishi-standalone-course-grades-v1` 中。

## 入口与契约

| 类型 | 注册 ID | 说明 | 实现文件 |
| --- | --- | --- | --- |
| 模块 | `course-grades` | `standalone: true`，`contractVersion: 1`，无外部模块依赖 | [manifest.ts](../../../modules/course-grades/manifest.ts) |
| 页面 | `course-grades.page` | 课程考核构成编辑、行内录分、保底/上限区间条、目标阶梯与导入导出 | [CourseGradesPage.tsx](../../../modules/course-grades/CourseGradesPage.tsx) |
| 导航 | `course-grades.nav` | 侧栏入口「保分」，指向 `course-grades.page` | [manifest.ts](../../../modules/course-grades/manifest.ts) |
| 首页卡片 | `course-grades.card` | Dashboard 响应式卡片，突出显示待考课程与最紧迫的及格/目标分数线 | [CourseGradesCard.tsx](../../../modules/course-grades/CourseGradesCard.tsx) |
| AI 上下文 | `context.readSummary` | 标题「引用课程保分摘要」，把 `formatCourseGradesAiSummary` 结果插入可编辑对话草稿 | [calculator.ts](../../../modules/course-grades/calculator.ts) |

## 保分阶梯与容错流程

```mermaid
flowchart TD
    A["用户输入 / 模板建课 / JSON 导入"] --> B["validateCourseRecord / validateCoursesList"]
    B -->|"超过 50 门、20 项或分数越界"| E["拒绝写入并提示具体字段错误"]
    B -->|"结构合法"| C["courseGradesStore 写入 qishi-standalone-course-grades-v1"]
    C -->|"QuotaExceededError / SecurityError"| W["保留内存状态并展示存储告警"]
    C -->|"持久化成功"| N["通知全部 subscribe 订阅方"]
    W --> N
    N --> P["CourseGradesPage 实时重算"]
    N --> D["CourseGradesCard 刷新最紧迫待考课程"]
    P --> V["evaluateCourseRubric 校验权重之和 === 100 ± 1e-6"]
    V -->|"权重不合法"| INV["status = invalid_weights，禁用误导性分数线"]
    V -->|"权重合法"| L["计算 earnedWeightedScore、guaranteedFloor、maxCeiling 与 targetLadder"]
    L -->|"remainingWeightPct === 0"| Z["仅输出 achieved 或 impossible，绝无 NaN / Infinity"]
```

## 约束与失败路径

1. **权重与边界校验**：单门课程最多 20 项考核，总课程上限 50 门；每项 `weightPct ∈ (0, 100]`、`maxScore ∈ (0, 1000]`、`score ∈ [0, maxScore] ∪ {null}`。总权重超出 `100 ± 1e-6` 时返回 `status: 'invalid_weights'`。
2. **剩余权重为零保护**：当所有考核项都已出分（`remainingWeightPct === 0`）时，已达标的档位返回 `status: 'achieved'` 且 `requiredPctOnRemaining: 0`，未达标档位返回 `status: 'impossible'` 且 `requiredPctOnRemaining: null`，杜绝除零产生 `NaN` 或 `Infinity`。
3. **存储降级与非破坏性恢复**：[store.ts](../../../modules/course-grades/store.ts) 在 SSR 或访问 `localStorage` 抛出 `SecurityError` 时自动降级为内存态；读取到损坏 JSON 时不覆盖原键值，仅回退为空列表并提示告警；写入触发跨 realm `QuotaExceededError` 时保留当前内存编辑并提示导出 JSON 备份。
4. **破坏性操作显式确认**：单课删除、全部清空、套用模板覆盖已录分数以及 JSON 覆盖导入均经过明确预览或二次确认，避免误操作。

## 验证入口

运行 `node --test desktop/verify-course-grades.cjs desktop/verify-module-host.cjs` 查看 [课程保分回归测试](../../../desktop/verify-course-grades.cjs) 与 [模块宿主检查](../../../desktop/verify-module-host.cjs)，运行 `node desktop/verify-models.cjs` 核对模型文档与注册表一致。
