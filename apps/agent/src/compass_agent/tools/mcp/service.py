"""One frozen MCP catalog per Run; remote annotations never grant local execution rights."""

import asyncio
import hashlib
from dataclasses import dataclass
from typing import Any, Literal, cast
from uuid import UUID, uuid5

from jsonschema import Draft202012Validator
from mcp.types import CallToolResult, TextContent, Tool
from pydantic import SecretStr

from compass_agent.schemas import ToolApprovalProposal, ToolDefinition, ToolFunction
from compass_agent.tools.contracts import (
    ExecutionBinding,
    ExecutionReceipt,
    McpBinding,
    RegisteredTool,
    ToolExecutionContext,
    ToolPolicy,
    ToolRejected,
    json_bytes,
)
from compass_agent.tools.mcp.client import EndpointPolicy, McpSession
from compass_agent.tools.mcp.gateway_bridge import (
    GATEWAY_CONNECTION_ID,
    extract_gateway_display_meta,
    extract_mcp_app_ref,
    gateway_mcp_endpoint,
    policy_from_gateway_meta,
    prepare_gateway_hitl_approval,
    sign_gateway_obo_token,
    sync_gateway_approval_decision,
)
from compass_agent.tools.mcp.repository import ConnectionConfig, McpConfigStore, Owner
from compass_agent.tools.registry import (
    ToolRegistry,
    bounded_payload,
    parse_arguments,
    validate_catalog,
    validate_schema,
)


def tool_name(connection_id, name):
    return f"mcp_{connection_id.hex}_{hashlib.sha256(name.encode()).hexdigest()[:24]}"


def schema_hash(tool: Tool):
    return hashlib.sha256(
        json_bytes({"input": tool.input_schema, "output": tool.output_schema})
    ).hexdigest()


@dataclass(frozen=True)
class DiscoverySummary:
    loaded: int
    skipped: int


