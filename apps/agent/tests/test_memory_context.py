"""Memory section limits include XML and preserve the user's actual question."""

import asyncio
import time
from types import SimpleNamespace
from uuid import uuid4
from xml.etree import ElementTree

import httpx
import pytest
from compass_agent.context_runtime.memory_provider import load_memory, render_memory
from compass_agent.memory.client import MemoryServiceClient
from compass_agent.memory.recent_prompts import compact_user_prompt

from .test_agent_run import CHAT


def test_compact_questions_and_structured_pastes():
    assert compact_user_prompt("谢谢！！") is None
    assert compact_user_prompt("好的") is None
    assert compact_user_prompt("明白") is None
    assert compact_user_prompt("请分析\n```sql\nSELECT * FROM sales\n```\n哪些渠道下滑？") == (
        "请分析 [含代码/数据片段] 哪些渠道下滑？"
    )
    for row in ("| 订单 | 金额 |", "2026-05-25 10:00 INFO import", "DEBUG trace"):
        assert compact_user_prompt("附件\n" + (row + "\n") * 5 + "这里是什么趋势？") == (
            "附件 [含代码/数据片段] 这里是什么趋势？"
        )
    raw = "先看华东" + "渠道金额" * 1500 + "最后比较七天退款率"
    assert compact_user_prompt(raw) == raw[:180] + "…" + raw[-55:]


def test_render_priority_limits_escape_and_reference_ids():
    def item(text, kind):
        return {
            "id": str(uuid4()),
            "scope_level": "user",
            "memory_type": kind,
            "valid_from": "2026-12-01",
            "valid_to": "2027-01-31",
            "content": text,
        }

    preferences = [item("动作优先<&", "user_preference") for _ in range(8)]
    business = [item("异常" * 220, "business_exception") for _ in range(8)]
    recalled = [
        preferences[0],
        *(item("决策" * 200, "decision_trace") for _ in range(8)),
    ]
    recent = [("2026-12-05", "开头" + "问题" * 115 + "我的结尾") for _ in range(12)]
    rendered = render_memory(
        {"user_preferences": preferences, "active_business_context": business}, recent, recalled
    )
    assert rendered is not None and len(rendered.encode()) <= 2800
    doc = ElementTree.fromstring(rendered)
    for section, limit in (
        ("user_preferences", 600),
        ("active_business_context", 700),
        ("recent_user_focus", 700),
        ("recalled_memories", 800),
    ):
        tag = doc.find(section)
        assert tag is not None
        tag.tail = None
        assert len(ElementTree.tostring(tag, encoding="utf-8")) <= limit
    assert doc.findtext("recent_user_focus", "").rstrip().endswith("我的结尾")
    assert "动作优先<&" in doc.findtext("user_preferences", "")
    assert rendered.count(preferences[0]["id"]) == 1


@pytest.mark.parametrize("slow", [False, True])
def test_unavailable_memory_preserves_local_focus(monkeypatch, slow):
    async def handler(request):
        if slow:
            await asyncio.sleep(2.5)
        raise httpx.ConnectError("offline", request=request)

    assert CHAT.scope.kind == "tenant"
    client = MemoryServiceClient(
        "http://memory.test",
        "test",
        CHAT.scope,
        CHAT.actor_user_id,
        transport=httpx.MockTransport(handler),
    )
    monkeypatch.setattr(MemoryServiceClient, "from_settings", lambda *_args: client)
    store = SimpleNamespace(
        source_settings=None,
        recent_prompts=SimpleNamespace(read=lambda *_args: [("2026-12-06", "退货率最近怎么样？")]),
    )
    started = time.monotonic()
    xml = asyncio.run(load_memory(store, CHAT, uuid4(), "本月分析", search=True))
    assert xml and "退货率最近怎么样？" in xml
    assert time.monotonic() - started < 2.2
