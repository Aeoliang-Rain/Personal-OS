# 资料问答回归记录

[PR #8 的评审](https://github.com/Alexstraza-0126/Personal-OS/pull/8#pullrequestreview-6516199706)涉及目录停用、无依据的回答和取消后的消息回放。以下用例只使用临时档案、合成文件和本地模拟模型，无需配置真实密钥。

## 复现方法

使用 Node 24，按仓库指南安装依赖和 Electron。在仓库根目录运行以下命令。最后一条需要图形环境，Linux 可使用 Xvfb。

```sh
node --test desktop/verify-knowledge-tools.cjs desktop/verify-agent-model.cjs desktop/verify-knowledge-agent.cjs desktop/verify-knowledge-history.cjs
pnpm desktop:renderer
node desktop/e2e-knowledge-agent.cjs
```

要对比旧实现，可以从修复分支根目录建立独立工作区。只复制测试，保留该提交的所有业务代码。在新工作区安装相同依赖后重复上面的命令。

```sh
git worktree add --detach ../pr8-before 61aab24edbbd3e6e4447eb460ee142daf289d72f
cp desktop/verify-knowledge-tools.cjs desktop/verify-agent-model.cjs desktop/verify-knowledge-agent.cjs desktop/verify-knowledge-history.cjs desktop/e2e-knowledge-agent.cjs ../pr8-before/desktop/
cd ../pr8-before
```

### 1. 取得原文后停用目录

1. 桌面用例导入并解析两个目录中的《作业说明》和《课堂通知》。完成原有的目录、检索、补读、引用查看和普通对话检查。
2. 在新资料会话询问交付时间。第 8 次模型请求返回全文检索指令。第 9 次请求中确认已有“交付时间为周三”，暂缓模拟模型回应。
3. 通过真实桌面接口停用《课堂通知》所在目录，等待返回 `enabled=false`。再允许模型继续请求查询目录。
4. 检查模拟模型实际收到的请求。旧版第 10 次请求仍携带“交付时间为周三”。修复后本轮停在第 9 次，停用后新增请求数为 0。

工具测试还核对了新概览、标题、全文检索和补读都排除停用目录，其他目录仍能检索。重新启用目录不能恢复旧结果的发送权限。适配器测试绕过工具回调，直接使用过期版本发起最后一次无工具请求，原生和 JSON 模式均应在网络调用前拒绝。新会话或新版本也不能自动带入旧回答中的摘录。

### 2. 未查正文就给出作业截止时间

1. 准备一份可检索的物理资料，提问“物理作业什么时候截止？”。
2. 让模型跳过检索，或仅调用 `knowledge_catalog`，返回 `{"answer":"作业周五晚上九点截止。","citations":[]}`。
3. 旧版直接输出虚构的时间。修复后提示“AI 生成的回答未查到出处”，不展示“周五”或“九点”，不创建引用。故意让模型报错资料数量，显示值也必须与本地目录一致。

此检查保证正文回答关联本轮实际摘录，并核验引用能否定位。它不能判断模型对原文的每个推断是否正确。

### 3. 取消 A，正常完成 B，再发送 C

1. 在同一个资料会话发出 A，模拟模型收到请求时触发取消。
2. 正常询问 B“这里有多少资料？”，收到“资料库中有一份资料。”。
3. 发送 C“哪些资料已解析？”，检查传给模型的历史部分。旧版包含 A、B、B 的回答。修复后仅包含 B 和 B 的回答，取消不会把 A 填回输入框。
4. 补测等待期间输入新草稿，分别模拟超时和连接错误。已完成消息和新草稿应保留。缺失回复、被其他消息打断或跨会话的记录均不能拼接成一组历史。

## 验证结果

本地环境为 Linux x86-64、Node 24.24.0、pnpm 11.25.0 和 Electron 43.3.0。桌面端使用 Xvfb。验证未使用真实模型或用户档案。

| 验证项 | 旧实现 61aab24 | 本次复测 |
| --- | --- | --- |
| 四个针对性测试文件 | 22 项通过，15 项失败 | 37 项全部通过 |
| 桌面端中途停用目录 | 第 10 次请求仍包含停用原文 | 只发出前 9 次请求 |
| `pnpm module:assistant:test` | 47 项通过 | 59 项通过 |
| `pnpm module:knowledge:test` | 182 项通过 | 184 项通过 |
| `pnpm test` | 77 个脚本通过 | 78 个脚本通过 |

首次对照只加入了 13 个新用例，全部在旧实现失败。追加目录展示用例和最后一轮的版本断言后，在同一旧提交上重跑，最终有 15 项失败。修复后原有断言和新增检查全部保留。首次对改动文件执行严格 Oxlint 时，目录统计的类型和模拟模型的写法产生 5 条报错。补充类型校验并调整测试夹具后复测通过。

`pnpm typecheck`、`pnpm module:check`、`pnpm desktop:renderer` 和 `git diff --cached --check` 通过。构建仍提示部分原有模块同时被静态和动态导入。这里记录的是本地验证结果，Windows 验证以 GitHub Actions 为准。
