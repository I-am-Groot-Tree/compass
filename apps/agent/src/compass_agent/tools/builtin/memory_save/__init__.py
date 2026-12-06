"""Persist a single explicitly requested memory."""

import json
import re
from hashlib import sha256
from typing import Literal
from uuid import uuid5

from pydantic import Field

from compass_agent.execution_context import current_execution
from compass_agent.llm.continuation import canonical
from compass_agent.memory.client import MemoryType
from compass_agent.memory.tool import Arguments, memory_tool
from compass_agent.schemas import ToolApprovalProposal
from compass_agent.tools.catalog_contracts import ToolSpec
from compass_agent.tools.contracts import PreparedApproval
from compass_agent.tools.errors import ActionableToolError, ActionableToolRejected


class Save(Arguments):
    content: str = Field(
        min_length=1, max_length=500, description="精炼的一条偏好、例外或经验，至多 500 字。"
    )
    memory_type: MemoryType = Field(description="记忆类型，分开保存偏好与有期限的业务背景。")
    scope_level: Literal["user", "workspace"] = Field(
        description="默认为个人 user；仅在用户明确要求工作区共享时选择 workspace。"
    )
    valid_days: int | None = Field(
        None,
        ge=0,
        le=3650,
        description="有效天数。中期记忆省略时取 60 天，长期记忆省略时持续有效。",
    )
    entity_tags: list[str] | None = Field(
        None, max_length=8, description="至多八个关联实体或业务域关键词。"
    )


# These phrases only select whether to offer a confirmation card. Only an owner's
# approval tied to this exact call and payload authorizes workspace visibility.
_QUOTED = re.compile(
    r'```.*?(?:```|$)|`[^`]*`|“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"'
    r"|(?<!\w)'[^']*'(?!\w)|^\s*>.*?$",
    re.S | re.M,
)
_SHARE = re.compile(
    r"(?:共享|分享|同步|发布|公开)(?:给|到|至|于|在|让)?(?:本|整个|当前|我的|我们|全体|全部|所有|的|这)?"
    r"(?:工作区|团队|同事)|(?:给|向|与|对|在)(?:整个|当前|全体|所有)?(?:工作区|团队|同事)"
    r"(?:成员|同事)?(?:共享|分享|公开)|"
    r"让(?:整个|所有|其他)?(?:团队|工作区|同事)(?:成员|同事)?(?:都|也)?(?:能|可以)?看(?:见|到)|"
    r"\b(?:share|publish)\b.{0,150}\b(?:with|to|in)\s+(?:(?:our|my|the|this|all)\s+)*"
    r"(?:workspace|team|colleagues)\b",
    re.I,
)
_INDIRECT = re.compile(
    r"(?:不|别).{0,12}(?:分享|共享|公开|同步|发布|让.{0,8}看)|"
    r"仅个人|只给我|仅自己|私下|不对外|转述|引用|举例|假设|[他她]说|提到|原文|示例|"
    r"\b(?:not|never|only me|private|said|quoted?|example|hypothetical|if)\b|n['’]t\b",
    re.I,
)


def offer_workspace_share(args, execution):
    journal = current_execution.get()
    if args["scope_level"] != "workspace" or not journal or journal.run_id != execution.run_id:
        return False
    question = _QUOTED.sub("", journal.user_question)
    return any(
        _SHARE.search(clause) and not _INDIRECT.search(clause)
        for clause in re.split(r"[。！？；!?;\n]", question)
    )


async def prepare_share(args, execution):
    if not offer_workspace_share(args, execution):
        return None
    # The indented JSON block renders multiline content as data and preserves every
    # audience-visible field. An oversized proposal must never hide or truncate a value.
    details = json.dumps({k: v for k, v in args.items() if k != "scope_level"}, ensure_ascii=False)
    summary = "共享到当前工作区后，其他成员可读取下面这条记忆。请确认正文和标签。\n\n    " + details
    if len(summary) > 2000:
        raise ActionableToolRejected(
            ActionableToolError(
                "invalid_parameters",
                "fix_arguments",
                "记忆内容超出确认卡容量。",
                next_action="请缩短正文或标签，确保用户可以看到并确认完整内容。",
            )
        )
    return PreparedApproval(
        ToolApprovalProposal(
            proposalId=str(
                uuid5(execution.run_id, f"memory-share:{execution.step_id}:{execution.call_id}")
            ),
            toolName="memory_save",
            toolCallId=execution.call_id,
            argumentsDigest=sha256(canonical(args)).hexdigest(),
            summary=summary,
        ),
        {"kind": "memory_share"},
    )


async def save(client, args, execution):
    scope = "user"
    if offer_workspace_share(args, execution):
        journal = current_execution.get()
        decisions = list(journal.approved_proposals)
        if journal.approved_proposal:
            decisions.append(journal.approved_proposal)
        if not any(
            decision.get("kind") == "memory_share"
            and decision.get("toolName") == "memory_save"
            and decision.get("stepId") == str(execution.step_id)
            and decision.get("callId") == execution.call_id
            and decision.get("args") == args
            for decision in decisions
        ):
            raise ActionableToolRejected(
                ActionableToolError(
                    "memory_share_confirmation_required",
                    "clarify_with_user",
                    "共享这条记忆需要用户确认。",
                    next_action="请等待用户确认本条记忆的共享范围及正文。",
                )
            )
        scope = "workspace"
    item_id = uuid5(execution.run_id, f"memory:{execution.step_id}:{execution.call_id}")
    result = await client.save(
        args | {"scope_level": scope}, run_id=execution.run_id, item_id=item_id
    )
    return result | {"scope_level": scope}


SPEC: ToolSpec = memory_tool("memory_save", Save, save, writes=True, prepare_approval=prepare_share)
