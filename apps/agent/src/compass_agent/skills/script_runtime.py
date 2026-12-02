"""Execute pinned, declared NAS scripts and accept their results under the current Run lease."""

import asyncio
import hashlib
import json
import re
from dataclasses import replace
from uuid import UUID, uuid5

from compass_agent.context_runtime.source_access import (
    read_private,
    require_run_sources,
    save_private,
    upsert_private,
)
from compass_agent.execution_context import execution_path
from compass_agent.runtime.entities import AgentSession
from compass_agent.skills.artifacts import query_metadata
from compass_agent.skills.naming import normalize_skill_id
from compass_agent.skills.package import load_generation_manifests
from compass_agent.skills.runtime import read_skill_runtime_state
from compass_agent.tools.contracts import ToolRejected, json_bytes
from compass_agent.tools.errors import ActionableToolError, ActionableToolRejected


def reject(code, message, field, candidates=()):
    return ActionableToolRejected(
        ActionableToolError(
            code,
            "fix_arguments",
            message,
            field=field,
            candidates=tuple(candidates),
            next_action=message,
        )
    )


def pinned_overlay(journal, tx, run, spec):
    if not spec.learned_files:
        return {}
    key = f"skills/overlay/{spec.canonical_id}"
    existing = read_private(journal.store, tx, run.id, key)
    if existing is not None:
        return existing
    from compass_agent.skills.evolution import load_active_files

    scope = tx.get(AgentSession, run.session_id)
    files = load_active_files(
        tx,
        tenant_id=scope.tenant_id,
        workspace_id=scope.workspace_id,
        skill_name=spec.slug,
        file_keys=spec.learned_files,
    )
    save_private(journal.store, tx, run, key, files, [])
    return files


def read_dataset(files, source, limit):
    if not isinstance(source.data, dict):
        raise reject("skill_dataset_invalid", "请选择表格类型的查询结果。", "source_query_ids")
    manifest = source.original
    if not manifest:
        if source.data.get("truncated"):
            raise reject(
                "skill_dataset_partial",
                "查询结果已截断，请按日期或维度汇总后重新查询。",
                "source_query_ids",
            )
        if len(json_bytes(source.data)) > limit:
            raise reject(
                "skill_script_input_limit", "请先聚合明细或缩小日期范围。", "source_query_ids"
            )
        return source.data
    if manifest.get("bytes", limit + 1) > limit or not manifest.get("complete"):
        raise reject("skill_script_input_limit", "请先聚合明细或缩小日期范围。", "source_query_ids")
    path = files.path(UUID(manifest["sessionId"]), manifest["ref"])
    with path.open("rb") as stream:
        original = stream.read(limit + 1)
    if len(original) > limit or hashlib.sha256(original).hexdigest() != manifest["sha256"]:
        raise reject("skill_dataset_changed", "查询原件已变化，请重新查询。", "source_query_ids")
    lines = iter(original.splitlines())
    columns = (
        json.loads(next(lines))["columns"] if manifest.get("rowHeader") else manifest["columns"]
    )
    return {"columns": columns, "rows": [json.loads(row) for row in lines]}


def _revision_signal(journal, tx, run, owner, spec, revision):
    if revision is None:
        return None

    def invalid(field, instruction, candidates=()):
        return reject(
            "skill_revision_invalid",
            "草稿已保存。" + instruction,
            f"params_json.revision{field}",
            candidates,
        )

    if not isinstance(revision, dict):
        return invalid("", "请以对象提供要保存的规范、原句和目标文件。")
    quote = revision.get("quote")
    file_key = revision.get("file_key")
    if (
        not isinstance(quote, str)
        or not 4 <= len(quote) <= 1500
        or quote not in journal.user_question
    ):
        return invalid(".quote", "请提供本轮用户要求长期复用规范的原句。")
    from compass_agent.models.errors import ModelError
    from compass_agent.skills.evolution import TEMPORARY, enqueue_signal, validate_content

    # Inspect the complete source sentence: a quoted substring can omit its temporary qualifier.
    start = journal.user_question.index(quote)
    stop = start + len(quote)
    clause = (
        re.split(r"[。！？；!?;\n]", journal.user_question[:start])[-1]
        + quote
        + re.split(r"[。！？；!?;\n]", journal.user_question[stop:], maxsplit=1)[0]
    )
    if TEMPORARY.search(clause):
        return None
    if not re.search(
        r"今后|以后|每次|每期|始终|记住|团队规范|工作区规则|必须|always|from now on", clause, re.I
    ):
        return invalid(
            ".quote", "请引用用户明确要求长期复用这条规则的语句；一次性要求可省略 revision。"
        )
    if not isinstance(file_key, str) or file_key not in spec.learned_files:
        return invalid(".file_key", "请从此技能登记的工作区文件中选择目标。", spec.learned_files)
    content = revision.get("content") if file_key.endswith(".json") else quote
    try:
        if not isinstance(content, str) or len(content) > 16384:
            raise ValueError()
        validate_content(file_key, content)
    except (ModelError, ValueError):
        return invalid(".content", "请提供符合目标文件格式、长度及工作区约束的规范内容。")
    enqueue_signal(
        tx,
        tenant_id=owner[0],
        workspace_id=owner[1],
        skill_name=spec.slug,
        source_run_id=run.id,
        actor_user_id=owner[2],
        file_key=file_key,
        content=content,
        signal_source="user_revision",
    )


