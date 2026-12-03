# Compass 第 14 课之后逐课跟随开发指南

本文面向《企业级Agent工程架构实战营》学员，提供从第 14 课完成节点（`compass/L14-complete`）起步、使用 `my-ai-infra` 逐课完成 Compass 后续能力开发、验收与调优的完整操作手册。

> 如尚未完成本地软件环境、`.env` 密钥配置、PostgreSQL 应用库/零售业务库初始化、模型接入与第 14 课 Langfuse 观测联调，请先完成上篇：[Compass 第 14 课前完整环境搭建与系统跑通指南](./pre-lesson-14-setup-guide.md)。
>
> 配套速查手册：[第 15～30 课跨课增量环境与检查点切换手册](./lesson-15-to-30-env-upgrade-guide.md)（直切 `lesson-23`～`lesson-30` 检查点必看） · [模型供应商接入、路由与成本控制实战指南](./model-provider-setup-guide.md)。

---

## 30 秒看懂：怎么开始动手

很多同学在课后练习时容易在“课程官网、GitHub 里的 `mai-specs/`、老师最新源码”三个信息源之间来回切换，把大量精力耗在拼接上下文上。这套逐课跟随机制可以浓缩为三条核心原则：

1. **固定起点**：由于远端仓库在第 15～22 课缺少独立完成 tag，统一从第 14 课远端检查点 **`compass/L14-complete`** 切出个人开发分支，按课次顺序持续累加开发；第 23～30 课已有连续的远端检查点 tag，支持随时对齐或单课切入。
2. **双视角工作区**：主工作目录停留在自己的开发分支（从 `compass/L14-complete` 起步），另外挂一个只读参考目录指向 `origin/main` 用来阅读当课 `mai-specs/` 规格文档和查阅老师参考实现，避免“切回旧 tag 看不到后续 spec，留在 main 又全是写好的代码”。
3. **两条实践路径二选一**：
   - **路径 A（完整 SDD 深度实践）**：先读当课背景、需求与图解方案理解设计，再自己用 `my-ai-infra` 从立项、PRD、技术设计、方案评审一路走到代码实现与验收，最后与老师方案和代码对照复盘。
   - **路径 B（复用当课 SDD 直接实现与调优）**：不想把时间花在重复整理上下文和写 spec 的同学，先读懂老师提供的当课 SDD 核心设计，直接复制当课 `mai-specs/` 规格到自己的开发分支，用 `my-ai-infra` 驱动 AI 实现代码，把主要精力放在**架构理解、代码把关、真实环境验收与效果调优**上。

```mermaid
flowchart LR
  A["1. 切出开发分支\n(基线: compass/L14-complete\n或前置 checkpoint)"] --> B["2. 读懂当课设计\n(官网图解 / TECH_DESIGN.html)"]
  B --> C{"选择当课实践路径"}
  C -->|路径 A: 完整 SDD| D["/my-create-feature → PRD → Design\n→ Review → Test Plan → Implement"]
  C -->|路径 B: 复用 SDD| E["复制当课 BRIEF/PRD/TECH_DESIGN\n直接调用 /my-implement-code"]
  D --> F["3. 工程门禁与真实业务验收\n(contracts / migrate / check / 实测调优)"]
  E --> F
  F --> G["4. 与老师参考实现复盘\n并打个人本地 Tag (如 my/L15-done)"]
  G --> H["进入下一课"]
```

---

## 一、厘清三个信息源的分工

动手前先把三个信息源的定位区分清楚，做到“什么阶段只看对应的信息源”：

