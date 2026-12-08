# Agent Runtime 的断线续传与命令回执

标准规格，采用项目 TECH_DESIGN 模板。基线为 `98bda8b`。需求和验收编号见[需求说明](../spec/PRD.md)。

## 五个可复现的问题

| 场景                 | 基线观测                                                                                                                                                                                                                                                                                                       | 定位与改进                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSE 在最后一帧断开   | 同一已完成 Run 用查询参数从尾部读取返回 0 帧，改用服务器原样发出的事件 ID 返回 2 帧                                                                                                                                                                                                                            | Agent 的 events 入口用 after 初始化 cursor。Web BFF 构造上游头时也未转发事件 ID。Agent 每个流最长 60 秒，长任务必然重连；自带 Web 客户端显式传 after 不受影响，遵循 SSE 规范自动重连的客户端会收到重复包。两层均需支持同一重连语义。                                                                                                                                                                                                                                                               |
| 已恢复的命令延迟重发 | 首次 resume 返回 200。任务完成并将原本 3600 秒的流 TTL 缩短到 1 毫秒后，相同命令返回 409 history_reload_required                                                                                                                                                                                               | apply_control 在查 PostgreSQL 回执之前调用 RedisStream.validate。命令已执行，事件流已按保留策略回收。自带 Web 的继续按钮每次生成新请求 ID，受影响的是回执丢失后按原请求 ID 重试的 API 调用方。                                                                                                                                                                                                                                                                                                     |
| 会话列表加载         | 对同一数据库读 1 条会话执行 2 次 SELECT，读 4 条执行 5 次                                                                                                                                                                                                                                                      | MessageReader.sessions 分页后逐会话查询最后一个 Run。修复后按当页会话 ID 分组取最大 ordinal，再与 Run 连接一次读回，读 1、4 条都只执行 2 次 SELECT。                                                                                                                                                                                                                                                                                                                                               |
| 暂停后立刻继续       | 客户端一收到 paused 的 run.upsert 就用其中版本恢复，基线 9 次全部得到 409 state_conflict（作业为 reclaiming）；下一版状态在 73～717 毫秒后到达，再次恢复全部成功。五次修复版评测首个请求共 41/45 为 200，其余落在 parked 版本先提交的窗口内，由 Web 用新版本重试                                               | worker 到达暂停边界时先发布 paused，执行槽排空后才把作业置为 parked 并再发一版；enqueue 只接受 parked 作业，Web 的“继续”按钮只看 status 与 reasonCode。修复后，用户暂停的作业仍在 reclaiming 时，继续命令清除暂停意图并受理，排空后 settle_reclaimed 直接把作业转为 ready；parked 版本已先提交时，Web 用冲突返回的版本重试一次。                                                                                                                                                                   |
| Redis 写满           | 把隔离 Redis 上限设为当前用量加 2 KB 后提交，基线 3 次均返回 202；10 秒后仍为 created / ready、领取 0 次，1 条 outbox 未投递，Redis 拒绝 17 次 OOM 写入，/readyz 为 200，第二份提交仍为 202，Agent 没有与该任务相关的日志；解除上限后约 1 秒自动完成。修复版 3 次 /readyz 与第二份提交均为 503，并记录投递失败 | 部署配置为 256 MB、noeviction；未结束 Run 的流不设 TTL，只有终态流一小时后过期。分布式投递用 gather(return_exceptions=True) 丢弃异常，claim 跳过仍有未投递 outbox 的 Run，就绪检查不反映投递失败。修复后，投递结果逐项检查：Redis 写入失败按失败段记录一次 runtime.delivery_failed 并计数，同时使维护周期失败，副本转为未就绪，/readyz 与新提交返回 503；恢复后记录 runtime.delivery_recovered。随后加入内存水位：用量达到 maxmemory 的 80% 告警，90% 起新提交返回 429，留出余量让已受理任务写完。 |

第三项的查询次数来自 SQLAlchemy 在真实 PostgreSQL 连接上的执行事件。它会随页长增加往返次数，实际延迟受部署网络影响。它不产生错误结果，最后修复。前两项在单个用户操作上即可看到错误结果且改动范围小，优先修复。第四项可以稍后再点一次绕过。Web 在 paused 到达时就启用“继续”，排空前的首次点击都会失败；修复只涉及控制事务和调度器入队两处，随后完成。第五项按“先让失败可见、再拒绝新任务”的最小范围修复，容量上限与流长度限制需要先确定策略，暂不实施。

