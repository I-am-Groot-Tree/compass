# Agent Runtime 的断线续传与命令回执

标准规格，采用项目 TECH_DESIGN 模板。基线为 `98bda8b`。需求和验收编号见[需求说明](../spec/PRD.md)。

## 三个可复现的问题

| 场景 | 基线观测 | 定位与改进 |
| --- | --- | --- |
| SSE 在最后一帧断开 | 同一已完成 Run 用查询参数从尾部读取返回 0 帧，改用服务器原样发出的事件 ID 返回 2 帧 | Agent 的 events 入口用 after 初始化 cursor。Web BFF 构造上游头时也未转发事件 ID。两层均需支持同一重连语义。 |
| 已恢复的命令延迟重发 | 首次 resume 返回 200。任务完成并将原本 3600 秒的流 TTL 缩短到 1 毫秒后，相同命令返回 409 history_reload_required | apply_control 在查 PostgreSQL 回执之前调用 RedisStream.validate。命令已执行，事件流已按保留策略回收。 |
| 会话列表加载 | 对同一数据库读 1 条会话执行 2 次 SELECT，读 4 条执行 5 次 | MessageReader.sessions 分页后逐会话查询最后一个 Run。可将该页会话及最新 Run 通过 LATERAL 子查询或批量查询一次读取，保留现有排序和空会话。此项只记录。 |

第三项的查询次数来自 SQLAlchemy 在真实 PostgreSQL 连接上的执行事件。它会随页长增加往返次数，实际延迟受部署网络影响。前两项在单个用户操作上即可看到错误结果，优先修复。

## 从最后一个已收事件继续

Agent 与 BFF 都用 `<runId>:<redis-seq>` 写出 SSE 的 id。BFF 在已授权的 events GET 请求上单独转发 Last-Event-ID。Agent 在当前身份与 Run 校验后解析前缀，核对 Run UUID，再走原有的 Redis 整数对范围、游标存在性、发布完整性和投影校验。非空事件头优先于 URL 的 after。无头请求沿用原查询参数和初始 0-0。已确认包之后使用排他读取，抵达终态尾部即可结束。浏览器重连时使用该头的行为见 [HTML Standard](https://html.spec.whatwg.org/multipage/server-sent-events.html#the-last-event-id-header)。

## 先确认命令是否已经执行

恢复请求先复核当前权限与 Run 归属，在短事务内按既有作用域、请求 ID 与载荷摘要查已提交回执。命中时立即返回原回执。首次请求再做检查点与 Redis 校验，进入原控制事务，重新检查幂等键、期望版本和任务状态。Redis 读取期间释放数据库锁。两个相同请求同时到达时，以实际写入回执的事务决定是否启动本地执行。生产队列继续以单个 Run 作业负责领取。

```text
授权 → 读取归属与幂等回执 ── 已提交 → 返回原回执
              │
              └─ 首次 → 检查点、事件流 → 控制事务 → 新接收才调度
```

历史回执复用原有表和摘要算法。没有 schema 变动或迁移。撤回时还原对应代码提交，已有回执及流格式继续可读。

## 验证与复现

用同一组请求分别测量原生事件头、旧查询参数、同键重试与首次恢复。分页探针只捕获语句类型与次数。静态报告使用实际 HTTP 状态、Run ID、事件序号与控制回执生成，并链接原始记录。评测清单见[测试计划](../test/TEST_PLAN.md)。