| 信息源                       | 访问入口                                                                                                                                                                                                                                   | 定位与作用                                                                                                                                                                                          | 什么时候看                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **课程在线文档**             | [课程地图](https://shanggqm.github.io/compass/course) · [随课技术方案](https://shanggqm.github.io/compass/resources) · [学习指南](https://shanggqm.github.io/compass/learning) · [脚手架说明](https://shanggqm.github.io/compass/scaffold) | 看整门课的能力拼图、技术选型背景，以及按课号整理的图解版技术方案。其中 `/course` 为课程总大纲视图，实际落地到 Compass 工程的规格以 `/resources` 与仓库 `mai-specs/` 为准。                          | **动手前 15～20 分钟**：快速建立全局认知，搞懂本课要解决什么问题、为什么这样设计。                                   |
| **GitHub 仓库 `mai-specs/`** | `origin/main` 分支下的 `mai-specs/NNN-lesson-XX-*/`                                                                                                                                                                                        | **当课唯一 SDD 规格真源**。包含需求简报（`BRIEF.md`）、产品规格（`spec/PRD.md`）、技术方案（`design/TECH_DESIGN.md` / `.html`）、专项设计、评审结论（`review/`）与测试计划（`test/TEST_PLAN.md`）。 | **开发与验收全过程**：作为你写方案的对照基准（路径 A），或作为 AI 直接实施的规格输入（路径 B）。                     |
| **老师最新源代码与检查点**   | `origin/main` 与 `lesson-XX-checkpoint-*` tag，以及 `docs/lesson-*.md` 运行说明                                                                                                                                                            | 完整可运行的参考答案与阶段检查点。                                                                                                                                                                  | **卡点排查 / 课后复盘 / 跳课切入**：实现遇阻查具体配置或接口写法；做完后对照架构取舍；需要跳到后续课次时作为新基线。 |

### 一个典型课次 `mai-specs/` 目录里该看哪些文件？

进入任意一课的 `mai-specs/NNN-lesson-XX-*/` 目录，按以下优先级阅读，避免在零散草稿里迷失：

1. **`BRIEF.md`**（必看）：1 分钟看清本课一句话目标、涉及子系统、关键架构决策和文档索引。
2. **`design/TECH_DESIGN.html`**（强烈推荐人读）：离线图解版技术方案，结构直观，最适合用来理解架构全貌。
3. **`spec/PRD.md`**（必看）：明确业务场景、功能边界与可判定的验收标准（AC）。
4. **`design/TECH_DESIGN.md`** 及本课专项设计文档（给 AI 实施的核心输入）：如第 19 课的 `HITL_DESIGN.md`、第 21 课的 `PROMPTOPS_TECH_DESIGN.md`、第 22 课的 `RETAIL_SEMANTIC_ASSETS.md`、第 23 课的 `VECTOR_SEARCH.md`、第 27 课的 `TOOL_CONTRACTS.md`、第 29 课的 `SKILL_SOP_AND_TUNING.md` 等。
5. **`test/TEST_PLAN.md` 或 `test/ACCEPTANCE.md`**（验收对照）：按业务场景逐条验证，确保系统真正跑通。
6. **`context/` 与 `IMPLEMENTATION.md` / `review/code_review.md`**（按需参考）：`context/` 是老师备课调研和课程提纲；`IMPLEMENTATION.md` 与 `code_review.md` 是老师代码写完后的交付证据记录，复现阶段可用来核对踩坑点，但**给 AI 当实施输入时务必隔离（详见第三节路径 B 说明）**。

---

## 二、一次性基线准备（从 `compass/L14-complete` 起步）

下面步骤只需在开始第 15 课之前执行一次。完成之后，你就有了一个干净、可运行、且随时可查阅最新 SDD 规格的工作环境。

### Step 1：拉取仓库与全部远端 Tag，建立“主开发目录 + 只读参考目录”

> **为什么要建一个只读参考目录（`git worktree`）？**
> 当你在主目录切到 `compass/L14-complete` 后，主目录里的 `mai-specs/` 只包含到第 14 课（`990`～`999`）的文档，还没有第 15～30 课的 spec。使用 `git worktree` 在旁边挂一份 `origin/main` 只读目录，零额外克隆成本，打开文档、复制当课 SDD、对照老师代码都只需一秒。

```bash
# 1. 克隆仓库并拉取全部标签（已有本地仓库直接执行 git fetch）
git clone https://github.com/shanggqm/compass.git
cd compass
git fetch --all --tags

# 2. 确认远端检查点标签已同步
git tag -l

# 3. 基于第 14 课完成节点，创建自己的长期练习分支
git checkout -b my-practice compass/L14-complete

# 4. 在同级目录挂载一份指向 origin/main 的只读参考目录（用于随时查看第 15~30 课 spec 和老师代码）
git worktree add --detach ../compass-ref origin/main
```

目录结构形成后非常清晰：

- `compass/`：你的**主开发目录**（当前在 `my-practice` 分支，基线为 `compass/L14-complete`，在这里写代码、跑服务、做提交）。
- `compass-ref/`：老师的**只读参考目录**（指向 `origin/main`，只读不改；后续老师更新课程后，在 `compass/` 里执行 `git fetch origin` 并在 `compass-ref/` 执行 `git checkout origin/main` 即可同步最新 spec）。

> 如果习惯单目录操作，不想建 `worktree`，也可以在每课开始时直接从 `origin/main` 检出目标课次的 `mai-specs/` 目录（见第三节命令）。

### Step 2：确认前期（1～14 课）工具与数据准备就绪

在 `compass/` 根目录逐项核对：

1. **基础运行环境**（版本以根目录 `.node-version`、`.python-version` 和 `package.json` 为准）：
   - macOS / Linux；Windows 统一使用 **WSL2**，所有命令在 WSL2 内执行。
   - Node.js 24（`24.12.0`）、pnpm `11.3.0`、uv `0.13.0`（Python `3.13` 由 uv 自动管理）。
   - Docker Desktop / Docker Engine 已启动且 Compose 可用。
2. **安装并接入 `my-ai-infra`**（重要：仓库里追踪了 `.my-ai-infra.json`，但本地 `.agents/skills/my-*` 需要由 `mai init` 安装）：
   ```bash
   # 全局安装（已安装可执行 mai upgrade 更新到最新版）
   npm install --global @easyuseai/my-ai-infra

   # 在 compass 根目录初始化，按提示选择你使用的 AI Coding 工具（Codex / Claude Code / Cursor 等）
   mai init

   # 检查 SDD Skill 是否全部就绪
   mai doctor
   ```
   `compass/L14-complete` 中的 `.my-ai-infra.json` 默认启用了完整 SDD Skill 套件：`my-create-feature`、`my-create-prd`、`my-create-design`、`my-review-design`、`my-create-test-plan`、`my-implement-code`、`my-review-code`、`my-auto-feature`、`my-auto-design`、`my-simple-feature`、`my-init-repo-memory`。
3. **准备合成零售诊断数据**（第 15 课起 Agent 真实业务查询需要用到）：
   ```bash
   # 先确认已安装 Git LFS（https://git-lfs.com/）
   git lfs install
   git lfs pull --include="data/retail/compass-retail.sql.gz" --exclude=""
   pnpm data:prepare
   ```
   详细导入与只读账号初始化步骤见 [零售数据包说明](../data/retail/README.md) 与 [业务数据操作说明](./data-seeding.md)。

### Step 3：跑通 L14 基线并打下个人起点 Tag

> **命令差异提示**：在 `compass/L14-complete` 节点，启动工程使用 **`pnpm dev`**（`pnpm start` / `pnpm stop` / `pnpm restart` 是在第 20 课多副本与 Scheduler 引入后新增的脚本）。

```bash
# 1. 创建本地环境配置（已有 .env 时保留原配置）
cp -n .env.example .env

# 2. 安装前端与 Python 依赖并生成契约
pnpm install --frozen-lockfile
pnpm setup
pnpm doctor

# 3. 启动本地 PostgreSQL（宿主机端口 55432）并初始化 Web / Agent 应用库
pnpm db:up
pnpm db:provision -F web
pnpm db:provision -F agent
pnpm db:migrate
pnpm db:seed

# 4. 创建本地平台管理员账号（按提示输入密码）
pnpm db:manage -F web -- create-user \
  --login-name local.admin \
  --display-name 本地管理员 \
  --platform-admin true

# 5. 启动应用（Home 8101 / Web 8100 / Agent 8102 / Memory 8103）
pnpm dev
```

新开一个终端执行基线验收：

```bash
pnpm smoke
```

再完成两项快速确认：

- 打开 <http://127.0.0.1:8100/login>，用 `local.admin` 登录。
- 进入「平台管理 → Agent 与模型」，配置并测试至少一个**支持 Tool Calling 的主生成模型**和一个**轻量分类模型**（路由用），在分析 Chat 发送一条测试消息确认链路畅通。
- 如需本地可观测（第 14 课已内置，第 26 课也会复用），可执行 `pnpm observability init && pnpm observability up`，访问 <http://127.0.0.1:8104>。

确认 L14 基线完全可运行后，给自己打一个干净起点标签：

```bash
git tag my/L14-baseline
```

---

## 三、单课标准跟随工作流（每课按此循环）

从第 15 课开始，每一课都遵循相同的四步节奏：**先懂设计 → 选路径实施 → 验收与调优 → 复盘打标签**。

### Step 0：每课开始前的 20 分钟（先建立架构心智，不要一上来就让 AI 写代码）

1. 在下文的「第四节：第 15～30 课逐课总览表」中找到本课对应的 `mai-specs/NNN-lesson-XX-*/` 目录。
2. 在浏览器打开本课图解方案：
   - 在线地址：`https://shanggqm.github.io/compass/resources`（左侧选择对应课号）
   - 或直接双击打开本地只读目录里的 `../compass-ref/mai-specs/NNN-lesson-XX-*/design/TECH_DESIGN.html`。
3. 读完后用 3 句话写下自己的理解：
   - 本课解决的核心工程问题是什么？
   - 改动落在哪些子系统（Web / Agent / Contracts / DB / Docker 基础设施）？
   - 跑完后怎么判断本课真正验收通过（核心业务场景与 AC）？

---

### 两条实现路径（按当前精力与学习目标二选一）

| 对比维度       | 路径 A：完整走 SDD 开发流程（深度实践）                                                     | 路径 B：复用当课 SDD 直接实现、验收与调优（高效复现）                                   |
| -------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **适合人群**   | 时间充裕，想完整训练“需求拆解 → 架构设计 → 评审收敛 → AI 编码”全流程的同学                  | 工作忙、不想把时间耗在重写 spec，希望把精力集中在**理解设计、跑通系统、真实调优**的同学 |
| **每课投入**   | 约 3～5 小时                                                                                | 约 1.5～2.5 小时                                                                        |
| **核心产出**   | 自己独立产出的一整套 `BRIEF` / `PRD` / `TECH_DESIGN` / 评审记录 + 可运行代码 + 验收调优记录 | 复用当课 SDD 规格 + 在自己分支跑通的完整代码 + 验收与调优记录                           |
| **最核心锻炼** | 自己做架构取舍与方案评审的能力                                                              | 快速读懂复杂系统设计、把控 AI 实施质量与真实排障调优的能力                              |

> 两套路径可以在不同课次自由混用：比如对自己最关心的核心课（如 L15 执行内核、L18 工具与沙箱、L21 Context Runtime、L27 工具动态组装、L29 Skill 体系）走 **路径 A**；其他课走 **路径 B**，保证整体进度不掉队。

---

### 路径 A：自己完整走一遍 SDD 开发流程

在你的 AI Coding 工具（Codex / Claude Code / Cursor 等，打开 `compass/` 主开发目录）中，用 `my-ai-infra` 按以下阶段推进。

#### 阶段推进顺序与对应 Skill

| 阶段          | 调用 Skill                        | 输入与做法                                                                                                                            | 人工把关重点                                                                 |
| ------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 1. 需求立项   | `/my-create-feature`              | 参考老师 `BRIEF.md` 的背景和课程目标，用自己的话描述需求，由脚本生成新的 `mai-specs/NNN-<slug>/` 骨架并登记到 `ROADMAP.md`。          | 确认需求范围、涉及子系统，不把下几课的需求提前混进来。                       |
| 2. 产品规格   | `/my-create-prd`                  | 产出 `spec/PRD.md`。可对照老师的 `PRD.md` 检查是否遗漏关键边界场景和可判定的验收标准（AC）。                                          | 重点看 AC 是否明确、可测，异常与权限边界是否覆盖。                           |
| 3. 技术设计   | `/my-create-design`               | 基于你当前分支的实际代码与 `AGENTS.md` 约束产出 `design/TECH_DESIGN.md`。**先自己产出方案，再打开老师的 `TECH_DESIGN.md` 对比差异**。 | 重点思考架构分层、数据库归属（Web/Agent 分离）、契约边界、失败恢复策略。     |
| 4. 方案评审   | `/my-review-design`               | 让 AI 以架构师视角审查你的技术方案，识别过度设计、隐含假设和迁移风险，修完再复评。                                                    | 所有阻塞级（P0/P1）风险必须收敛后再进入编码。                                |
| 5. 测试规划   | `/my-create-test-plan`            | 产出 `test/TEST_PLAN.md`，列出核心主链路、异常回退、权限校验和端到端验证步骤。                                                        | 确认测试计划包含真实接口/浏览器操作，留出真实模型验收用例。                  |
| 6. 编码实现   | `/my-implement-code`              | 严格按已评审设计分模块实现，同步完成数据库迁移、契约生成和单元测试。                                                                  | 复杂课次建议要求 AI **按模块分批实现、每批跑单测**，不要一次性改 50 个文件。 |
| 7. 代码评审   | `/my-review-code`                 | 审查改动是否偏离设计、有无越界导入或安全漏洞，修复后复查。                                                                            | 检查 `pnpm contracts:check`、数据库迁移规范和权限校验。                      |
| 8. 验收与调优 | 真实运行 + `/my-create-test-plan` | 跑通工程检查与真实业务场景，针对模型输出、Prompt、工具参数和耗时做调优。                                                              | 必须用真实页面和真实模型跑出实际证据。                                       |

#### 可直接复用的启动 Prompt（路径 A）

如果你想分阶段自己把控节奏（推荐），每阶段直接调用对应 Skill；如果想让 `my-ai-infra` 连续编排并在关键节点停下来让你确认，可以用 `/my-auto-feature`：

```text
请使用 /my-auto-feature 在当前 Compass 仓库推进第 XX 课的开发。

【本课目标】
<粘贴或用自己的话概括本课 BRIEF.md 的目标与核心能力>

【参考范围】
- 当前工作区处于我个人从 L14 演进的开发分支，请先阅读根 AGENTS.md、README.md 和当前已有源码，严格遵守 Compass 工程边界与数据库所有权规范。
- 本课参考材料位于 ../compass-ref/mai-specs/<目标Feature目录>/spec/PRD.md（仅作需求范围和验收点参考，不要直接照抄老师实现代码）。

【协作方式】
1. 按 SDD 流程推进：先完成立项、PRD 和技术设计，并在完成 /my-review-design 后暂停，把核心架构取舍、数据库迁移清单与分批实现计划给我确认。
2. 经我确认后，再分批执行 /my-implement-code、/my-review-code 与验收。
```

---

### 路径 B：直接复用当课 SDD，聚焦实现、验收与调优

如果你希望跳过“自己从头整理上下文和写 spec”，直接复现老师的设计并把精力用在编码落地、联调验收和效果调优，按以下 4 步执行。

#### Step 1：把当课 SDD 规格复制到自己的开发分支

以第 15 课（`989-lesson-15-agent-execution-kernel`）为例：

```bash
# 方式 1：已挂载 ../compass-ref 只读目录（推荐）
mkdir -p mai-specs/989-lesson-15-agent-execution-kernel
cp ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/BRIEF.md \
   mai-specs/989-lesson-15-agent-execution-kernel/
cp -R ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/spec \
      ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/design \
      mai-specs/989-lesson-15-agent-execution-kernel/
# 若该课有 test/ 或 review/design_review.md，一并复制：
[ -d ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/test ] && \
  cp -R ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/test \
        mai-specs/989-lesson-15-agent-execution-kernel/
[ -f ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/review/design_review.md ] && \
  mkdir -p mai-specs/989-lesson-15-agent-execution-kernel/review && \
  cp ../compass-ref/mai-specs/989-lesson-15-agent-execution-kernel/review/design_review.md \
     mai-specs/989-lesson-15-agent-execution-kernel/review/

# 方式 2：未挂载 worktree，直接用 git 从 origin/main 取出当课目录
# git checkout origin/main -- mai-specs/989-lesson-15-agent-execution-kernel
# rm -f mai-specs/989-lesson-15-agent-execution-kernel/IMPLEMENTATION.md \
#       mai-specs/989-lesson-15-agent-execution-kernel/review/code_review.md
```

> **非常关键的一个避坑动作（务必执行）**：
> 复制老师当课 SDD 时，**不要把老师的 `IMPLEMENTATION.md` 和 `review/code_review.md` 复制到当前分支的实施目录里**，并且如果 `BRIEF.md` 里 `Phase` 写着 `done`，先顺手改成 `dev`（或保留在 `context/teacher-reference/` 下明确标注）。
> 原因是 `my-implement-code` 与 `my-auto-design` 会读取 `BRIEF.md` 与 `IMPLEMENTATION.md` 判断当前进度；若带着老师“已完成”的交付记录，AI 容易误判当前分支已实现而跳过编码。

#### Step 2：先做一次“现状对齐”再分批实施

当你连续跟着开发到第 16、17、18… 课时，自己分支里的部分内部模块命名、迁移版本号或辅助函数可能与老师设计文档里提到的路径略有差异。先让 AI 做一次 3 分钟的现状核对，再调用 `/my-implement-code`（或 `/my-auto-design`）分批实现，成功率会高出很多。

#### 可直接复用的启动 Prompt（路径 B）

```text
我已将第 XX 课的 SDD 规格复制到 `mai-specs/<目标Feature目录>/`。
当前工作区是我自己的个人开发分支，本课代码尚未实现。请先完整阅读：
1. 根目录 `AGENTS.md` 与 `docs/database-migrations.md`（如涉及 UI 另读 `docs/ui-style-guide.md`，如涉及 Agent 工具另读 `apps/agent/AGENTS.md`）
2. `mai-specs/<目标Feature目录>/BRIEF.md`、`spec/PRD.md`、`design/TECH_DESIGN.md`（以及该目录下其他补充设计文档、`review/design_review.md`、`test/TEST_PLAN.md`）
3. 当前工作区受影响模块的现有源码。

请严格按以下两步执行：
【第一步：现状对齐与分批计划（先不要改代码）】
- 对比当前工作区代码与 `TECH_DESIGN.md`，列出任何文件结构、数据库迁移版本号或接口名称需要适配的地方。
- 将本课拆分为 3~5 个可独立验证的实施批次（例如：1. 数据库迁移与模型 → 2. Agent 核心逻辑与单测 → 3. 契约生成与 Web/BFF 接入 → 4. 端到端联调与验收）。
- 把对齐说明和分批计划发给我确认。

【第二步：确认后逐批实现与闭环】
- 使用 `/my-implement-code` 逐批落地，每批完成后运行对应应用的 lint / typecheck / test 并汇报实际结果。
- 涉及 Agent DTO 或路由变更后运行 `pnpm contracts` 和 `pnpm contracts:check`（禁止手改 `contracts/` 和 `apps/web/src/generated/`）。
- 全部批次完成后调用 `/my-review-code` 做代码审查并修复问题，最后按 `PRD.md` 的 AC 和 `TEST_PLAN.md` 协助我完成真实环境验收。
```

---

### 单课收尾的 4 个必做动作（路径 A 与路径 B 通用）

1. **跑通工程质量门禁**：
   ```bash
   # 涉及 Agent DTO / 路由变更时先同步契约
   pnpm contracts
   pnpm contracts:check

   # 涉及数据库变更时执行迁移
   pnpm db:migrate

   # 格式化、全量静态检查、单测与构建
   pnpm format
   pnpm check
   pnpm build

   # 启动服务后在另一个终端执行链路 smoke
   pnpm smoke
   ```
2. **真实环境业务验收与调优（最涨经验的环节）**：
   - 必须启动服务在浏览器真实操作，用真实模型跑完当课核心用例（可对照该课 `docs/lesson-*.md` 或 `test/TEST_PLAN.md` 里的演示问题）。
   - 刻意构造 2～3 个边界/失败场景（如参数错误、超时、权限受限、同名指标歧义、长对话超预算），观察系统怎么拦截、重试或降级。
   - 调整 Prompt、工具 Schema 描述、预算参数或路由策略，对比调优前后的回答质量、工具调用轮次与耗时。
3. **与老师实现做定向复盘**：
   - 在 `../compass-ref` 中查看老师的对应模块（或对比 `../compass-ref/mai-specs/<目录>/IMPLEMENTATION.md`），重点关注 3 个问题：
     - 老师把哪部分逻辑放进了确定性代码（Runtime/Tool），哪部分交给了模型？
     - 权限、超时、取消、故障恢复和幂等边界分别守在哪里？
     - 自己的实现在哪些地方更简洁，哪些地方漏掉了隐蔽风险？
4. **提交自己的进度并打课次 Tag**：
   ```bash
   git add -A
   git commit -m "feat(practice): 完成第 XX 课跟随实现与验收"
   git tag my/LXX-done
   ```

---

## 四、第 15～30 课逐课跟随总览表

下表对应当前仓库已交付的全部课次（第 15～30 课），按篇目排列。每课均标明了唯一 SDD 目录、补充阅读文档、核心能力目标与远端参考检查点。

### 第五篇：Agent 核心与运行系统（第 15～20 课）

> **篇目说明**：本篇远端仓库缺少 L15～L20 的独立完成 tag，推荐从 `compass/L14-complete` 起步按课次顺序连续累加；表中标注了 `origin/main` 上保留的中间参考提交供查阅。

| 课次    | 课程主题                         | SDD 规格目录（`mai-specs/`）                                                 | 重点补充文档与运行说明                                                                                                | 本课核心能力与验收重点                                                                                     | 远端参考基线 / 节点                                             |
| ------- | -------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **L15** | 搭建 Agent 执行内核              | `989-lesson-15-agent-execution-kernel`                                       | `design/STREAM_PROTOCOL.md`<br>`docs/lesson-15-agent-run.md`                                                          | 单 Agent 同步 ReAct 循环、Run/Step 控制、SSE 进度流、真实 Retail 只读查询、CSV 产物与在途终止              | 基于 `compass/L14-complete` 连续开发<br>（参考提交：`9b62205`） |
| **L16** | 受控自主执行（Plan-and-Execute） | `988-lesson-16-controlled-autonomy`                                          | `docs/lesson-16-controlled-autonomy.md`                                                                               | 同一 ReAct 循环内接入 Todo 计划、通用 `database_query`、轮次/时限/Token 预算控制与前端 Todo 浮条           | 接续个人 L15                                                    |
| **L17** | 混合编排（Workflow + Agent）     | `987-lesson-17-hybrid-workflow`<br>（延伸：`977-dynamic-workflow-subagent`） | `design/CODE_DESIGN.md`                                                                                               | JS Workflow Runner、动态工作流生成与保存复用、独立 SubAgent 调度、固定流程双入口                           | 接续个人 L16<br>（参考提交：`b7d0358`）                         |
| **L18** | 统一工具执行、MCP 与 Sandbox     | `986-lesson-18-tool-execution-sandbox`                                       | `docs/lesson-18-tool-runtime.md`                                                                                      | 统一 Tool Executor（内置工具 / 个人 MCP / OpenSandbox + NFS Python 隔离执行）、串并行批次策略与产物发布    | 接续个人 L17                                                    |
| **L19** | 持久运行、Checkpoint 与 HITL     | `985-lesson-19-durable-runtime-hitl`                                         | `design/DATA_DESIGN.md`<br>`design/REDIS_DESIGN.md`<br>`design/HITL_DESIGN.md`<br>`docs/lesson-19-durable-runtime.md` | Session/Run/Step 全量持久化、PostgreSQL Outbox + Redis Streams、刷新恢复与 Human-in-the-Loop 审批暂停/继续 | 接续个人 L18                                                    |
| **L20** | 异步调度、多副本接管与资源治理   | `984-lesson-20-production-agent-runtime`                                     | `test/FAILURE_MATRIX.md`<br>`docs/lesson-20-production-runtime.md`                                                    | Agent 多副本消费持久队列与跨实例租约接管、同镜像 Scheduler 定时任务交付、配额治理与一键 `pnpm start`       | 接续个人 L19<br>（参考提交：`d5d36e5` 为进入 L21 前的完整态）   |

### 第六篇：Context、语义与证据（第 21～26 课）

> **篇目说明**：第 21～22 课远端无独立 tag，继续累加（参考提交 `c254c17` 与 `98bda8b`）；从第 23 课起，每一课均有完整的远端 checkpoint tag。

| 课次    | 课程主题                                 | SDD 规格目录（`mai-specs/`）                   | 重点补充文档与运行说明                                                                               | 本课核心能力与验收重点                                                                                                  | 远端参考基线 / 节点                     |
| ------- | ---------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| **L21** | 系统提示词与 Context Runtime / PromptOps | `975-lesson-21-context-runtime-promptops`      | `spec/PROMPTOPS_PRD.md`<br>`design/PROMPTOPS_TECH_DESIGN.md`<br>`docs/lesson-21-context-runtime.md`  | 四类经营任务（问答/分析/看板/报告）按租户、部门、场景动态装配上下文；Web PromptOps 文件管理、单文件/整体快照发布        | 接续个人 L20<br>（参考提交：`c254c17`） |
| **L22** | 企业经营语义治理                         | `974-lesson-22-enterprise-semantic-governance` | `spec/SEMANTIC_CONTENT_PRD.md`<br>`design/RETAIL_SEMANTIC_ASSETS.md`                                 | 经营实体/术语/指标口径管理、双人审批与发布清单、Chat 同名指标澄清与授权只读取数、开放分析沉淀草稿                       | 接续个人 L21                            |
| **L23** | Agentic Search 与企业知识库              | `973-lesson-23-agentic-search`                 | `design/VECTOR_SEARCH.md`<br>`design/RETAIL_CASE.md`<br>`design/EVIDENCE.md`<br>`test/ACCEPTANCE.md` | 企业知识库向量与关键词检索、跨业务域自主补查（正式指标 + 知识库 + 历史产物 + 外部资料）与循证交付                       | `lesson-23-checkpoint-20261122`         |
| **L24** | 动态上下文选择与压缩                     | `972-lesson-24-context-selection-compression`  | `design/TECH_DESIGN.md`                                                                              | 大型工具结果按需回读原件、按当前问题选择有效历史、接近上下文水位时执行结构化压缩摘要并接回最近完整轮                    | `lesson-24-checkpoint-20261123`         |
| **L25** | 长任务上下文治理                         | `983-lesson-25-long-task-context`              | `design/PROMPT_DESIGN.md`<br>`test/SHOWCASE_REPORT.md`                                               | Goal 目标账本、跨轮自动续接、并发 Child Run 与父子上下文交接、分析 Chat 内授权执行轨迹下钻                              | `lesson-25-checkpoint-20261125`         |
| **L26** | ContextOps 与上下文安全体系              | `971-lesson-26-context-ops`                    | `spec/contextops-prototype.html`<br>`test/ACCEPTANCE.md`                                             | 复用原版 Langfuse + OTel 底座、在线安全拦截 PEP（信任边界/注入防护/脱敏）、只读 ContextOps MCP、加密快照与确定性 Replay | `lesson-26-checkpoint-20261126`         |

### 第七篇：工具治理、插件生态与场景 Skill（第 27～30 课）

> **篇目说明**：第 27～30 课每课均配有远端 checkpoint tag；第 31 课（`965-lesson-31-enterprise-mcp-gateway`）待正式节点发布后沿用同一流程跟进。

| 课次    | 课程主题                                         | SDD 规格目录（`mai-specs/`）                                                                           | 重点补充文档与运行说明                                                                             | 本课核心能力与验收重点                                                                                                                        | 远端参考基线 / 节点             |
| ------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **L27** | 内建工具体系诊断与场景化动态组装                 | `970-lesson-27-tool-diagnosis-dynamic-assembly`<br>（同期重构：`968-intent-taxonomy-global-assembly`） | `design/TOOL_CONTRACTS.md`<br>`design/TOOL_DIAGNOSIS_REPORT.md`<br>`test/TOOL_BENCHMARK_REPORT.md` | 全部 20 个工具极简单一原语 ACI 契约重构、`ActionableToolError` 自愈、常驻/场景/手动三通道确定性装配与 20 题基准评测                           | `lesson-27-checkpoint-20261128` |
| **L28** | 轻量插件市场、云端 MCP 与 Tool Search            | `969-lesson-28-custom-plugins-marketplace`                                                             | `spec/plugins-prototype.html`<br>`design/CODE_DESIGN.md`                                           | 点亮 Web「插件 → 全部插件」、云端/内网 Streamable HTTP MCP 接入、双轨自动化机审质检、默认延迟发现的 `tool_search` 机制与全链路观测            | `lesson-28-checkpoint-20261129` |
| **L29** | 场景 Skill（上）：渐进式加载与归因 Skill 调优    | `967-lesson-29-skill-loader-attribution-skill`                                                         | `design/SKILL_SOP_AND_TUNING.md`<br>`design/SKILL_BENCHMARK_REPORT.md`                             | 内置 Skill L1–L3 三级渐进式加载、PromptOps/NAS/Sandbox 不可变代次同步、四维触发（含输入框 `/` 指定）、多模态归因产物与 12 题量化调优          | `lesson-29-checkpoint-20261201` |
| **L30** | 场景 Skill（下）：脚本协同、文件自进化与高管看板 | `966-lesson-30-self-evolving-dashboard-skill`                                                          | `spec/dashboard-skill-prototype.html`<br>`test/EVALUATION.md`                                      | 点亮 Web「看板」与「报告空间」、声明式 `DashboardSpec` 引擎、沙箱只读挂载 `scripts/` 硬校验、工作区 `learned/` 受控文件自进化与高管看板 Skill | `lesson-30-checkpoint-20261202` |

---

### 重要补充：如何看待 `mai-specs/` 里 8 个非课次编号的 Feature？

在浏览 `mai-specs/` 时，你会看到除了 `lesson-XX` 之外，还有 8 个没有写课号的 Feature 目录。它们是老师在工程演进过程中拆出来的专项补齐与重构需求，定位如下：

| Feature 目录                                                                  | 作用与发生阶段                                                                                                   | 学员跟随时的处理建议                                                                                                                                        |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `982-managed-data-connections`                                                | L15～L16 期间：把 Retail 连接配置从环境变量升级为 Web 管理端可维护的多连接管理                                   | **从 L14 连贯开发时建议补做**（放在 L15 之后、L16 之前），后续课程都依赖受管数据连接。                                                                      |
| `981-session-management`                                                      | L19 期间：分析会话自动生成语义标题、侧栏改名与删除                                                               | 体验增强项，可在完成 L19 持久会话后按需补做，不影响核心主链。                                                                                               |
| `980-generic-agent-runtime`<br>`979-tool-catalog`<br>`978-showcase-isolation` | L18～L20 期间的三次架构收敛：抽离通用 Harness/Runtime、按目录集中管理 16+ 内建工具、把临时课堂案例隔离出生产核心 | **理解比照搬更重要**。自己从 L14 写下来若一直保持良好模块边界，只需阅读其 `TECH_DESIGN.html` 吸收分层原则，并同步遵守 `apps/agent/AGENTS.md` 工具目录规范。 |
| `977-dynamic-workflow-subagent`                                               | L17 专项深化：模型自主编写 Workflow DSL、保存后跨 Run 换参复用与独立子 Agent 进程                                | 作为第 17 课的完整补充规格，做 L17 时建议与 `987-lesson-17-hybrid-workflow` 合并阅读。                                                                      |
| `976-runtime-model-metadata`                                                  | L20～L21 之间：模型上下文窗口、输入/输出 Token 上限与默认生成参数配置                                            | 在进入第 24 课（动态上下文压缩）前需要有模型上下文窗口元数据，可随 L20 或 L24 前置补齐。                                                                    |
| `968-intent-taxonomy-global-assembly`                                         | L27 同期架构重构：废弃 40 场景扁平字典，收敛为「10 任务意图 × 7 业务域 × 复杂度」正交三维度分类体系              | **做 L27 时务必一起看**；若直接基于 `lesson-27-checkpoint-20261128` 或更晚检查点起步，该重构已内置在基线中。                                                |

---

## 五、分阶段基础设施与初始化跃迁清单（避坑速查）

随着课次推进，Compass 会逐步引入新组件与新初始化动作。每到以下节点，先核对前置环境，能避开 90% 的“代码对了但跑不起来”问题：

1. **第 15 课起（真实经营数据查询）**：
   - 仅靠 `pnpm db:seed` 的 3 天工程样本无法跑完真实经营分析，需按 [零售数据初始化](../data/retail/README.md) 导入独立 Retail PostgreSQL 并创建受限只读账号，再在「数据与语义 → 数据连接」登记连接。详见 [第 15 课复现说明](./lesson-15-agent-run.md)。
2. **第 17 课起（JS Workflow Runner）**：
   - 新增 `apps/agent/workflow-runner` 节点，依赖安装后需执行 `pnpm setup`（包含 `npm ci --prefix apps/agent/workflow-runner --ignore-scripts`）。
3. **第 18 课起（OpenSandbox + NFS 隔离 Python 执行）**：
   - 需要启动本地隔离沙箱与 NFS-Ganesha：
     ```bash
     pnpm sandbox init
     pnpm sandbox up
     set -a && source work/sandbox/local.env && set +a
     ```
   - 预留宿主机 `20000～29999` 数据端口与 `127.0.0.1:8112` 控制面端口。详见 [第 18 课工具与沙箱说明](./lesson-18-tool-runtime.md)。
4. **第 19 课起（Redis Streams + 持久化与 HITL）**：
   - 需要本地 Redis 服务与 `.env` 中的持久运行配置（含外部事件令牌 `COMPASS_RUNTIME_EVENT_TOKEN`）。详见 [第 19 课持久运行说明](./lesson-19-durable-runtime.md)。
5. **第 20 课起（多副本 Agent + Scheduler + 一键启动）**：
   - 配置 `COMPASS_SCHEDULER_DATABASE_URL` 与 `COMPASS_SCHEDULER_TOKEN`。
   - 日常启动统一升级为：
     ```bash
     pnpm start             # 启动 Web、两副本 Agent、Scheduler、Home、Memory 及 PG/Redis/Sandbox
     pnpm start --langfuse  # 同时启用本地 Langfuse 观测（8104）
     pnpm restart           # 自动清理 8100~8103 端口并重启
     pnpm stop              # 停止应用与依赖容器，保留全部数据卷
     ```
   - 详见 [第 20 课运行说明](./lesson-20-production-runtime.md)。
6. **第 21～23 课起（PromptOps 资产发布 + 语义教学包 + 知识库）**：
   - **L21**：首次启动后以平台管理员登录 Web，进入「平台管理 → PromptOps」，预览并导入随包提示词文件，再执行「整体发布」生成首个快照 `S001`，之后即可提交受管分析任务。
   - **L22**：安装两租户零售术语与指标教学包：
     ```bash
     pnpm db:seed -F web -- --fixture retail-semantics
     ```
     （也可直接执行 `apps/web/db/main/seeds/retail-v1.sql`）。
   - **L23**：确认 PostgreSQL 向量扩展与企业知识库文档已完成入库索引。
7. **第 26～30 课起（ContextOps + 插件市场 + Skill 渐进加载与脚本挂载）**：
   - **L26**：使用 `pnpm start --langfuse` 启动观测链路，按 `mai-specs/971-lesson-26-context-ops/test/ACCEPTANCE.md` 验证 ContextOps 控制台与 Replay。
   - **L29～L30**：Skill 正文与 `scripts/` 通过 PromptOps 不可变代次发布并经 Ganesha NFSv4 只读挂载到 Sandbox，确认 Sandbox 与 PromptOps 均处于正常发布状态。

---

## 六、远端检查点（Tag）清单与三种切入策略

当前 GitHub 远端仓库（`https://github.com/shanggqm/compass`）实际已发布的 Tag 如下：

| Tag 名称                        | 对应节点         | 说明                                                                                       |
| ------------------------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `v0.0.1`                        | 初始工程脚手架   | M0 空框架基线（第 11 课前）                                                                |
| `compass/L14-complete`          | 第 14 课完成节点 | **推荐的第 15 课起步基线**（包含 L11～L14 完整 LLM Runtime、多模型路由、可靠执行与可观测） |
| `lesson-23-checkpoint-20261122` | 第 23 课检查点   | 包含 L15～L23 完整能力，可作为动手练第 24 课的干净基线                                     |
| `lesson-24-checkpoint-20261123` | 第 24 课检查点   | 可作为动手练第 25 课的干净基线                                                             |
| `lesson-25-checkpoint-20261125` | 第 25 课检查点   | 可作为动手练第 26 课的干净基线                                                             |
| `lesson-26-checkpoint-20261126` | 第 26 课检查点   | 可作为动手练第 27 课的干净基线                                                             |
| `lesson-27-checkpoint-20261128` | 第 27 课检查点   | 可作为动手练第 28 课的干净基线                                                             |
| `lesson-28-checkpoint-20261129` | 第 28 课检查点   | 可作为动手练第 29 课的干净基线                                                             |
| `lesson-29-checkpoint-20261201` | 第 29 课检查点   | 可作为动手练第 30 课的干净基线                                                             |
| `lesson-30-checkpoint-20261202` | 第 30 课检查点   | 当前 `origin/main` 最新交付检查点                                                          |

根据你目前的进度，选择最适合自己的切入策略：

### 策略 1：完整演进流（最推荐｜从第 14 课一路跟到第 30 课）

- 基于 `compass/L14-complete` 切出一条个人分支 `my-practice`，按第 15 → 16 → … → 30 课逐课叠加。
- **优势**：亲身经历 Agent 从简单同步循环、工具沙箱、持久恢复、Context Runtime 到工具治理与 Skill 自进化的全过程，架构演进体感最深。

### 策略 2：单课定点实战流（适合时间有限或某课卡住想先练后面）

- 对第 24～30 课中任意一课，直接从**上一课的远端 checkpoint** 切出一个独立练习分支，无需背负前面未完成的包袱。
- 示例——直接动手复现第 28 课（轻量插件市场与 Tool Search）：
  ```bash
  git fetch --all --tags
  git checkout -b practice/lesson-28 lesson-27-checkpoint-20261128
  # 切到新基线后同步依赖与迁移
  pnpm install --frozen-lockfile
  pnpm setup
  pnpm db:migrate
  ```
  然后按第三节（路径 A 或路径 B），参考 `../compass-ref/mai-specs/969-lesson-28-custom-plugins-marketplace/` 开始开发与验收。

### 策略 3：需要中途“重新对齐”老师基线

- 如果你在第 15～22 课中途某一步卡住、或者想把自己的个人分支切到第 23 课之后的官方基线继续练：
  1. 先提交并保留自己的分支进度（例如保留在 `my-practice` 分支）。
  2. 基于目标 checkpoint（例如 `lesson-23-checkpoint-20261122`）新开一个分支 `my-practice-from-l23`。
  3. 同步 `.env`（对照新版 `.env.example` 补齐新增环境变量），执行 `pnpm install --frozen-lockfile && pnpm setup && pnpm db:migrate`，即可无缝接着往下练。

---

## 七、高频问题与排障速查（FAQ）

### Q1：切到 `compass/L14-complete` 后，为什么目录里没有第 15～30 课的 `mai-specs/`？

这是 Git 历史检出的正常表现。按第二节 Step 1 用 `git worktree add --detach ../compass-ref origin/main` 在旁边挂一份只读参考目录，就能同时保留干净的 L14 代码基线，并随时阅读或复制 `origin/main` 上所有后续课次的 SDD 规格。

### Q2：用路径 B 复制了老师当课的 `mai-specs/`，为什么 AI 读完说“该需求已实现”？

因为 `origin/main` 中很多已完成课次的 `BRIEF.md` 记录着 `Phase: done`，目录里还包含老师验收后写的 `IMPLEMENTATION.md` 与 `review/code_review.md`。复制给 AI 实施前，请**移除或隔离 `IMPLEMENTATION.md` / `review/code_review.md`**，把 `BRIEF.md` 的 `Phase` 改为 `dev`，并在 Prompt 中明确告知“当前工作区尚未实现本课代码”。

### Q3：自己从 L14 连贯写到后面几课，部分文件位置和老师方案里的路径对不上怎么办？

只要核心架构边界、HTTP 契约、数据库归属和业务验收标准（AC）保持一致，内部文件名和模块拆分存在轻微差异完全正常。实施每课前，先让 AI 执行第三节路径 B 的「现状对齐与分批计划」，把设计文档适配到你的当前目录结构，再开始编码。

### Q4：改完 Agent 的 Pydantic DTO 或 FastAPI 路由后，Web 报错或 `pnpm check` 失败怎么办？

Compass 的前后端契约唯一真源是 `apps/agent/src/compass_agent/schemas.py` 与 FastAPI 路由，禁止手工编辑 `contracts/*.json` 和 `apps/web/src/generated/`。修改 Agent 接口后，在根目录执行：

```bash
pnpm contracts
pnpm contracts:check
```

再运行 `pnpm typecheck -F web` 即可同步前端类型与运行时校验。

### Q5：跨多课切换远端 checkpoint 后，数据库迁移报错或表结构不一致怎么办？

跨度较大的分支切换（例如直接从 L14 跳到 L27）可能出现本地开发库版本分叉。如果你的本地库里没有需要保留的个人数据，可以直接重置开发容器数据卷并重新初始化：

```bash
pnpm db:down
docker compose -f deploy/compose/compose.yaml down -v
pnpm db:up
pnpm db:provision -F web
pnpm db:provision -F agent
pnpm db:migrate
pnpm db:seed
# 重新创建管理员账号，若在 L21+ 还需导入 PromptOps 快照并发布
```

### Q6：如何确认自己的实现真的达到了本课目标，而没有停留在“单测绿了”？

坚持三层验收顺序：

1. **工程门禁**：`pnpm contracts:check`、`pnpm check`、`pnpm build` 全部通过。
2. **主链路运行**：启动服务运行 `pnpm smoke`，在浏览器真实操作完整流程。
3. **业务与调优实测**：对照本课 `PRD.md` 的每条 AC 与 `TEST_PLAN.md`（或 `docs/lesson-*.md` 演示题），用真实模型走完正例与至少 2 个异常/边界反例，观察工具轨迹、错误恢复和输出质量，完成至少一轮针对性调优。
