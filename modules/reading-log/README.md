# ReadingLog · 学术文献与阅读进度追踪器

自包含独立模块（`StandaloneModule`），用于本地追踪书籍、论文、教材与讲义笔记的阅读进度、截止紧迫度、每日所需节奏与近 7 日滚动速率。不修改主进程 SQLite 表结构，不新增 IPC 通道，不引入遗留依赖白名单。

## 公开入口

- `manifest.ts`：纯 TypeScript 声明，注册模块 `reading-log`、主页面 `reading-log.page`、侧栏导航 `reading-log.nav`、首页卡片 `reading-log.card` 与对话草稿摘要 `context.readSummary`（标题「引用阅读进度摘要」）。页面与卡片均按需懒加载。
- `index.ts`：导出纯领域模型函数、隔离存储工厂及 `readingLog` 声明，供预览、测试和宿主边界检查复用。
- `model.ts`：零 DOM / CSS / Node 依赖的纯领域逻辑。复用 `shared/time/clock.ts` 获取北京日期，采用严格 UTC 公历往返校验与纯日期整数差值运算；支持最多 100 条阅读条目、单条目最多 500 条推进日志、版本化 JSON 导出/导入校验，以及不含内部 ID 与本机路径的 Markdown 报告与 AI 摘要格式化。
- `store.ts`：使用隔离 `localStorage` 键 `qishi-standalone-reading-log-v1`，兼容 SSR、`SecurityError` 与跨领域 `QuotaExceededError`；遇到损坏数据时保持原存储不覆盖并暴露 `rawBackup`；支持 `useSyncExternalStore` 引用稳定快照，并在最后一位订阅者退订时清理跨标签 `storage` 监听。
- `ReadingLogPage.tsx` / `ReadingLogCard.tsx` / `styles.css`：完整增删改查、快速 `+N` 进度记录、删除与清空二步确认、类型/状态筛选、Markdown 只读文本框剪贴板降级、校验后预览再确认导入，以及仅使用语义 `var(--color-*)` 令牌的主题样式。

## 预览与验证

```sh
pnpm module:preview
# 访问 http://127.0.0.1:5186/?module=reading-log 或 ?module=dashboard

node --test desktop/verify-reading-log.cjs desktop/verify-module-host.cjs
node desktop/verify-models.cjs
pnpm module:check
pnpm typecheck
```
