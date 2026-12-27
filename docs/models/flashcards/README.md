# 课程闪卡与 SM-2 间隔记忆本

[模型首页](../README.md) · [领域与存储结构（UML 类图）](domain.puml) · [复习、批量导入与容错时序](flow.mmd)

[flashcards](../../../modules/flashcards/manifest.ts) 是自包含 `StandaloneModule`，在 [module-registry.ts](../../../application/module-registry.ts) 的 `standaloneModules` 中注册，不涉及 SQLite 迁移与新增 Electron IPC。模块声明四个贡献入口：

- 模块标识：`flashcards`
- 页面槽位：`flashcards.page`（懒加载 [FlashcardsPage.tsx](../../../modules/flashcards/FlashcardsPage.tsx)）
- 导航入口：`flashcards.nav` → `flashcards.page`
- 首页卡片：`flashcards.card`（懒加载 [FlashcardsCard.tsx](../../../modules/flashcards/FlashcardsCard.tsx)）
- 对话草稿上下文：`context.readSummary` 生成不含内部 ID 与路径的复习摘要，仅填入可编辑草稿，由用户决定是否发送。

## SM-2 复习与批量导入路径

```mermaid
flowchart TD
    U["用户操作 · FlashcardsPage"] --> M["纯领域模型 · modules/flashcards/model.ts"]
    C["上海时钟 · shared/time/clock.ts"] --> M
    M -->|"reviewCard / previewReviewIntervals"| S["隔离存储 · modules/flashcards/store.ts"]
    M -->|"parseBulkFlashcards · 先校验预览"| P["预提交预览（有效行 + 行级错误）"]
    P -->|"显式点击确认导入"| S
    M -->|"parseFlashcardsJson · 先校验预览"| J["备份摘要预览"]
    J -->|"显式点击确认覆盖"| S
    S -->|"localStorage: qishi-standalone-flashcards-v1"| L["浏览器隔离键"]
    S -->|"损坏 JSON 保留 rawBackup"| R["corrupt 只读保护态"]
    S -->|"useSyncExternalStore + storage 事件"| D["FlashcardsCard 首页卡片"]
```

## 状态边界与失败分支

| 场景 | 实现入口 | 约束与回退 |
| --- | --- | --- |
| SM-2 间隔计算 | [model.ts](../../../modules/flashcards/model.ts) `reviewCard` | 仅接受合法北京时间 `YYYY-MM-DD` 与 `again / hard / good / easy`；`easeFactor` 钳制 `[1.3, 3.5]`，`intervalDays` 钳制 `[0, 3650]`，跨闰年与跨年使用纯 UTC 日历算术 |
| 统计与掌握度 | [model.ts](../../../modules/flashcards/model.ts) `summarizeFlashcards` | `new / learning / mastered` 互斥完备；0 卡或 0 复习时百分比恒返回 `0`，杜绝 `NaN` / `Infinity` |
| 批量粘贴与 JSON 导入 | [model.ts](../../../modules/flashcards/model.ts) `parseBulkFlashcards`、`parseFlashcardsJson` | 支持 TSV 与 `Q :: A`，上限 500 张；只先输出校验预览，绝不在粘贴或选文件时自动落盘 |
| 存储异常与损坏保护 | [store.ts](../../../modules/flashcards/store.ts) `createFlashcardsStore` | SSR 无 `window` 与 `SecurityError` 降级内存态；跨 realm `QuotaExceededError` 保持原快照不丢失；损坏 JSON 进入 `corrupt` 并保留 `rawBackup`，拒绝常规覆盖写入，直至用户显式覆盖导入或二次确认重置 |
| 跨标签同步与导出 | [store.ts](../../../modules/flashcards/store.ts)、[FlashcardsPage.tsx](../../../modules/flashcards/FlashcardsPage.tsx) | 监听 `storage` 事件，最后一名订阅者卸载时清理监听；Markdown 讲义与 AI 摘要不含内部 ID 与路径，剪贴板不可用时展开只读 `<textarea>` 供手动复制 |

## 验证入口

运行 `node --test desktop/verify-flashcards.cjs desktop/verify-module-host.cjs` 查看 [课程闪卡综合验证](../../../desktop/verify-flashcards.cjs)，运行 `node desktop/verify-models.cjs` 校核模型索引与图源。