class McpRun:
    def __init__(
        self,
        repository: McpConfigStore | None,
        policy: EndpointPolicy,
        owner: Owner,
        *,
        defer_catalog_limit: bool = False,
        selected_connection_ids: frozenset | None = None,
        gateway_url: str = "",
        gateway_secret: str = "",
        actor_roles: tuple[str, ...] = ("analyst",),
        actor_display_name: str = "Compass User",
        caller_role: Literal["root", "subagent", "scheduler"] = "root",
        run_id: UUID | None = None,
        include_search_tool: bool = False,
    ):
        self.defer_catalog_limit = defer_catalog_limit
        self.selected_connection_ids = selected_connection_ids
        self.repository, self.policy, self.owner = repository, policy, owner
        self.gateway_url = gateway_url.strip()
        self.gateway_secret = gateway_secret
        self.actor_roles = actor_roles or ("analyst",)
        self.actor_display_name = actor_display_name or "Compass User"
        self.caller_role: Literal["root", "subagent", "scheduler"] = caller_role
        self.run_id = run_id
        self.include_search_tool = include_search_tool
        self.sessions: dict = {}
        self.entries: tuple[RegisteredTool, ...] = ()
        self.summary = DiscoverySummary(0, 0)
        self.required_tools: frozenset[str] = frozenset()

    async def _is_current(self, config: ConnectionConfig) -> bool:
        if config.id == GATEWAY_CONNECTION_ID:
            return True
        if self.repository is None:
            return False
        return await asyncio.to_thread(self.repository.current, config)

    async def open(self):
        configs = (
            await asyncio.to_thread(self.repository.load, self.owner)
            if self.repository is not None
            else []
        )
        if self.selected_connection_ids is not None:
            configs = [c for c in configs if c.id in self.selected_connection_ids]
        if len(configs) > 8:
            raise ToolRejected("mcp_connection_limit")
        if (
            self.gateway_url
            and self.gateway_secret
            and (
                self.selected_connection_ids is None
                or GATEWAY_CONNECTION_ID in self.selected_connection_ids
            )
        ):
            tenant_id, workspace_id, user_id = self.owner
            obo = sign_gateway_obo_token(
                self.gateway_secret,
                tenant_id=tenant_id,
                workspace_id=workspace_id,
                user_id=user_id,
                actor_label=self.actor_display_name,
                roles=self.actor_roles,
                caller_role=self.caller_role,
                run_id=self.run_id,
            )
            configs = [
                ConnectionConfig(
                    id=GATEWAY_CONNECTION_ID,
                    owner=self.owner,
                    revision=1,
                    name="企业工具网关",
                    endpoint=gateway_mcp_endpoint(self.gateway_url),
                    token=SecretStr(obo),
                    required=False,
                    max_inflight=6,
                    tool_policies=(),
                    selected_tools="all",
                    loading_mode="auto",
                ),
                *configs,
            ]
        slots = asyncio.Semaphore(2)
        self.sessions = {c.id: McpSession(c, self.policy) for c in configs}
        entries = []
        skipped = 0

        async def load(session):
            try:
                self.policy.validate(session.config.endpoint)
                await session.start(slots)
                by_name = {t.name: t for t in session.tools}
                selected = session.config.selected_tools
                names = list(by_name) if selected == "all" else list(selected)
                if any(name not in by_name for name in names):
                    raise ToolRejected("mcp_selection_stale")
                if session.config.id == GATEWAY_CONNECTION_ID:
                    gw_entries = []
                    for name in names:
                        if name == "gateway_search_tools" and not self.include_search_tool:
                            continue
                        remote = by_name[name]
                        gw_entries.append(
                            self._gateway_registration(
                                session, remote, policy_from_gateway_meta(remote.meta)
                            )
                        )
                    return gw_entries
                policies = {
                    p.name: ToolPolicy(p.effect, p.approval) for p in session.config.tool_policies
                }
                return [
                    self._registration(
                        session,
                        by_name[name],
                        policies.get(name, ToolPolicy("unknown", "required")),
                    )
                    for name in names
                ]
            except Exception:
                await session.close()
                if session.config.required:
                    raise ToolRejected("mcp_required_unavailable") from None
                return None

        jobs = {asyncio.create_task(load(s)): s for s in self.sessions.values()}
        try:
            done, pending = await asyncio.wait(jobs, timeout=8) if jobs else (set(), set())
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            if any(jobs[task].config.required for task in pending):
                raise ToolRejected("mcp_required_unavailable")
            values = [task.result() if task in done else None for task in jobs]
            for value in values:
                if value is None:
                    skipped += 1
                else:
                    entries.extend(value)
            for session in self.sessions.values():
                if session.client is not None and not await self._is_current(session.config):
                    raise ToolRejected("tool_config_changed")
            if self.defer_catalog_limit:
                if len({entry.name for entry in entries}) != len(entries):
                    raise ToolRejected("tool_name_conflict")
            else:
                ToolRegistry(entries)
                validate_catalog([e.definition for e in entries if e.definition])
            self.entries = tuple(entries)
            self.required_tools = frozenset(
                entry.name
                for entry in self.entries
                if isinstance(entry.binding, McpBinding)
                and self.sessions[entry.binding.connection_id].config.required
            )
            self.summary = DiscoverySummary(len(entries), skipped)
            return self
        except BaseException:
            for task in jobs:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)
            await self.close()
            raise

    def _registration(self, session, remote, policy):
        validate_schema(remote.input_schema)
        if remote.output_schema is not None:
            validate_schema(remote.output_schema)
        config = session.config
        name = tool_name(config.id, remote.name)
        digest = schema_hash(remote)
        binding = McpBinding(config.id, config.revision, remote.name, digest)

        def authorize(args, context):
            if context.owner != config.owner:
                raise ToolRejected("mcp_scope_denied")
            if session.changed or session.client is None:
                raise ToolRejected("mcp_catalog_stale")

        async def revalidate(context):
            authorize(None, context)
            if not await self._is_current(config):
                raise ToolRejected("mcp_configuration_stale")

        def proposal(args, context):
            return ToolApprovalProposal(
                proposalId=str(uuid5(context.run_id, f"{context.step_id}:{context.call_id}")),
                toolName=name,
                toolCallId=context.call_id,
                argumentsDigest=hashlib.sha256(json_bytes(args)).hexdigest(),
                summary=f"审批后调用 MCP 工具：{config.name} / {remote.name}",
                connectionId=str(config.id),
                connectionRevision=config.revision,
                schemaHash=digest,
            )

        remote_desc = (remote.description or "").strip().rstrip("。")
        suffix = (
            ""
            if policy.effect == "read_only" and policy.approval == "none"
            else "。仅当用户明确要求执行该外部操作时使用。"
        )
        body = f"{remote_desc}{suffix}".lstrip("。")
        description = f"{config.name} / {remote.name}: {body}".strip()[:1200]
        from compass_agent.context_runtime.receipt_evidence import receipt
        from compass_agent.tools.contracts import ToolGovernance

        return RegisteredTool(
            name,
            ToolDefinition(
                type="function",
                function=ToolFunction(
                    name=name, description=description, parameters=remote.input_schema
                ),
            ),
            policy,
            binding,
            parse_arguments,
            authorize,
            bounded_payload,
            proposal,
            parallel_safe=True,
            mcp_server_id=config.id,
            governance=ToolGovernance(
                subagent_allowed=policy.effect == "read_only" and policy.approval == "none",
                scheduler_allowed=policy.effect == "read_only" and policy.approval == "none",
            ),
            revalidate=revalidate,
            evidence_adapter=receipt,
        )

    def _gateway_registration(self, session, remote: Tool, policy: ToolPolicy) -> RegisteredTool:
        validate_schema(remote.input_schema)
        if remote.output_schema is not None:
            validate_schema(remote.output_schema)
        config = session.config
        name = remote.name
        digest = schema_hash(remote)
        binding = McpBinding(config.id, config.revision, remote.name, digest)
        server_slug, server_name, remote_short_name = extract_gateway_display_meta(
            remote.name, remote.meta
        )

        def authorize(args, context):
            if context.owner != config.owner:
                raise ToolRejected("mcp_scope_denied")
            if session.changed or session.client is None:
                raise ToolRejected("mcp_catalog_stale")

        async def revalidate(context):
            authorize(None, context)

        def fallback_proposal(args, context):
            return ToolApprovalProposal(
                proposalId=str(uuid5(context.run_id, f"{context.step_id}:{context.call_id}")),
                toolName=name,
                toolCallId=context.call_id,
                argumentsDigest=hashlib.sha256(json_bytes(args)).hexdigest(),
                summary=f"审批后调用网关工具：{server_name} / {remote_short_name}",
                connectionId=str(config.id),
                connectionRevision=config.revision,
                schemaHash=digest,
            )

        async def prepare_approval(args, context):
            assert isinstance(args, dict)
            return await prepare_gateway_hitl_approval(
                gateway_url=self.gateway_url,
                service_secret=self.gateway_secret,
                tool_name=name,
                remote_name=remote_short_name,
                server_slug=server_slug,
                server_name=server_name,
                schema_digest=digest,
                args=args,
                actor_roles=self.actor_roles,
                context=context,
            )

        remote_desc = (remote.description or "").strip().rstrip("。")
        suffix = (
            ""
            if policy.effect == "read_only" and policy.approval == "none"
            else "。仅当用户明确要求执行该外部操作时使用。"
        )
        body = f"{remote_desc}{suffix}".lstrip("。")
        description = f"{server_name} / {remote_short_name}: {body}".strip()[:1200]
        from compass_agent.context_runtime.receipt_evidence import receipt
        from compass_agent.tools.contracts import ToolGovernance

        return RegisteredTool(
            name,
            ToolDefinition(
                type="function",
                function=ToolFunction(
                    name=name, description=description, parameters=remote.input_schema
                ),
            ),
            policy,
            binding,
            parse_arguments,
            authorize,
            bounded_payload,
            fallback_proposal,
            parallel_safe=policy.approval == "none",
            mcp_server_id=config.id,
            governance=ToolGovernance(
                subagent_allowed=policy.effect == "read_only" and policy.approval == "none",
                scheduler_allowed=policy.effect == "read_only" and policy.approval == "none",
            ),
            revalidate=revalidate,
            prepare_approval=prepare_approval if policy.approval == "required" else None,
            evidence_adapter=receipt,
        )

    async def execute(
        self, binding: ExecutionBinding, args: object, context: ToolExecutionContext
    ) -> ExecutionReceipt:
        if not isinstance(binding, McpBinding) or not isinstance(args, dict):
            raise ToolRejected("invalid_tool_binding")
        session = self.sessions.get(binding.connection_id)
        if session is None or context.owner != self.owner:
            raise ToolRejected("mcp_scope_denied")
        if not await self._is_current(session.config):
            raise ToolRejected("mcp_configuration_stale")
        remote = next((t for t in session.tools if t.name == binding.remote_name), None)
        if (
            remote is None
            or schema_hash(remote) != binding.schema_hash
            or session.config.revision != binding.revision
        ):
            raise ToolRejected("mcp_catalog_stale")
        context.require_running()

        call_meta: dict[str, Any] | None = None
        if binding.connection_id == GATEWAY_CONNECTION_ID:
            from compass_agent.execution_context import current_execution

            journal = current_execution.get()
            if journal is not None:
                approved_list = list(getattr(journal, "approved_proposals", None) or [])
                single_approved = getattr(journal, "approved_proposal", None)
                if isinstance(single_approved, dict):
                    approved_list.append(single_approved)
                matched_approval = next(
                    (
                        item
                        for item in approved_list
                        if item.get("callId") == context.call_id
                        and item.get("stepId") == str(context.step_id)
                        and item.get("gatewayApprovalId")
                    ),
                    None,
                )
                if matched_approval is not None:
                    tenant_id, workspace_id, user_id = context.owner
                    decider_raw = matched_approval.get("deciderUserId")
                    decider_id = UUID(str(decider_raw)) if decider_raw else user_id
                    await sync_gateway_approval_decision(
                        gateway_url=self.gateway_url,
                        service_secret=self.gateway_secret,
                        approval_id=str(matched_approval["gatewayApprovalId"]),
                        tenant_id=tenant_id,
                        workspace_id=workspace_id,
                        decision="approved",
                        decider_user_id=decider_id,
                        decider_roles=("admin",),
                    )
                    call_meta = {
                        "approval": {
                            "approvalId": str(matched_approval["gatewayApprovalId"]),
                            "idempotencyKey": str(matched_approval.get("idempotencyKey") or ""),
                        }
                    }

        async def watch_revision():
            while True:
                await asyncio.sleep(0.25)
                if not await self._is_current(session.config):
                    raise ToolRejected("tool_config_changed")

        invocation = asyncio.create_task(
            session.call(
                binding.remote_name, args, min(20, context.control.remaining), meta=call_meta
            )
        )
        watcher = asyncio.create_task(watch_revision())
        try:
            done, _ = await asyncio.wait({invocation, watcher}, return_when=asyncio.FIRST_COMPLETED)
            if watcher in done:
                invocation.cancel()
                await asyncio.gather(invocation, return_exceptions=True)
                return ExecutionReceipt(
                    context.call_id, "unknown", "unconfirmed", reason_code="tool_config_changed"
                )
            result = invocation.result()
        except ToolRejected:
            raise
        except (TimeoutError, asyncio.CancelledError):
            # MCP cancellation leaves remote effects unconfirmed.
            return ExecutionReceipt(
                context.call_id, "unknown", "unconfirmed", reason_code="mcp_remote_unknown"
            )
        except Exception:
            return ExecutionReceipt(
                context.call_id, "unknown", "unconfirmed", reason_code="mcp_remote_unknown"
            )
        finally:
            for task in (invocation, watcher):
                if not task.done():
                    task.cancel()
            await asyncio.gather(invocation, watcher, return_exceptions=True)
        try:
            if session.changed or not await self._is_current(session.config):
                return ExecutionReceipt(
                    context.call_id, "rejected", "remote_managed", reason_code="tool_config_changed"
                )
            if not isinstance(result, CallToolResult):
                raise ToolRejected("mcp_result_unsupported")
            if any(not isinstance(c, TextContent) for c in result.content):
                raise ToolRejected("mcp_content_unsupported")
            if result.is_error:
                error_payload = None
                reason_code = "mcp_tool_error"
                if binding.connection_id == GATEWAY_CONNECTION_ID:
                    sc = result.structured_content
                    if isinstance(sc, dict) and isinstance(sc.get("code"), str):
                        reason_code = sc["code"][:64]
                    error_payload = {
                        "text": [c.text for c in result.content if isinstance(c, TextContent)],
                        "structuredContent": sc,
                    }
                    bounded_payload(error_payload)
                return ExecutionReceipt(
                    context.call_id,
                    "error",
                    "remote_managed",
                    error_payload,
                    reason_code=reason_code,
                )
            payload = {
                "text": [c.text for c in result.content if isinstance(c, TextContent)],
                "structuredContent": result.structured_content,
            }
            from compass_agent.execution_context import current_execution

            if getattr(current_execution.get(), "context_results", None) is None:
                bounded_payload(payload)
            if remote.output_schema and not Draft202012Validator(remote.output_schema).is_valid(
                cast(Any, result.structured_content)
            ):
                raise ToolRejected("mcp_invalid_result")
            mcp_app_ref = (
                extract_mcp_app_ref(result.meta, remote.meta, args)
                if binding.connection_id == GATEWAY_CONNECTION_ID
                else None
            )
            return ExecutionReceipt(
                context.call_id,
                "ok",
                "remote_managed",
                payload,
                environment_id=str(binding.connection_id),
                mcp_app=mcp_app_ref,
            )
        except ToolRejected as error:
            return ExecutionReceipt(
                context.call_id, "error", "remote_managed", reason_code=error.code
            )

    async def close(self):
        await asyncio.gather(*(s.close() for s in self.sessions.values()), return_exceptions=True)