## 从最后一个已收事件继续

Agent 与 BFF 都用 `<runId>:<redis-seq>` 写出 SSE 的 id。BFF 在已授权的 events GET 请求上单独转发 Last-Event-ID。Agent 在当前身份与 Run 校验后把前缀解析为 UUID 并与路径中的 Run 比较（不区分大小写），再走原有的 Redis 整数对范围、游标存在性、发布完整性和投影校验。非空事件头优先于 URL 的 after。无头请求沿用原查询参数和初始 0-0。已确认包之后使用排他读取，抵达终态尾部即可结束。浏览器重连时使用该头的行为见 [HTML Standard](https://html.spec.whatwg.org/multipage/server-sent-events.html#the-last-event-id-header)。

## 先确认命令是否已经执行

恢复请求先复核当前权限与 Run 归属，在不加行锁的短事务内按既有作用域、请求 ID 与载荷摘要查已提交回执。命中时立即返回原回执。首次请求再做检查点与 Redis 校验，进入原控制事务，重新检查幂等键、期望版本和任务状态。Redis 读取期间释放数据库锁。两个相同请求同时到达时，以实际写入回执的事务决定是否启动本地执行。生产队列继续以单个 Run 作业负责领取。

```text
授权 → 读取归属与幂等回执 ── 已提交 → 返回原回执
              │
              └─ 首次 → 检查点、事件流 → 控制事务 → 新接收才调度
```

历史回执复用原有表和摘要算法。没有 schema 变动或迁移。撤回时还原对应代码提交，已有回执及流格式继续可读。

## 暂停排空期间受理继续

控制事务清除暂停意图之前，先记下本次暂停是否来自用户：`control_intent` 为 pause 且原因码为 user_paused。enqueue 遇到 reclaiming 作业且属于用户暂停时，只清除暂停意图并把原因码设为 queued，作业保持 reclaiming，执行槽与恢复令牌仍归原 supervisor。排空后 settle_reclaimed 按原有优先级判定：未确认的外部效果或恢复错误进入 blocked，待审批进入 waiting，取消进入 canceled；其余情况因暂停意图已清除，进入已有的 ready 分支，由队列正常领取。检查点保证已完成的计算不再执行。

```text
暂停边界 → paused，作业 reclaiming ── 继续：清除暂停意图，原因码 queued，返回 200
                 │
                 └─ 排空 → settle_reclaimed ── blocked / waiting / canceled 照旧优先
                                          └─ 其余 → ready → 领取 → 完成
```

同一次暂停的第二个继续请求看到意图已清除，仍得到 state_conflict；相同请求 ID 的重试取得首次回执。原因码 queued 让 Web 的“继续”按钮立即隐藏。worker_released、lease_expired 等非用户暂停在排空期间继续返回 409，由排空结果决定后续状态。数据库约束只允许暂停意图为空或 pause，恢复意图用“清除暂停意图 + queued 原因码”表达，没有 schema 变动或迁移。

仍有一个由乐观并发决定的窗口：settle_reclaimed 已提交 parked 版本、客户端尚未收到新版本时，携带旧版本的继续请求返回 version_conflict，响应带当前版本。窗口大小取决于 supervisor 0.5 秒周期与暂停时刻的相位，五次修复版评测中立即发送继续的客户端合计 4/45 落入。服务端不放宽版本检查；Web 客户端在“继续”收到带当前版本的 version_conflict 时，用该版本立即重试一次。Agent 仍核对 Run 为 paused、未阻塞、未待审批且未排队，重试只会继续一个仍可继续的任务；不带版本的冲突照旧报错。

## Redis 拒绝写入时停止受理

分布式投递每 0.5 秒由维护周期调用一次 tick，原先用 `gather(return_exceptions=True)` 并发投递并丢弃全部结果。现在 tick 逐项检查结果：

- 错误码为 runtime_unavailable（Redis 写入失败，含 OOM）的 Run 计入失败次数。失败段开始时记录一行 `runtime.delivery_failed`，含受影响 Run 数、首个 Run ID 与原因，随后让 tick 失败。维护周期据此把 `store.ready` 置为 false，并在就绪状态变化时记录 `runtime.readiness_unavailable` / `runtime.readiness_restored`。
- `/readyz` 与受理入口沿用已有的 `store.ready` 判定，未就绪期间分别返回 503 和 503 runtime_unavailable；领取与恢复同样暂停，避免新的执行再写入失败的事件流。
- 下一次 tick 全部投递成功时恢复就绪，记录 `runtime.delivery_recovered`，带失败次数与持续时间。已受理的任务从未离开 PostgreSQL outbox，随后正常领取。
- 其他单个 Run 的投递错误（如流数据丢失）逐条记录，不影响就绪，原有的阻塞处理保持不变。

写满后第一份提交仍可能在下一次 tick 之前得到 202，它会排队到恢复后执行。就绪跟随最近一次投递结果：用量贴近上限时，个别写入可能成功，就绪会短暂恢复，评测中出现过一次。未结束 Run 的流不过期、按需从 PostgreSQL 重建事件流的方案改动面较大，本次不实施，由下节的内存水位在写满之前停止受理。

## 会话列表批量读取最新 Run

分页查询保持原样：按 `updated_at`、`id` 倒序取 `limit + 1` 条会话，游标格式不变。随后对当页会话 ID 做一次分组子查询，取每个会话的最大 `ordinal`，与 `agent_run` 按 `(session_id, ordinal)` 连接读回完整 Run。已有唯一约束 `uq_agent_run_ordinal` 覆盖分组与连接，没有 schema 变动。没有 Run 的会话在结果映射中缺省，仍得到空的最新 Run；空页不发第二次查询。单个会话的 `session` 读取本就只查一次，保持不变。

## Redis 内存水位

单个 Run 的事件流在追加脚本中已限制为 4 MiB，集群积压上限却允许数千个未结束 Run，最坏情况远超 256 MB；未结束的流不过期，终态流保留一小时。容量策略选择按 Redis 实际用量设水位，不改动保留规则：

- 维护周期在 Redis 就绪检查之后读取 `INFO memory` 的 `used_memory` 与 `maxmemory`；`maxmemory` 为 0 时视为不受限。
- 用量达到 `COMPASS_REDIS_MEMORY_WARN_RATIO`（默认 0.8）时记录一次 `runtime.redis_memory_high`。达到 `COMPASS_REDIS_MEMORY_REJECT_RATIO`（默认 0.9）时记录 `runtime.admission_paused`，新提交返回 429 `runtime_backpressure`，原因码 `runtime_stream_backpressure`；调度器已把未知原因的 429 按积压稍后重试。
- 已受理任务、幂等重放的提交、继续命令和就绪检查不受影响，余下约 10% 用于已受理任务写完事件。用量回落到告警线以下才恢复受理并记录 `runtime.admission_resumed`，避免在阈值附近来回切换。两个比例都可配置，告警线必须低于停受理线。
- 每个副本各自读取同一个 Redis 的用量，判断一致；读取失败按 Redis 不可用处理。

## 验证与复现

仓库内的 `apps/agent/tests/replica_e2e/runtime_e2e.py` 用真实 Agent 进程、PostgreSQL 与 Redis 覆盖事件头续传、跨 Run 游标、过期后重读回执、参数冲突、并发恢复和缺流，随 CI 的副本恢复步骤运行。同一文件的 `test_resume_while_pause_boundary_drains` 持有恢复令牌，模拟 supervisor 仍在排空，在 paused / reclaiming 时发送继续；`test_run_scheduler_integration.py` 的同名场景覆盖单进程调度路径。两项在基线上得到 409 state_conflict。`test_redis_write_rejection_is_visible_and_stops_admission` 把隔离 Redis 上限设为当前用量加 2 KB，检查就绪 503、第二份提交 503 与失败日志，解除上限后检查恢复日志和任务完成；基线上就绪检查一直为 200。`test_durable_runtime_integration.py::test_session_list_reads_latest_runs_in_one_query` 在 PostgreSQL 上用 5 个会话分两页读取，核对每页 SELECT 次数、排序、翻页和各会话的最新 Run；修复前两页分别执行 4、3 次。`runtime_e2e.py::test_redis_high_water_pauses_admission_before_writes_fail` 把上限设为当前用量的 1/0.93，检查告警与停受理日志、429、就绪仍为 200 以及已受理任务完成，解除上限后恢复受理；`test_durable_protocol.py` 覆盖水位回差和阈值校验。作业评测用同一组请求分别测量原生事件头、旧查询参数、同键重试与首次恢复。分页探针只捕获语句类型与次数。静态报告使用实际 HTTP 状态、Run ID、事件序号与控制回执生成，并链接原始记录。评测清单见[测试计划](../test/TEST_PLAN.md)。
