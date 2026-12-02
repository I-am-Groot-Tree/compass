"""Static product adapters registered for package-declared output kinds."""


def draft_handlers():
    from compass_agent.dashboards.service import save_draft

    return {"dashboard_bundle": save_draft}


def query_metadata(artifact_kind, query):
    if artifact_kind == "dashboard_bundle":
        from compass_agent.dashboards.replay import snapshot_as_of

        day = snapshot_as_of(query)
        if day is not None:
            return {"as_of_date": day.isoformat()}
    return {}
