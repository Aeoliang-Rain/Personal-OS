# Knowledge

运行 `pnpm module:preview`，选择 **Knowledge**。预览使用真实资料浏览器、正文检索、作业确认和托管资料界面，数据由合成端口提供。可改变合成资料状态，检查失效、解析失败和索引异常。

| 位置 | 用途 |
| --- | --- |
| `manifest.ts`、`renderer.ts` | 静态注册、外部索引界面、引用入口和托管资料界面 |
| `index.ts`、`contracts/` | 文件和资料检索、课程筛选、引用、作业来源、托管 DTO |
| `main.ts`、`main/knowledge-manager.ts` | 桌面运行入口、独立资料库调度与生命周期 |
| `main/parser/`、`main/workers/` | 格式检测、解析和检索 Worker |
| `main/assignment/`、`main/citation/` | 作业候选、页码、引用及版本校验 |
| `main/managed-materials.cjs` | 个人库托管键和文件操作，复用主进程保存队列 |

新增解析格式时，从 `contracts/parser/document-types.ts` 中的格式标识和 `main/parser/document-parser.ts` 的分发开始。将合成测试文件接入 `desktop/verify-knowledge-parser.cjs`。正文与引用使用文件散列、解析版本、文本位置和内容指纹。

```powershell
pnpm module:check
pnpm module:knowledge:test
```

集成命令创建临时 SQLite、合成 PDF 和隔离目录，执行真实文件扫描、解析、检索、资料移动及来源失效测试。浏览器预览和真实 Electron 验收见 [M6 工程报告](../../.ai/reports/PERSONAL-OS-M6-KNOWLEDGE-REPORT.md)。

## 资料问答工具

Assistant 通过 `KnowledgeDesktopApi.knowledgeTool` 调用主进程的 `qishi:knowledge:tool`。所有已启用、可访问且已扫描的外部目录共同组成一个知识库。宿主和模型都无需指定目录。概览依据上次索引快照统计，工具不扫描目录、不解析新文件，也不写入任务或资料。正文摘录和最终引用只采用能在已启用目录中重新核验的原件。

| 工具 | 行为 |
| --- | --- |
| `knowledge_catalog` | 按文件内容去重，返回数量、可检索数量、前 10 个课程及类别的计数。指定课程名、类别、标题关键词或条数时附最多 10 份资料的元数据。 |
| `knowledge_search` | 最多 3 条关键词查询，按课程和类别限定候选文件后，每条查询在全库统一排名，交替取各组结果并合并重叠命中，最多 8 条摘录。 |
| `knowledge_read` | 从本轮已核验的证据向前、向后或向两侧读取同一页，默认 720 个 Unicode 码点，最多 1200 个。每段至多 240 个码点，可独立核验。 |

宿主只向模型传入概览、标题、页码、摘录及临时编号。原始文件身份与定位信息保留在本地。回答采用的引用由宿主调用 `createCitation(source)` 再次核验后保存。任一已启用目录中的相同内容副本均可作为来源，暂停目录中的副本不参与核验。无存储格式变更。

每次调用的结果都带有本地字段 `accessRevision`。添加、移除、启停或重扫任一目录成功后，以及资料服务重启后，旧版本都会失效。主进程在发送资料上下文前同步核对版本，模型看不到该字段。

宿主重组上下文时可调用只读接口 `checkKnowledgeContext`，每批最多核验 24 条已保存的引用和 24 条本轮摘录。同一文件在一批中只核验一次文件内容，每个片段单独检查位置和指纹。接口返回当前版本、有效历史引用的文件名和原文短摘录，以及与本轮摘录顺序一致的当前文件名。失效摘录对应 `null`。这个接口不注册为模型工具。

使用 `node --test desktop/verify-knowledge-tools.cjs` 在临时目录验证 SQLite 检索、跨目录排序、停用与失效来源及引用定位。
