# preferences

MemorySettings 从 renderer.ts 导出。memory-service.ts 执行显式确认的变更。presets.ts 提供学生偏好方案模板、只读生效影响总览、模板差异预览与不含内部 ID 的 Markdown 摘要导出（均不绕过提交前确认）。context 管理按意图授权的偏好读取，memory-store.ts 检查版本。

在仓库根目录运行 `pnpm module:preview`，选择 preferences。预览使用内存数据。运行 `pnpm module:preferences:test` 和 `node desktop/verify-preferences-presets.cjs` 执行该模块的回归。模块接入宿主的位置是 `application/module-registry.ts`。
