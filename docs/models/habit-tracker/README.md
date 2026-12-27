# 每日习惯 · 独立打卡与连续统计

[模型首页](../README.md) · [领域与存储结构（UML 类图）](domain.puml) · [打卡、恢复与跨标签同步时序](flow.mmd)

[habitTracker](../../../modules/habit-tracker/manifest.ts) 是首个注册在 [module-registry](../../../application/module-registry.ts) `standaloneModules` 中的自包含 `StandaloneModule`。它声明模块 ID `habit-tracker`、页面 `habit-tracker.page`、导航 `habit-tracker.nav`、首页卡片 `habit-tracker.card` 及对话摘要上下文 `引用习惯打卡摘要`，全程在浏览器侧运行，不修改主数据库与桌面 IPC。

## 数据流与状态边界

```mermaid
flowchart TD
    U["用户操作（页面或首页卡片）"] --> P["HabitTrackerPage / HabitTrackerCard"]
    P -->|"useSyncExternalStore 订阅"| S["habitTrackerStore（qishi-standalone-habit-tracker-v1）"]
    S -->|"纯函数校验与计算"| M["model.ts（北京时间日期 / 连续统计 / 28日热力图）"]
    M --> C["shared/time/clock.ts · shanghaiClock"]
    S -->|"写入或读取"| L["Browser localStorage（独立键）"]
    L -->|"异常 JSON / Schema"| R["corrupt 保护态（保留 rawBackup，禁止静默覆写）"]
    S -->|"跨标签 storage 事件"| P
    S -->|"readHabitTrackerSummary"| A["AI 对话草稿（用户确认后发送）"]
```

## 入口与职责

| 注册入口 | 类型 | 实现与行为 |
| --- | --- | --- |
| `habit-tracker` | `StandaloneModule` | [manifest.ts](../../../modules/habit-tracker/manifest.ts)，`standalone: true`、`contractVersion: 1`、无强依赖与可选依赖 |
| `habit-tracker.page` | 页面 | 动态加载 [HabitTrackerPage.tsx](../../../modules/habit-tracker/HabitTrackerPage.tsx)，提供习惯管理、今日/昨日打卡、28 日热力图、分类筛选、Markdown 报告与 JSON 导入预览 |
| `habit-tracker.nav` | 导航 | 指向 `habit-tracker.page`，由宿主侧边栏自动渲染为「习惯」入口 |
| `habit-tracker.card` | Dashboard 卡片 | 动态加载 [HabitTrackerCard.tsx](../../../modules/habit-tracker/HabitTrackerCard.tsx)，通过 `useSyncExternalStore` 实时展示今日完成率、当前最长连续及快捷打卡 |
| `context.readSummary` | 对话摘要 | 调用 [store.ts](../../../modules/habit-tracker/store.ts) 中的 `readHabitTrackerSummary`，把无内部 ID 的习惯打卡摘要填入可编辑草稿，由用户决定是否发送 |

## 领域规则与失败分支

1. **日期与连续统计**：[model.ts](../../../modules/habit-tracker/model.ts) 统一用 `shanghaiClock` 获取北京时间当天日期，所有日期加减与差值基于纯 UTC 整日序号，无夏令时或本地时区偏移。`toggleHabitCheckin` 仅允许对今日与昨日执行打卡/撤销，拒绝未来日期、无效日期（如非闰年 `2026-02-29`）、早于昨日的补卡及已归档习惯打卡。`computeHabitStats` 正确跨越闰年、月末与跨年边界，并在 0 次打卡或 0 个习惯时保证无 `NaN`。
2. **输入与配额上限**：最多保存 30 个习惯，名称长度 1–40 字符且禁止控制字符，分类限定 `学习 / 健康 / 作息 / 生活`，每周目标为 1–7 整数。`validateHabitSnapshot` 严格校验快照版本、ID 唯一性、日期合法性与打卡条数上限；导入 JSON 前先展示校验预览并由用户确认替换。
3. **存储降级与无损恢复**：[store.ts](../../../modules/habit-tracker/store.ts) 隔离使用 `qishi-standalone-habit-tracker-v1`。SSR 或 `SecurityError` 禁止访问存储时自动降级为内存会话态；写入遇到跨 realm `QuotaExceededError` 或存储拒绝时保持原快照不丢失并返回错误提示；读取遇到损坏 JSON 或非法结构时进入 `status: 'corrupt'`，原样保留 `rawBackup` 供用户复制备份，阻断普通写操作直到用户二次确认清空或导入有效快照。
4. **订阅生命周期**：第一位订阅者注册时才挂载 `window` 的 `storage` 事件监听，最后一位订阅者卸载或取消订阅时立即调用 `removeEventListener` 清理，无关存储键事件直接忽略。

## 验证入口

运行 `node --test desktop/verify-habit-tracker.cjs desktop/verify-module-host.cjs` 查看 [习惯打卡领域、存储与注册契约验证](../../../desktop/verify-habit-tracker.cjs)，运行 `node desktop/verify-models.cjs` 验证模型索引与 manifest 入口一致性。公开导出说明见 [模块 README](../../../modules/habit-tracker/README.md)。