def delivers_selected_skill(journal, run, skill_id, params):
    selection = getattr(journal, "tool_selection", {})
    command = run.config_snapshot.get("command", {})
    constraints = command.get("constraints") or {}
    return (
        not getattr(journal, "goal_id", None)
        and not run.config_snapshot.get("schedule")
        and not command.get("workflowAssetRef")
        and not constraints.get("plan")
        and selection.get("skillIds") == [skill_id]
        and not any(v for k, v in selection.items() if k != "skillIds")
        and params.get("continue_after_save") is not True
    )


async def execute_script(journal, backend, handlers, args, ctx):
    scope = ctx.owner
    slug = normalize_skill_id(args["skill_name"])
    script = args["script_name"]
    try:
        params = json.loads(args["params_json"])
        if not isinstance(params, dict):
            raise ValueError()
    except (ValueError, TypeError):
        raise reject(
            "skill_params_invalid", "params_json 需要一个 JSON 对象。", "params_json"
        ) from None
    path = execution_path.get()
    if path.startswith("root/model:"):
        path = "root"

    def transaction(fn):
        with journal.store.transaction() as tx:
            _, run = journal.store.lock(tx, journal.run_id, ctx.trusted)
            journal.store.require_epoch(run, journal.epoch)
            return fn(tx, run)

    def prepare(tx, run):
        entry, state = read_skill_runtime_state(journal, tx, path)
        if slug not in state["activated"] or slug not in entry.get("eligible_ids", ()):
            raise reject(
                "skill_not_active", "请先加载本轮获准的 Skill。", "skill_name", state["activated"]
            )
        spec = load_generation_manifests(tx, entry["generation"])[slug]
        if script not in spec.scripts:
            raise reject(
                "skill_script_not_allowed",
                "请使用当前 Skill 声明的脚本文件名。",
                "script_name",
                spec.scripts,
            )
        return spec, pinned_overlay(journal, tx, run, spec)

    spec, overlay = await asyncio.to_thread(transaction, prepare)
    script_spec = spec.scripts[script]
    stored = None
    marker = f"skill/build/{slug}/"
    data = {
        "params": params,
        "learned": {k: v["content"] for k, v in overlay.items()},
        "as_of_date": journal.context_date.isoformat(),
    }
    settings = journal.store.source_settings
    limit = getattr(settings, "compass_skill_script_input_max_bytes", 2 * 1024 * 1024)
    sources = {}
    if script_spec.mode == "build":
        datasets = {}
        data["request_text"] = journal.user_question[:4000]
        remaining = limit - len(json_bytes(data))
        for ref in dict.fromkeys(args.get("source_query_ids", ())):
            source = ctx.sources.get(ref)
            if source is None or not source.binding:
                from compass_agent.skills.script_sources import restore

                source = await asyncio.to_thread(restore, journal, ctx, ref)
            if (
                not source
                or source.owner != scope
                or source.run_id != ctx.run_id
                or not source.binding
            ):
                raise reject(
                    "skill_source_denied", "请使用当前 Run 中获准的查询结果。", "source_query_ids"
                )
            if source.revalidate and not await ctx.control.perform(source.revalidate):
                raise reject(
                    "skill_source_stale", "数据授权已变化，请重新取数。", "source_query_ids"
                )
            files = getattr(getattr(journal, "context_results", None), "files", None)
            table = await asyncio.to_thread(read_dataset, files, source, remaining)
            table = {**table, **query_metadata(script_spec.artifact_kind, source.binding["query"])}
            remaining -= len(json_bytes(table)) + len(json_bytes(ref)) + 2
            if remaining < 0:
                raise reject(
                    "skill_script_input_limit", "请先聚合明细或缩小日期范围。", "source_query_ids"
                )
            datasets[ref] = table
            sources[ref] = source.binding
        data["datasets"] = datasets
    else:
        bundle_ref = params.get("bundle_ref")
        if not isinstance(bundle_ref, str) or not re.fullmatch("[0-9a-f]{32}", bundle_ref):
            raise reject("skill_build_required", "请传入构建脚本返回的 bundle_ref。", "params_json")
        stored = await asyncio.to_thread(
            transaction,
            lambda tx, run: read_private(journal.store, tx, run.id, marker + bundle_ref),
        )
        if not stored or stored["kind"] != script_spec.artifact_kind:
            raise reject("skill_build_required", "请使用本轮同类型资产的构建引用。", "params_json")
        data["bundle"] = stored["bundle"]
        sources = stored["sources"]
    if len(json_bytes(data)) > limit:
        raise reject("skill_script_input_limit", "请先聚合明细或缩小日期范围。", "source_query_ids")
    await asyncio.to_thread(
        require_run_sources, journal.store, ctx.run_id, ctx.trusted, epoch=journal.epoch
    )
    try:
        receipt = await backend.execute_skill_script(
            ctx, generation=spec.generation_dir, slug=spec.slug, script=script, data=data
        )
    except ToolRejected as exc:
        raise reject(exc.code, "请检查只读脚本挂载和输入数据后重试。", "script_name") from None
    if receipt.status != "ok" or not isinstance(receipt.payload, dict):
        if receipt.cleanup == "unconfirmed":
            return receipt
        raise reject(
            receipt.reason_code or "skill_script_failed",
            "脚本执行未完成，请检查输入和只读包代次。",
            "script_name",
        )
    output = receipt.payload
    if len(json_bytes(output)) > getattr(
        settings, "compass_skill_script_result_max_bytes", 1024 * 1024
    ):
        raise reject("skill_script_result_limit", "请精简明细或拆分数据集。", "source_query_ids")
    violations = output.get("violations", [])
    blocking = [v for v in violations if v["severity"] == "blocking"]
    failure_key = f"skill/repair/{slug}"
    if blocking:
        await asyncio.to_thread(
            transaction,
            lambda tx, run: upsert_private(
                journal.store, tx, run, failure_key, [v["rule_code"] for v in blocking[:8]], []
            ),
        )
        raise reject(
            "skill_validation_blocking",
            blocking[0]["fix"],
            blocking[0]["target_id"],
            [f"{v['target_id']}: {v['rule_code']}" for v in blocking],
        )
    await asyncio.to_thread(
        require_run_sources, journal.store, ctx.run_id, ctx.trusted, epoch=journal.epoch
    )

    def accept(tx, run):
        if script_spec.mode == "build":
            bundle = output["bundle"]
            ref = uuid5(run.id, f"{ctx.step_id}:{ctx.call_id}").hex
            save_private(
                journal.store,
                tx,
                run,
                marker + ref,
                {"kind": script_spec.artifact_kind, "bundle": bundle, "sources": sources},
                [],
            )
            return {**output.get("preview", {}), "bundle_ref": ref}
        assert stored is not None
        handler = handlers.get(script_spec.artifact_kind)
        if not handler:
            raise reject("skill_artifact_unavailable", "此资产类型缺少处理器。", "script_name")
        bundle = {**stored["bundle"], **output.get("patch", {}), "warnings": violations}
        learned_id = next((UUID(v["id"]) for v in overlay.values()), None)
        draft = handler(
            tx,
            run=run,
            owner=scope,
            skill_name=spec.slug,
            skill_version=spec.generation_dir,
            learned_version_id=learned_id,
            bundle=bundle,
            sources=sources,
        )
        if delivery_format := draft.get("deliveryFormat"):
            upsert_private(
                journal.store,
                tx,
                run,
                f"skill/fulfilled/{path}/{delivery_format}",
                {"draftId": draft["draftId"]},
                [],
            )
        revision_error = _revision_signal(journal, tx, run, scope, spec, params.get("revision"))
        if revision_error:
            # Return the repair after the transaction commits the accepted asset.
            return revision_error
        if (
            path == "root"
            and script_spec.completion_message
            and draft.get("draftId")
            and delivers_selected_skill(journal, run, slug, params)
        ):
            save_private(
                journal.store,
                tx,
                run,
                f"skill/delivery/{path}/{ctx.step_id}/{ctx.call_id}",
                {"message": script_spec.completion_message},
                [],
            )
        fixed = read_private(journal.store, tx, run.id, failure_key)
        if fixed and script_spec.self_heal_file:
            from compass_agent.skills.evolution import enqueue_signal

            enqueue_signal(
                tx,
                tenant_id=scope[0],
                workspace_id=scope[1],
                skill_name=spec.slug,
                source_run_id=run.id,
                actor_user_id=scope[2],
                file_key=script_spec.self_heal_file,
                content="生成草稿时预先检查已修复的校验项：" + "、".join(fixed),
                signal_source="script_self_heal",
            )
            upsert_private(journal.store, tx, run, failure_key, [], [])
        return {**output.get("preview", {}), **draft, "warnings": violations}

    result = await asyncio.to_thread(transaction, accept)
    if isinstance(result, ActionableToolRejected):
        raise result
    return replace(
        receipt, payload=result, source_deps=tuple(s["witness"] for s in sources.values())
    )
