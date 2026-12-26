# 资料问答回归记录

[PR #8 的评审](https://github.com/Alexstraza-0126/Personal-OS/pull/8#pullrequestreview-6516199706)涉及目录停用、无依据的回答和中断后的消息回放。以下用例只使用临时档案、合成文件和本地模拟模型，无需配置真实密钥。

## 复现方法

使用 Node 24，按仓库指南安装依赖和 Electron。在仓库根目录运行以下命令。最后一条需要图形环境，Linux 可使用 Xvfb。

```sh
node --test desktop/verify-knowledge-tools.cjs desktop/verify-agent-model.cjs desktop/verify-knowledge-agent.cjs desktop/verify-knowledge-history.cjs
pnpm desktop:renderer
node desktop/e2e-knowledge-agent.cjs
```

对比旧版本时，请在单独的工作区运行。以下命令从当前分支根目录执行，只替换测试文件，保留对应版本的业务代码。在新工作区按仓库指南安装依赖。

```sh
git worktree add --detach ../pr8-before 61aab24edbbd3e6e4447eb460ee142daf289d72f
git -C ../pr8-before restore --worktree --source=37b77eb -- desktop/verify-knowledge-tools.cjs desktop/verify-agent-model.cjs desktop/verify-knowledge-agent.cjs desktop/verify-knowledge-history.cjs desktop/e2e-knowledge-agent.cjs
git worktree add --detach ../pr8-before-edit 37b77eb4abcd06895d2005d1227d6497a0ff9e7c
git -C ../pr8-before-edit restore --worktree --source=a082ecd -- desktop/verify-knowledge-history.cjs
git worktree add --detach ../pr8-before-filter a082ecd
cp desktop/verify-knowledge-tools.cjs desktop/verify-agent-model.cjs desktop/verify-knowledge-agent.cjs desktop/verify-knowledge-history.cjs desktop/e2e-knowledge-agent.cjs ../pr8-before-filter/desktop/
```

在 `../pr8-before` 重复上面三条验证命令，复现最初的评审问题。在 `../pr8-before-edit` 运行 `node --test desktop/verify-knowledge-history.cjs`，单独复现停止与编辑行为。在 `../pr8-before-filter` 重复上面三条验证命令，对比整轮中断与逐项过滤。

### 1. 检索中或生成回答后停用目录

1. 桌面用例导入两个目录，解析《作业说明》和《课堂通知》。完成原有的目录检索、补读、引用查看、普通对话和失效回看后，恢复《作业说明》的合成原文。
2. 第 8 次请求同时检索交付时间和要求。第 9 次请求已包含两份资料的摘录。暂缓模拟模型回应，停用《课堂通知》所在目录，等待返回 `enabled=false`。
3. 让模拟模型把“周三交付”写进下一次工具参数。检查实际到达模型的请求。最初的 `61aab24` 会重发停用原文，`a082ecd` 会中断整轮。
4. 修复后本轮恰好续发一次。第 10 次请求保留原问题，概览只统计一份资料。原工具参数、停用目录名、文件名和“周三”都没有发送。《作业说明》摘录沿用原证据编号，生成的引用能打开原文。
5. 第 14 至 16 次请求验证跨轮行为。重新启用通知目录，在新会话只引用《作业说明》回答问题，再次停用通知目录后追问。概览从两份更新为一份，已生成且来源有效的作业问答仍在模型历史中。

历史测试还覆盖全部来源失效、多个来源混合、同一文件存在不同名称的可用副本。程序不会根据句号猜测回答中哪一句属于哪份资料。引用不完整或文件名变化时，仅保留有效摘录。原记录仍能在本地查看。目录全部停用时不再发送模型请求。

工具测试核验目录列表、标题、正文检索和补读均排除停用目录。最后的发送检查覆盖原生和 JSON 两种模式。另有用例在核验和刷新概览之间连续停用两个无关目录，验证仍可用的片段能接续问答。普通网络错误不能触发自动重发。

### 2. 未查正文就给出作业截止时间

1. 准备一份可检索的物理资料，提问“物理作业什么时候截止？”。
2. 让模型跳过检索，或仅调用 `knowledge_catalog`，返回 `{"answer":"作业周五晚上九点截止。","citations":[]}`。
3. 旧版直接输出虚构的时间。修复后提示“AI 生成的回答未查到出处”，不展示“周五”或“九点”，不创建引用。故意让模型报错资料数量，显示值也必须与本地目录一致。

此检查保证正文回答关联本轮实际摘录，并核验引用能否定位。它不能判断模型对原文的每个推断是否正确。

### 3. 区分主动停止、编辑重发与异常取消

1. 在同一会话发出 A。桌面用例第 11 次请求抵达模拟模型后暂停响应。点击「停止生成」，确认模型请求的 `AbortSignal` 已中止，页面上仍有 A。
2. 发送“继续”。检查第 12 次请求的历史部分，包含 A 和“已停止生成。”。旧版 `37b77eb` 会删除 A，无法接续。新实现仅保留用户文本和状态，不复用中断的工具数据。
3. 模型根据本地目录展示概览。点击“继续”旁的「编辑」，输入新草稿后「取消编辑」，确认模型请求数和本地聊天记录均未改变。
4. 再次编辑“继续”，改成“只统计剩余资料数量”，点击「重新发送」。第 13 次请求包含 A、停止标记和新问题，不包含“继续”或对应的概览回复。读取桌面存储，确认只有目标问答被替换。
5. 使用历史测试补测编辑已停止的提问、两轮完全相同的提问、原回复带有引用、输入框有新草稿，以及跨会话或过期的编辑请求。编辑通过本地轮次编号定位，不能靠文本匹配。
6. 普通请求取消、连接错误、超时和切换档案不会标注为用户主动停止。对未完成的 A 触发普通取消，再完成 B、发送 C。最初版本会在 C 的历史中重新带出 A，修复后仅保留 B 和 B 的回答。未配对、被其他消息打断或跨会话的记录不能拼成一轮。

## 验证结果

本地环境为 Linux x86-64、Node 24.24.0、pnpm 11.25.0 和 Electron 43.3.0。桌面端使用 Xvfb。验证未使用真实模型或用户档案。

| 验证项 | 对照版本 | 本次复测 |
| --- | --- | --- |
| 四个针对性测试文件 | a082ecd 通过 43 项，新增 12 项全部失败 | 55 项全部通过 |
| 停止和编辑的历史测试 | 37b77eb 通过 3 项，新增 6 项全部失败 | 9 项全部通过 |
| 桌面端中途停用目录 | 61aab24 重发旧片段，a082ecd 中断整轮 | 第 10 次请求只含仍可用的资料 |
| 桌面端停止与编辑 | 37b77eb 停止后无法再找到提问 A | 第 11 至 13 次请求和保存的历史均符合预期 |
| `pnpm module:assistant:test` | a082ecd 通过 65 项 | 74 项通过 |
| `pnpm module:knowledge:test` | a082ecd 通过 184 项 | 187 项通过 |
| `pnpm test` | 77 个脚本通过 | 78 个脚本通过 |

逐项过滤的首次桌面对照在第 10 次请求失败，预期续发一次，实际为零次。联调时又发现同内容副本改名后旧回复中可能带出原文件名，以及核验期间再次停用目录会中断问答。全库首轮运行遇到连续停用的新增用例失败。改用当前副本标题核验，并增加有次数限制的重新核验，两项回归通过。

首轮评审对照只加入了 13 个新用例，全部在旧实现失败。追加目录展示用例和最后一轮的版本断言后，在同一旧提交上重跑，最终有 15 项失败。修复后原有断言和新增检查全部保留。首次对改动文件执行严格 Oxlint 时，目录统计的类型和模拟模型的写法产生 5 条报错。补充类型校验并调整测试夹具后复测通过。

停止与编辑用例首次联调发现，模拟模型对编辑后的问题返回了无引用的自由文本，触发了原有证据检查。改为按目录协议返回 `@count` 后通过。桌面测试首次复现时因测试入口目录和 Electron 回调参数定位失败，校正后在旧版复现了停止后提问消失的问题。改动文件严格 Oxlint 检查中，`app/page.tsx` 的 19 条原有诊断与本次修改前一致，无新增诊断。

`pnpm typecheck`、`pnpm module:check`、`pnpm desktop:renderer` 和 `git diff --cached --check` 通过。构建仍提示部分原有模块同时被静态和动态导入。这里记录的是本地验证结果，Windows 验证以 GitHub Actions 为准。
