"""Private, Run-bound query inputs for script calls after a worker handoff."""

from compass_agent.context_runtime.source_access import read_private, save_private
from compass_agent.data_connections.connections import DataConnections
from compass_agent.documents.client import restrict_connections
from compass_agent.tools.contracts import AuthorizedInput


def enabled(journal):
    return "run_skill_script" in (getattr(journal, "tool_entries", None) or {})


def retain(journal, ref, source):
    with journal.store.transaction() as tx:
        _, run = journal.store.lock(tx, journal.run_id)
        journal.store.require_epoch(run, journal.epoch)
        save_private(
            journal.store,
            tx,
            run,
            "skill/source/" + ref,
            {"binding": source.binding, "data": source.data, "original": source.original},
            [],
        )


def restore(journal, ctx, ref):
    with journal.store.transaction() as tx:
        _, run = journal.store.lock(tx, ctx.run_id, ctx.trusted)
        journal.store.require_epoch(run, journal.epoch)
        saved = read_private(journal.store, tx, run.id, "skill/source/" + ref)
    if not saved:
        return None
    binding = saved["binding"]
    plan = binding["query"]
    connections = DataConnections(
        journal.store.engine, journal.store.source_settings
    ).bindings_for_run(ctx.trusted.scope)
    current = restrict_connections(connections, binding.get("search_snapshot"))
    if not any(
        str(c.connection_id or c.workspace_id) == plan["connection_id"]
        and c.revision == plan["revision"]
        and c.role == plan.get("role", c.role)
        for c in current
    ):
        return None
    return AuthorizedInput(
        ctx.run_id, ctx.owner, saved["data"], binding=binding, original=saved["original"]
    )
