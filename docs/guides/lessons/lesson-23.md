# 第 23 课跟随开发指南：Agentic Search 与企业知识库

> [← 上一课：第 22 课](./lesson-22.md) · [返回总指南](../README.md) · [下一课：第 24 课 →](./lesson-24.md)

| 项                | 内容                                                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本课目标**      | 建设企业知识库管理与 `pgvector` 混合检索（`search_documents` / `read_document`），让 Agent 在普通 Chat 内自主跨业务域多轮检索正式指标、企业制度、历史产物与外部材料，交付带来源引用的循证经营意见 |
| **唯一 SDD 目录** | `mai-specs/973-lesson-23-agentic-search`                                                                                                                                                          |
| **在线图解方案**  | https://shanggqm.github.io/compass/resources （左侧选第 23 课，含主方案与知识库检索方案）                                                                                                         |
| **涉及子系统**    | `apps/web`（知识文档上传/分段编辑/向量索引、`web/main` 迁移）、`apps/agent`（`documents/` Embedding 接口、文档检索与回读工具、引用交付）、`contracts`                                             |
| **数据库变更**    | **Web `0008 → 0010`**（`0009_document_vectors.sql`、`0010_knowledge_library.sql`，需要 `pgvector` 扩展）；Agent 保持 `0018`                                                                       |
| **前置基线**      | 个人 `my/L22-done`（本课完成后，远端已有官方检查点 `lesson-23-checkpoint-20261122` 可作完整对照）                                                                                                 |

---

## Step 1：确认起点与代码分支

```bash
git status -sb
git tag -l "my/L*"
```

> 如果想直接查看第 23 课完成后的完整参考实现，可在 `../compass-ref` 查看 `lesson-23-checkpoint-20261122`。

---

## Step 2：本课环境变量（`.env`）与模型依赖

### 2.1 本课新增 `.env` 变量

```dotenv
# 指定用于 text-embedding-3-small（1024 维）的已启用 OpenAI Provider UUID
# 平台恰好只启用 1 个 vendor=openai Provider 时可留空自动选用；启用多个 OpenAI Provider 时必须显式填写
# COMPASS_EMBEDDING_PROVIDER_ID=<OpenAI Provider UUID>

# Web 托管文档根目录与版本钉选目录（按需配置绝对路径）
COMPASS_DOCUMENTS_ROOT=
COMPASS_DOCUMENTS_PIN_DIR=
```

### 2.2 Embedding 配置说明（详见 [模型接入指南 · 第五节](../model-providers.md#五第-23-课起知识库向量检索embedding专项配置)）

- 若手头有支持 `text-embedding-3-small`（1024 维）的 OpenAI 官方或兼容端点，配通后文档检索启用 `retrievalMode: "hybrid"`（向量 + 词法融合）。
- 若暂未配置 OpenAI Embedding，系统不会报错，自动平滑降级为 `retrievalMode: "lexical"` 词法检索，不影响本课其余验收。

---

## Step 3：本课数据库结构、迁移 SQL 与知识库数据导入

- **Web 主库（`web/main`：`0008 → 0010`）**：
  - `0009_document_vectors.sql`（创建 `web.document_vectors`，并由供应账号在 `public` 安装 `vector` 扩展）
  - `0010_knowledge_library.sql`（创建 `web.knowledge_base`、`web.knowledge_file`、`web.knowledge_chunk`）
- **Agent 主库（`agent/main`）**：本课无新迁移（保持 `0018_semantic_cleanup`）。
- **必须先执行 `db:provision -F web` 安装 `pgvector` 扩展，再迁移与导入课堂知识库**：

```bash
# 1. 确保本地 PG 镜像支持 pgvector（Compose 默认使用 pgvector/pgvector:pg17），先供应扩展再校验迁移
pnpm db:provision -F web
pnpm db:sql -F web && pnpm db:sql:check -F web
pnpm db:migrate -F web

# 2. 导入华东跨源诊断课堂知识库（启动服务或完成迁移后执行）
uv run --env-file .env python examples/showcases/lesson-23-east-gmv-rag/import_library.py
```

---

## Step 4：读懂本课设计并准备 SDD 规格上下文

### 4.1 必读文档

从 `../compass-ref/mai-specs/973-lesson-23-agentic-search/` 阅读：

