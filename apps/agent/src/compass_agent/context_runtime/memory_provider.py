"""Scoped memory, rendered as reference material for an ordinary Chat turn."""

import asyncio
from hashlib import sha256
from html import escape

from compass_agent.context_security.redactor import redact
from compass_agent.tools.result_store import byte_tokens

SECTION_BUDGETS = {
    "user_preferences": 600,
    "active_business_context": 700,
    "recent_user_focus": 700,
    "recalled_memories": 800,
}
TOTAL_BUDGET = 2800


def memory_position(messages, digest):
    if digest:
        for index, message in enumerate(messages):
            if (
                message.role == "user"
                and sha256((message.content or "").encode()).hexdigest() == digest
            ):
                return index
    return None


def _record(item):
    fields = [f"id:{item['id']}", item["scope_level"], item["memory_type"]]
    if item.get("valid_to"):
        fields.append(f"valid:{item['valid_from'][:10]}..{item['valid_to'][:10]}")
    content, _ = redact(item["content"])
    return f"- [{' | '.join(fields)}] ", content


def _bounded_line(prefix, content, budget):
    prefix = escape(prefix)
    line = prefix + escape(content)
    if byte_tokens(line) <= budget:
        return line
    # The newest long question may exceed a complete section even after its 240-char
    # limit. Retain its original question at the tail while fitting the escaped XML.
    low, high, best = 1, len(content) - 1, ""
    while low <= high:
        keep = (low + high) // 2
        tail = max(1, keep // 4)
        candidate = prefix + escape(content[: keep - tail] + "…" + content[-tail:])
        if byte_tokens(candidate) <= budget:
            best, low = candidate, keep + 1
        else:
            high = keep - 1
    return best


def render_memory(preload, recent, recalled):
    preferences = preload.get("user_preferences", [])[:8]
    business = preload.get("active_business_context", [])[:8]
    seen = {item["id"] for item in [*preferences, *business]}
    sources = {
        "user_preferences": [_record(item) for item in preferences],
        "active_business_context": [_record(item) for item in business],
        "recent_user_focus": [(f"- [{date}] ", text) for date, text in recent[:12]],
        "recalled_memories": [_record(item) for item in recalled[:8] if item["id"] not in seen],
    }
    if not any(sources.values()):
        return None
    # Include tags, delimiters and escaped data in both bounds. Spend the global
    # remainder in priority order while reserving closing tags of every section.
    root = "<memory_context>\n{}\n</memory_context>"
    shells = {name: f"<{name}>\n{{}}</{name}>" for name in sources}
    space = TOTAL_BUDGET - byte_tokens(
        root.format("\n".join(s.format("") for s in shells.values()))
    )
    sections = []
    for name, entries in sources.items():
        available = min(space, SECTION_BUDGETS[name] - byte_tokens(shells[name].format("")))
        lines = []
        for prefix, content in entries:
            if lines and byte_tokens(escape(prefix + content)) + 1 > available:
                break
            line = _bounded_line(prefix, content, available - 1)
            if not line:
                break
            cost = byte_tokens(line) + 1
            lines.append(line + "\n")
            available -= cost
            space -= cost
        sections.append(shells[name].format("".join(lines)))
    return root.format("\n".join(sections))


async def load_memory(store, trusted, run_id, question, *, search):
    from compass_agent.memory.client import MemoryServiceClient, MemoryServiceError

    client = MemoryServiceClient.from_settings(store.source_settings, trusted)

    async def preload():
        if client is not None:
            try:
                return await client.preload()
            except MemoryServiceError:
                pass
        return {}

    async def recall():
        if client is not None and search and question:
            try:
                return (await client.search(query=question[:200], limit=8))["items"]
            except MemoryServiceError:
                pass
        return []

    default, recent, recalled = await asyncio.gather(
        preload(), asyncio.to_thread(store.recent_prompts.read, trusted, run_id), recall()
    )
    return render_memory(default, recent, recalled)
