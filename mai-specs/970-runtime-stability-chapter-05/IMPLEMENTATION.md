# 工程实施记录

## 切片与提交

1. 从远端标签 `lesson-23-checkpoint-20261122` 创建 `homework/chapter-05`。核对标签指向 `98bda8b366dcb99a4c3b11445e6615674d2ded0d`。安装冻结依赖，独立启动 PostgreSQL 17、Redis 8 与 Agent，执行 0018 迁移、导入三天演示数据并发布随包提示词。
2. 使用 `@easyuseai/my-ai-infra@0.0.16` 的 `mai init`、`mai sync` 和 `mai doctor` 建立并检查本地 SDD 入口。同步后检查输出为 `healthy: true`、`issues: []`；同步产生的本地改动不提交，原因见下文“本地复现”一节。用 `my-create-feature/scripts/init-feature.mjs` 的预检与正式入口创建标准规格 970，由独立测试任务对照 PRD 和设计编写用例。相关资产与第一次三轮评测见[规格与基线证据提交](https://github.com/I-am-Groot-Tree/compass/commit/284937b)。
3. 用实际返回的 SSE id、真实 Redis TTL 与 PostgreSQL 回执复现故障。BFF 的新回归在修复前得到空事件头。修复版本处理 BFF 转发、Agent 游标校验、控制回执读取与并发时的调度判定。详情见[核心提交](https://github.com/I-am-Groot-Tree/compass/commit/01d887712e8bf4edcd691917e6d10e1cb6311ae4)。
4. 重新生成公开 OpenAPI 和 Web 类型，分别执行 Agent、Web 的 lint、类型检查、测试及构建。用同一评测驱动重跑三轮。统计与原始记录见[验收记录](test/ACCEPTANCE.md)。
5. 复核后提交[修正与回归测试](https://github.com/I-am-Groot-Tree/compass/commit/c04269d)。恢复预检改为不加行锁的归属读取；`Last-Event-ID` 的 Run 前缀按 UUID 比较。仓库内新增真实进程的端到端回归和事件 ID 单元用例。CI 授权桩补齐 `runEnvironment` 与能力授权，两个副本测试都先发布提示词基线；基线上原有副本测试因缺少这两项在提交时得到 503。评测驱动增加关键请求耗时和 Run Timeline 接口采集，两版各重跑三轮。
6. 补充两项只诊断不修复的问题：暂停后立刻继续的 409 窗口，以及 Redis 写满后新任务静默停滞。先用独立探针在隔离环境确认现象，再把两项测量加入评测驱动；基线与修复版分别从干净的 `98bda8b`、`c04269d` 检出各跑三轮。
7. 修复第四项。先写仓库回归：端到端用例持有恢复令牌，让作业停在 reclaiming 后发送继续；PostgreSQL 集成用例在单进程调度中模拟 worker 停在暂停边界。两项在基线上得到 409 state_conflict。随后[第四项修复](https://github.com/I-am-Groot-Tree/compass/commit/7547304)让控制事务在用户暂停排空期间受理继续，排空后作业直接转为 ready。Agent lint、pyright（0 错误）通过，常规测试 530 项通过、8 项跳过；端到端回归 3 项通过；在一次性 PostgreSQL 17 与 Redis 上运行调度集成用例 4 项通过。评测驱动为第四项增加完成耗时、领取次数和执行次数，两版从干净的 `98bda8b`、`7547304` 检出各重跑三轮。
8. 修复第五项。先写端到端回归：把隔离 Redis 上限设为当前用量加 2 KB 后提交，期望就绪检查与第二份提交返回 503、日志记录投递失败；基线上就绪检查一直为 200。随后[第五项修复](https://github.com/I-am-Groot-Tree/compass/commit/672b55d)让分布式 tick 检查投递结果并在 Redis 写入失败时使副本未就绪，维护周期记录就绪变化。Agent lint、pyright（0 错误）通过，常规测试 531 项通过、8 项跳过；端到端回归 4 项通过。评测驱动为第五项增加第二份提交的结果，两版从干净的 `98bda8b`、`672b55d` 检出各重跑三轮。
9. 修复第三项。先写 PostgreSQL 集成用例：5 个会话分两页读取，修复前两页分别执行 4、3 次 SELECT。随后[第三项修复](https://github.com/I-am-Groot-Tree/compass/commit/40742dd)把当页最新 Run 改为一次分组连接读取，两页都为 2 次。Agent lint、pyright（0 错误）通过，常规测试 531 项通过、8 项跳过；在一次性 PostgreSQL 17 与 Redis 上运行该文件的相关集成用例 3 项通过。评测驱动未改，两版从干净的 `98bda8b`、`40742dd` 检出各重跑三轮。
10. 处理第四项的剩余窗口。三次评测中立即继续合计 4/27 得到 version_conflict。先写 Web 客户端用例：继续收到带当前版本的冲突时重试一次、重试被状态检查拒绝时报原错误、冲突不带版本时不重试；前两项在原代码上失败。随后[客户端重试](https://github.com/I-am-Groot-Tree/compass/commit/aa54aba)让“继续”与暂停、取消一样使用冲突返回的版本，只重试一次。Web lint、typecheck 通过，172 项测试通过。评测驱动按同一规则记录重试结果，两版从干净的 `98bda8b`、`aa54aba` 检出各重跑三轮；Agent 代码与 `40742dd` 相同。
11. 加入 Redis 内存水位。先写端到端回归：已受理任务停在断点后把上限设为当前用量的 1/0.93，期望告警、停受理、429 与就绪 200，放行后任务完成，解除上限后恢复受理；基线上没有停受理。随后[内存水位](https://github.com/I-am-Groot-Tree/compass/commit/587d617)在维护周期读取 Redis 用量，按 0.8 / 0.9 两条可配置水位告警与停受理，配置同步到 `.env.example`、Compose、Turbo 环境与第 20 课运行文档。Agent lint、pyright（0 错误）通过，常规测试 533 项通过、8 项跳过；端到端回归 5 项通过。`pnpm test:tooling` 有 1 项因本机 Node 26 的引擎告警混入 JSON 输出而失败，去掉告警行后四个应用的启动图均正确。评测驱动加入内存水位测量，两版从干净的 `98bda8b`、`587d617` 检出各重跑三轮。

## 环境与运行边界

Node.js 24.12.0、pnpm 11.3.0、Python 3.13.16、uv 0.13.0。数据库和 Redis 使用基线仓库固定摘要的镜像，均监听本机临时端口。每轮创建独立库，测试账号与密钥临时生成。轮次结束释放本轮资源。

正式评测沿用真实 FastAPI 路由、持久队列、检查点、SQL 命令回执与 Redis 发布链路。执行阶段使用仓库确定性执行器；它将 `sum(range(20))` 的 190 分翻倍得到 380 分，并允许在两个执行步骤间暂停。额外的普通经营问答走完整执行器与 LiteLLM 的本地模型上游。两项测试的输入、模型和观测范围分别列在报告内。

## 本地复现

从空目录执行。Docker 引擎与 Compose 需可用，GitHub 分支内保留所有脚本及静态报告。以下命令使用 Bash 或 Zsh。

```bash
git clone --branch homework/chapter-05 https://github.com/I-am-Groot-Tree/compass.git
cd compass
git worktree add --detach ../compass-ch05-base lesson-23-checkpoint-20261122
feature=mai-specs/970-runtime-stability-chapter-05
driver="$PWD/$feature/test/evaluate.py"

# 安装作业分支依赖。run 显式调用仓库的 setup 脚本。
pnpm install --frozen-lockfile
pnpm run setup

# 在基线解释器和基线源码下调用同一份驱动。两版都创建新库、迁移、seed 并启动 HTTP 服务。
(
  cd ../compass-ch05-base
  uv sync --locked --all-packages
  .venv/bin/python "$driver" --output work/chapter05-baseline.json
)
# 基线记录写完后退出 1，五个用例各在三轮中未达到期望。
.venv/bin/python "$driver" --output work/chapter05-improved.json
.venv/bin/python "$feature/test/ordinary_run.py" --output work/chapter05-chat.json

# 复核两份 JSON 的核心指标与 C07 计算次数；不需要数据库或网络。
.venv/bin/python "$feature/test/verify_evidence.py"
```

基线进程退出 1 是由用例断言得出的评测结果。初始化错误会在写结果前中止。两份 JSON 都含运行提交、驱动摘要、每轮审计与计时。生成和检查静态页面：

```bash
pnpm --dir apps/web exec playwright install chromium
node "$feature/report/build.mjs"
node "$feature/report/verify.mjs"
```

仓库内的端到端回归同样启动真实 Agent、PostgreSQL 与 Redis 容器：

```bash
PYTHONPATH=apps/agent/tests/replica_e2e uv run --locked pytest -q apps/agent/tests/replica_e2e/runtime_e2e.py
```

如需检查本地已安装的 SDD 入口，在本地作业仓库执行以下命令。已有项目规则保存在标签自带的 docs/agent-rules.md。初始化时，若新版工具生成空的规则入口，沿用该正文后执行同步。0.0.16 同步时会把 `AGENTS.md` 改为指向 `.agents/rules/AGENTS.md`，并更新 `.gitignore` 的托管段。仓库把 `/.agents/` 作为本地配置整体忽略，提交这两处会让新克隆的 `AGENTS.md` 指向不存在的文件，因此它们只留在本地。未同步时 `mai doctor` 会把这两项列为待处理。

```bash
npm install --global @easyuseai/my-ai-infra@0.0.16
mai init --yes
mai sync --yes
mai doctor
```

报告可使用 Playwright 自带的 Chromium；已安装系统 Chrome 时，也可设置 `COMPASS_REPORT_BROWSER=chrome`。线上核验使用同一脚本并传入报告 URL。

## 复核修订

2026-12-08 根据复核修正：验收记录的会话列表 SELECT 口径改为基线 2、5、修复 2、2；Redis 写满日志统一为每轮 1 行、共 3 行（2 行显式列出受阻 Run，1 行 `runs=2`）；技术方案暂停窗口更新为 125～717 ms；PRD 与测试计划标题、范围说明和 C05/C07 口径同步；新增 `test/verify_evidence.py` 复核核心指标、C07 计算次数、C05 错误码、SELECT、Redis 写满日志行数与容量水位。驱动未改动，`baseline.json` 与 `improved.json` 的 driver SHA-256 保持 `274cbc5deac8cad869ca0a90c964db145819e4791a55dc3e70fb7c878956940f`；报告重新生成并发布为 gh-pages `605a854`，发布后核验结果见[验收记录](test/ACCEPTANCE.md)。

## 回退

七个代码提交只改变请求处理、调度入队、投递结果检查与就绪判定、会话列表查询、Web 继续重试、内存水位与其配置、行为测试、测试桩、说明及派生契约。恢复上一版代码即可回退。已有数据继续沿用 0018，PostgreSQL 命令回执与 Redis 游标格式保持兼容。