1. `BRIEF.md`
2. `design/TECH_DESIGN.html` 与 `design/VECTOR_SEARCH.html`（双图解必看）
3. `spec/PRD.md`（6 项 AC）
4. `design/TECH_DESIGN.md`、`design/VECTOR_SEARCH.md`、`design/EVIDENCE.md`、`design/RETAIL_CASE.md`、`design/CODE_DESIGN.md`、`design/CHAT_PROTOTYPE.html`
5. `test/ACCEPTANCE.md`

### 4.2 复制当课 SDD（路径 B 使用）

```bash
mkdir -p mai-specs/973-lesson-23-agentic-search
cp ../compass-ref/mai-specs/973-lesson-23-agentic-search/BRIEF.md \
   mai-specs/973-lesson-23-agentic-search/
cp -R ../compass-ref/mai-specs/973-lesson-23-agentic-search/spec \
      ../compass-ref/mai-specs/973-lesson-23-agentic-search/design \
      ../compass-ref/mai-specs/973-lesson-23-agentic-search/test \
      mai-specs/973-lesson-23-agentic-search/
# 注意：不要复制 dev/IMPLEMENTATION.md 与 review/code_review.md
```

---

## Step 5：动手实现（路径 A / 路径 B）

### 推荐分批实施顺序（4 批）

1. **批次 1（Web 知识库数据层与管理台）**：落地 `0009`～`0010` 迁移、`pgvector` 供应、知识文档上传（Markdown/TXT/文本型 PDF，≤5 MB）、分段编辑/启停与向量更新。
2. **批次 2（Agent Embedding 桥接与检索工具）**：实现 `/v1/models/knowledge-embeddings` 受信向量接口、`search_documents`（hybrid/lexical 融合与降级）与 `read_document`（按段与相邻段回读）。
3. **批次 3（跨源循证编排与来源引用）**：打通指标查询 + 知识库 + 历史产物 + 外部资料的自主多轮补查，并在回答中输出可追溯的角标引用。
4. **批次 4（契约同步与 Web 引用抽屉 UI）**：运行 `pnpm contracts`，落地知识文档管理页、Chat 引用角标点击查看原文段落与权限复核。

### 可直接复制的启动 Prompt（路径 B）

```text
请先阅读根 AGENTS.md、docs/database-migrations.md、docs/ui-style-guide.md 与 mai-specs/973-lesson-23-agentic-search/（BRIEF.md、spec/PRD.md、design/TECH_DESIGN.md、VECTOR_SEARCH.md、EVIDENCE.md、RETAIL_CASE.md、test/ACCEPTANCE.md）。
请对比当前工作区代码提出 4 个分批实施计划供我确认；确认后调用 /my-implement-code 逐批落地，同步 Web 迁移 SQL 与前后端契约，最后调用 /my-review-code 审查。
```

---

## Step 6：启动、验收、调优与打 Tag

### 6.1 工程门禁与启动

```bash
pnpm contracts
pnpm contracts:check
pnpm db:provision -F web
pnpm db:migrate
pnpm format
pnpm check
pnpm build

pnpm start
pnpm smoke --memory
```

### 6.2 本课业务验收要点（E2E 参考：`apps/web/tests/e2e/knowledge-catalog.spec.ts`、`search-citations.spec.ts`）

1. **知识文档管理与向量化**：在「管理与治理 → 数据与语义 → 知识文档」上传一份 Markdown 制度文档，编辑其中一段并保存，验证分段版本号递增、停用某段后不再被检索命中。
2. **跨源自主诊断（对照 `RETAIL_CASE.md` 与 `ACCEPTANCE.md`）**：发送需要同时结合零售数据与企业制度（如华东区重启政策 v1 vs v2 冲突、预算纪要、门店返利）的复杂经营问题，确认 Agent 自主完成多轮 `search_documents` + `read_document` + 指标取数，并正确识别过期政策 v1 与生效政策 v2。
3. **来源引用与权限隔离**：点击回答中的引用角标打开原文段落详情；验证跨工作区成员无法检索未授权知识库。

### 6.3 复盘对照与保存个人检查点

对比 `lesson-23-checkpoint-20261122`，重点复盘：**为什么由 Agent 自主决定多轮检索与回读（Agentic Search）而不是固定一次 Top-K 塞满上下文、如何在混合检索中平衡词法精确匹配与向量语义召回、引用原文为何必须在打开时实时复核权限**。完成后打标签：

```bash
git add -A
git commit -m "feat(practice): 完成第 23 课 Agentic Search 与企业知识库"
git tag my/L23-done
```

> [← 上一课：第 22 课](./lesson-22.md) · [返回总指南](../README.md) · [下一课：第 24 课｜动态上下文选择与压缩 →](./lesson-24.md)
