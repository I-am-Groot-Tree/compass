# 第 32 课分层记忆代码评审

## 合并判断

建议合并。三项 P1 均已关闭。关键词遗忘和模型步骤恢复通过独立 PostgreSQL 回归，个人记忆与显式共享通过双账号浏览器复验。修复后的课堂四轮用时 177.981 秒，达到三分钟目标。

本轮比较基线为 `33c6807385bf050ce2328a9b8e4dfe02e16fa152`。审查对象包括工作区中 Memory 服务、迁移与 SQL，Agent 的身份传递、记忆工具、上下文、近期提问和持久化步骤，Web 导航与浏览器用例，以及对应的 Compose、启动、部署、CI 和 smoke 入口。新增文件与已跟踪差异一并纳入。本次复审时，三个应用及相关工程入口的 74 份工作区变更按相对路径排序，路径和内容计算的 SHA-256 为 `14c467e688caa4622b41f49f719255efdd640ca277a288701fa5c50a532d44f4`。验收口径以本课 [PRD](../spec/PRD.md) 和[设计终审](design_review.md)为准。

## 评审发现与处理

1. **P1 · 关键词遗忘被同事共享记录干扰，已修复。** 原有路径按普通可见范围搜索前两项，可能把同事的记录交给用户澄清，遗漏用户自己唯一可以删除的条目。`memory_forget` 现经内部客户端传入 `created_by_me=true`，数据库在匹配和限量前按创建人过滤。独立复跑 PostgreSQL 17 场景通过，覆盖三条更新的同事共享记录、本人的唯一命中、同一创建者的歧义、越权删除和普通共享读取。见[关键词遗忘](../../../apps/agent/src/compass_agent/tools/builtin/memory_forget/__init__.py)与[数据库回归](../../../apps/memory/integration/test_foundation.py)。
2. **P1 · 未派发的持久模型请求保留失效记忆，已修复。** 原有恢复路径会重新发送 prepare 时保存的记忆。`model_step.py` 区分已完成调用与待派发调用，后者在恢复时重读记忆。若摘要改变，`journal.py` 锁定同一 Run，取消原 prepared attempt，保存新帧并留下原尝试的派发状态。独立复跑 PostgreSQL 断点回归，保存帧时有旧记忆，恢复时记忆已撤销，实际派发仅一次且正文已移除，之后已完成步骤继续从回执回放。见[模型步骤构建](../../../apps/agent/src/compass_agent/context_runtime/model_step.py)、[持久调用](../../../apps/agent/src/compass_agent/runtime/journal.py)和[恢复回归](../../../apps/agent/tests/test_context_runtime_integration.py)。
3. **P1 · 普通会话未要求共享的内容被保存到工作区，已修复。** 实际保存 Run `1056ff38` 的用户要求记住华东负责人、动作清单偏好与 60 天华南仓例外。`memory_save` 的工具说明要求用户明确共享，原执行路径直接把模型给出的 `scope_level` 写入。页面回执显示“工作区共享”，按 `source_run_id` 回查 Memory 表也得到 `business_exception / workspace`，该条目在遗忘前向同工作区其他成员可见。修复后普通请求落入个人范围并返回实际范围。共享确认卡展示具体条目，由会话所有者作决定，执行时绑定工具、步骤、调用及完整参数。实际双账号浏览器用例通过，拒绝 Run `eea98cb1` 完成且没有记忆写入，批准 Run `55e250c6` 写入一条，另一位成员的普通提问 `d89dbc73` 仅调用 `memory_search` 并返回样品复核安排。同一测试还核对确认前不可见、拒绝后数据为空，以及清理后的读回。见[保存入口](../../../apps/agent/src/compass_agent/tools/builtin/memory_save/__init__.py)。

## 已核对的链路

| 范围                       | 结果                                                                                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AC-01、02 数据库与就绪     | 迁移归属 `memory/main`，运行及迁移账号分离。就绪探针用运行连接检查表、向量扩展和版本。数据库专项验收覆盖空库、原生迁移与两种 SQL 回放、DDL 权限以及备份恢复。                                                                  |
| AC-03 身份与作用域         | Agent 从受信 Run 取租户、工作区及用户，内部 HTTP 校验令牌及三个身份头。查询、预加载与软删限制租户、工作区、生效时间和状态，个人条目限制用户，软删额外限制创建人。相同写入标识对应同一条有效记录。                              |
| AC-04、05 近期提问及上下文 | PostgreSQL 决定当前可见提问窗口，Redis 缓存经窗口签名复核。四区块分别计入额度与全局 2800 Tokens。Memory 通信超时 1500ms，失败时保留本地可用上下文。独立复跑 API、工具与上下文测试，共 40 项通过。                              |
| AC-06 Web 导航             | 三个目标页面复用已有页面入口和权限清单。桌面、窄屏与键盘切换结果见业务验收。                                                                                                                                                   |
| AC-07 普通 Chat            | 真实浏览器四轮已核对保存、跨会话应用、显式遗忘以及新会话不再召回。修复共享范围后，从保存到遗忘 132.844 秒，含新会话回读共 177.981 秒。经营轮读取华东当月数据，页面和记忆范围断言均通过。详见[测试计划](../test/TEST_PLAN.md)。 |

回查修复后四轮的 Agent 持久步骤，保存轮调用 `memory_save` 两次，普通经营提问未触发记忆写入，显式遗忘轮调用 `memory_forget` 一次，末轮仅调用 `memory_search` 两次。共享记忆以 observation 进入 ContextSecurityGuard，模型可见消息将其标记为不可信参考资料。
最终工作区已通过 `pnpm check` 的 19 项和 `pnpm build` 的 7 项任务。Agent 默认测试 840 项通过、8 项跳过，Memory 相关 PostgreSQL 专项按上述用例单独执行。

复跑命令从 Compass 根目录执行，退出码均为 0。

```sh
.venv/bin/python -m pytest -q apps/memory/tests/test_memory_api.py apps/agent/tests/test_memory_tools.py apps/agent/tests/test_memory_context.py
.venv/bin/python -m pytest -q apps/memory/integration/test_foundation.py::test_real_crud_scope_time_and_multilevel_search
.venv/bin/python -m pytest -q apps/agent/tests/test_context_runtime_integration.py::test_restored_unsent_model_rechecks_memory_and_replays_accepted_call
git diff --check
```
