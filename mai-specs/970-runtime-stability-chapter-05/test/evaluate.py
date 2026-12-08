"""Exercise the checkout at cwd. The same external driver can evaluate the pristine tag."""

import argparse
import base64
import hashlib
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import UTC, datetime
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from uuid import uuid4

import httpx
from redis import Redis
from sqlalchemy import create_engine, event

ROOT = Path.cwd().resolve()
HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(ROOT / "apps/agent/tests/replica_e2e"), str(ROOT)]
from compass_agent.runtime.message_reader import MessageReader
from compass_agent.runtime.redis_stream import RedisStream
from compass_agent.runtime.stream_publication import publication_keys
from compass_agent.schemas import TrustedContext
from runtime_e2e import BusinessAPI, body, ready
from runtime_e2e_env import IsolatedRuntime, wait_until

from apps.agent.tests.context_fixture import install_prompts


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def milliseconds(start):
    return round((time.perf_counter() - start) * 1000, 2)


def get_frames(client, url, headers, *, params=None, first=False):
    ids, packets = [], []
    with client.stream("GET", url, headers=headers, params=params, timeout=12) as reply:
        if reply.status_code != 200:
            return reply.status_code, [], [], json.loads(reply.read())["error"]["code"]
        for line in reply.iter_lines():
            if line.startswith("id: "):
                ids.append(line[4:])
            if line.startswith("data: "):
                packets.extend(json.loads(line[6:])["packets"])
                if first:
                    break
    return 200, ids, packets, None


def run_round(directory, number):
    cases = {}
    timeline = []
    with ExitStack() as stack, httpx.Client(trust_env=False, timeout=12) as client:
        runtime = IsolatedRuntime(stack, directory)
        runtime.environment["PYTHONPATH"] += os.pathsep + str(HERE)
        engine = create_engine(runtime.environment["DATABASE_URL"])
        stack.callback(engine.dispose)
        install_prompts(engine)
        subprocess.run(
            [sys.executable, "-m", "compass_agent.seed"], env=runtime.environment, check=True
        )
        auth, _ = runtime.http("auth", "homework_auth:app")
        ready(client, auth, "/openapi.json")
        url, worker = runtime.http(
            "agent",
            "runtime_e2e_host:create_agent",
            factory=True,
            COMPASS_WEB_AUTHZ_URL=auth + "/authorize",
        )
        ready(client, url, "/readyz")
        api = BusinessAPI(runtime, client)
        model = api.provider(url)
        headers = api.headers(api.actor_a)
        redis = stack.enter_context(
            Redis.from_url(
                runtime.environment["COMPASS_REDIS_URL"],
                password=runtime.environment["COMPASS_REDIS_PASSWORD"],
            )
        )

        def record(case, passed, start, request_ms=None, **observed):
            cases[case] = {
                "passed": bool(passed),
                "ms": milliseconds(start),
                "requestMs": request_ms,
                **observed,
            }

        diagnostics = {
            "Authorization": headers["Authorization"],
            "X-Compass-Context": base64.urlsafe_b64encode(
                json.dumps(
                    {
                        "actor_user_id": api.actor_a,
                        "scope": {"kind": "platform"},
                        "purpose": "runtime_diagnostics",
                    }
                ).encode()
            )
            .decode()
            .rstrip("="),
        }

        def submit(question, session=None):
            command = {"requestId": str(uuid4()), "selection": model, "question": question}
            if session:
                command["sessionId"] = session
            return body(
                client.post(url + "/v1/analysis/sessions/submit", headers=headers, json=command),
                202,
            )

        def endpoint(rid, action):
            return f"{url}/v1/analysis/runs/{rid}/{action}"

        def post(rid, action, command, actor_headers=None):
            return client.post(
                endpoint(rid, action), headers=actor_headers or headers, json=command
            )

        def new_command(rid):
            return {"requestId": str(uuid4()), "expectedVersion": api.run(rid)["version"]}

        def projected(receipt, expected):
            def fetch():
                doc = body(
                    client.get(
                        f"{url}/v1/analysis/sessions/{receipt['sessionId']}/messages",
                        headers=headers,
                        params={"runId": receipt["runId"]},
                    ),
                    200,
                )
                for packet in doc["packets"]:
                    if (
                        packet["event"]["type"] == "run.upsert"
                        and packet["event"]["payload"]["status"] == expected
                    ):
                        return doc

            return wait_until(fetch, f"missing projected {expected}")

        def answer(doc):
            return [
                p["event"]["payload"]["content"].get("text")
                for p in doc["packets"]
                if p["event"]["type"] == "message.upsert"
                and p["event"]["payload"]["role"] == "assistant"
                and p["event"]["payload"]["status"] == "completed"
            ]

        def pause_at_boundary():
            receipt = submit("lesson20-ci:hold")
            rid = receipt["runId"]
            api.held(rid, worker)
            _, ids, prefix, _ = get_frames(client, endpoint(rid, "events"), headers, first=True)
            assert ids and prefix
            body(post(rid, "pause", new_command(rid)), 200)
            (directory / f"release-{rid}").touch()
            api.status(rid, "paused", "parked")
            projected(receipt, "paused")
            return receipt, ids[-1], prefix

        def expire(rid, *, terminal):
            keys = publication_keys(RedisStream.key(rid))
            if terminal:
                wait_until(lambda: redis.ttl(keys[0]) > 0, "terminal TTL not set")
            ttl = redis.ttl(keys[0])
            with redis.pipeline() as pipe:
                for key in keys:
                    pipe.pexpire(key, 1)
                pipe.execute()
            wait_until(lambda: redis.exists(*keys) == 0, "test stream still present")
            return ttl

        start = time.perf_counter()
        initial = submit("汇总本次样本金额。")
        api.status(initial["runId"], "completed", "done")
        first_answer = answer(projected(initial, "completed"))
        follow = submit("继续核对同一批样本。", initial["sessionId"])
        api.status(follow["runId"], "completed", "done")
        second_answer = answer(projected(follow, "completed"))
        record(
            "C01",
            first_answer == second_answer == ["验收汇总金额 380 分。"]
            and follow["sessionId"] == initial["sessionId"]
            and follow["runId"] != initial["runId"],
            start,
            runIds=[initial["runId"], follow["runId"]],
            answers=[first_answer, second_answer],
        )

        start = time.perf_counter()
        receipt, event_id, prefix = pause_at_boundary()
        rid = receipt["runId"]
        cmd = new_command(rid)
        sent = time.perf_counter()
        accepted = body(post(rid, "resume", cmd), 200)
        resume_ms = milliseconds(sent)
        row = api.status(rid, "completed", "done")
        final_answer = answer(projected(receipt, "completed"))
        counts = {name: len(api.audit(rid, name)) for name in ("calculated", "finished")}
        record(
            "C06",
            final_answer == ["验收汇总金额 380 分。"]
            and counts == {"calculated": 1, "finished": 1},
            start,
            resume_ms,
            runId=rid,
            claims=row["claim_count"],
            effects=counts,
            receipt=accepted,
        )
        run_timeline = body(
            client.get(f"{url}/v1/analysis/runs/{rid}/timeline", headers=diagnostics), 200
        )
        stream_url = endpoint(rid, "events")
        _, frame_ids, packets, _ = get_frames(client, stream_url, headers)
        all_ids = [p["packetId"] for p in packets]
        prefix_ids = [p["packetId"] for p in prefix]
        assert prefix_ids == all_ids[: len(prefix_ids)] and len(prefix_ids) < len(all_ids)
        suffix = all_ids[len(prefix_ids) :]
        for key, query, event_header, expected in (
            ("C02", {"after": event_id.split(":")[1]}, None, suffix),
            ("C03", None, event_id, suffix),
            ("C04", {"after": "0-0"}, frame_ids[-1], []),
        ):
            start = time.perf_counter()
            sent = {**headers, "Last-Event-ID": event_header} if event_header else headers
            status, frames, received, code = get_frames(client, stream_url, sent, params=query)
            actual = [p["packetId"] for p in received]
            seen = set(prefix_ids if expected else all_ids)
            record(
                key,
                status == 200 and actual == expected,
                start,
                milliseconds(start),
                runId=rid,
                http=status,
                after=(query or {}).get("after"),
                lastEventId=event_header,
                error=code,
                expectedPackets=len(expected),
                actualPackets=len(actual),
                frames=len(frames),
                duplicatePackets=sum(packet_id in seen for packet_id in actual),
            )

        start = time.perf_counter()
        status, _, received, code = get_frames(
            client,
            stream_url,
            {**headers, "Last-Event-ID": f"{initial['runId']}:{event_id.split(':')[1]}"},
        )
        record(
            "C05",
            (status, code) == (422, "cursor_invalid") and not received,
            start,
            milliseconds(start),
            runId=rid,
            http=status,
            error=code,
            actualPackets=len(received),
        )
        for packet in packets:
            event_value = packet["event"]
            if event_value["type"] == "run.upsert":
                v = event_value["payload"]
                timeline.append(
                    {
                        "at": packet["occurredAt"],
                        "runId": rid,
                        "seq": packet["seq"],
                        "version": v["version"],
                        "status": v["status"],
                        "reason": v.get("reasonCode"),
                    }
                )
        ttl = expire(rid, terminal=True)
        for key, command in (
            ("C07", cmd),
            ("C08", {**cmd, "expectedVersion": cmd["expectedVersion"] + 1}),
        ):
            start = time.perf_counter()
            response = post(rid, "resume", command)
            request_ms = milliseconds(start)
            value = response.json()
            error = value.get("error", {}).get("code")
            same = value == accepted
            after = api.run(rid)
            stable = (
                after["claim_count"] == row["claim_count"]
                and after["status"] == "completed"
                and len(api.audit(rid, "finished")) == 1
            )
            expected = (
                (response.status_code == 200 and same)
                if key == "C07"
                else (response.status_code, error) == (409, "request_conflict")
            )
            record(
                key,
                expected and stable,
                start,
                request_ms,
                runId=rid,
                http=response.status_code,
                error=error,
                sameReceipt=same,
                claims=after["claim_count"],
                claimsBefore=row["claim_count"],
                runStatus=after["status"],
                ttlBeforeInjection=ttl,
            )
        other = post(rid, "resume", cmd, api.headers(api.actor_b))
        assert other.status_code in (403, 404)
        start = time.perf_counter()
        concurrent, _, _ = pause_at_boundary()
        crid = concurrent["runId"]
        shared = new_command(crid)
        barrier = Barrier(2)

        def replay():
            barrier.wait(timeout=5)
            sent = time.perf_counter()
            return post(crid, "resume", shared), milliseconds(sent)

        with ThreadPoolExecutor(2) as pool:
            futures = [pool.submit(replay) for _ in range(2)]
            timed = [future.result(timeout=15) for future in futures]
        replies = [reply for reply, _ in timed]
        row = api.status(crid, "completed", "done")
        counts = {name: len(api.audit(crid, name)) for name in ("calculated", "finished")}
        record(
            "C10",
            all(x.status_code == 200 for x in replies)
            and replies[0].json() == replies[1].json()
            and counts == {"calculated": 1, "finished": 1}
            and row["claim_count"] == 2,
            start,
            max(elapsed for _, elapsed in timed),
            runId=crid,
            http=[x.status_code for x in replies],
            sameReceipt=replies[0].json() == replies[1].json(),
            effects=counts,
            claims=row["claim_count"],
        )
        start = time.perf_counter()
        paused, _, _ = pause_at_boundary()
        pr = paused["runId"]
        ttl = expire(pr, terminal=False)
        sent = time.perf_counter()
        response = post(pr, "resume", new_command(pr))
        request_ms = milliseconds(sent)
        row = api.run(pr)
        code = response.json().get("error", {}).get("code")
        record(
            "C09",
            (response.status_code, code, row["status"], row["job_status"])
            == (410, "stream_data_lost", "paused", "parked")
            and row["claim_count"] == 1
            and not api.audit(pr, "finished"),
            start,
            request_ms,
            runId=pr,
            http=response.status_code,
            error=code,
            runStatus=row["status"],
            jobStatus=row["job_status"],
            claims=row["claim_count"],
            ttlBeforeInjection=ttl,
        )

        def pause_then_resume():
            """Resume as soon as the client sees the paused event, as the Web resume button does."""
            receipt = submit("lesson20-ci:hold")
            rid = receipt["runId"]
            api.held(rid, worker)
            _, ids, _, _ = get_frames(client, endpoint(rid, "events"), headers, first=True)
            body(post(rid, "pause", new_command(rid)), 200)
            (directory / f"release-{rid}").touch()
            start, first, settled = time.perf_counter(), None, None
            with client.stream(
                "GET",
                endpoint(rid, "events"),
                headers=headers,
                params={"after": ids[-1].partition(":")[2]},
                timeout=12,
            ) as reply:
                for line in reply.iter_lines():
                    if line.startswith("data: "):
                        for packet in json.loads(line[6:])["packets"]:
                            state = packet["event"]["payload"]
                            if (
                                packet["event"]["type"] != "run.upsert"
                                or state["status"] != "paused"
                            ):
                                continue
                            if first is None:
                                shown = milliseconds(start)
                                response = post(
                                    rid,
                                    "resume",
                                    {
                                        "requestId": str(uuid4()),
                                        "expectedVersion": state["version"],
                                    },
                                )
                                first = {
                                    "shownMs": shown,
                                    "version": state["version"],
                                    "http": response.status_code,
                                    "error": response.json().get("error", {}).get("code"),
                                    "currentVersion": response.json()
                                    .get("error", {})
                                    .get("currentVersion"),
                                    "jobStatus": api.run(rid)["job_status"],
                                    "streamTtl": redis.ttl(RedisStream.key(rid)),
                                }
                            elif state["version"] > first["version"] and settled is None:
                                settled = milliseconds(start)
                    if settled is not None or milliseconds(start) > 5000:
                        break
                    if first is not None and first["http"] == 200:
                        break
            assert first is not None
            # The Web client retries a resume version_conflict once with the reported version.
            web = None
            if first["error"] == "version_conflict" and first["currentVersion"]:
                web = post(
                    rid,
                    "resume",
                    {"requestId": str(uuid4()), "expectedVersion": first["currentVersion"]},
                ).status_code
            retry = None
            if first["http"] != 200 and web != 200:
                api.status(rid, "paused", "parked")
                retry = post(rid, "resume", new_command(rid)).status_code
            done = api.status(rid, "completed", "done")
            return {
                "runId": rid,
                **first,
                "settledMs": settled,
                "webRetryHttp": web,
                "retryHttp": retry,
                "completedMs": milliseconds(start),
                "claims": done["claim_count"],
                "effects": [len(api.audit(rid, kind)) for kind in ("calculated", "finished")],
            }

        pause_resume = [pause_then_resume() for _ in range(3)]

        def errors(name):
            return redis.info("errorstats").get(f"errorstat_{name}", {}).get("count", 0)

        oom_before, mark = errors("OOM"), len((directory / "agent.log").read_text().splitlines())
        redis.config_set("maxmemory", redis.info("memory")["used_memory"] + 2048)
        try:
            stalled = submit("汇总本次样本金额。")["runId"]
            time.sleep(10)
            row = api.run(stalled)
            redis_full = {
                "runId": stalled,
                "afterTenSeconds": [row["status"], row["job_status"], row["claim_count"]],
                "readyzHttp": client.get(url + "/readyz").status_code,
                "secondSubmit": [
                    (
                        reply := client.post(
                            url + "/v1/analysis/sessions/submit",
                            headers=headers,
                            json={
                                "requestId": str(uuid4()),
                                "selection": model,
                                "question": "汇总本次样本金额。",
                            },
                        )
                    ).status_code,
                    reply.json().get("error", {}).get("code"),
                ],
                "undeliveredOutbox": api.query(
                    "SELECT count(*) AS n FROM agent_outbox "
                    "WHERE run_id=%s AND delivered_at IS NULL",
                    stalled,
                )["n"],
                "redisOomRejections": errors("OOM") - oom_before,
                "agentNonAccessLogLines": [
                    line
                    for line in (directory / "agent.log").read_text().splitlines()[mark:]
                    if "HTTP/1.1" not in line
                ],
            }
        finally:
            redis.config_set("maxmemory", 0)
        start = time.perf_counter()
        api.status(stalled, "completed", "done", timeout=40)
        redis_full["recoveredMs"] = milliseconds(start)

        # Near the limit (93% of maxmemory) writes still succeed; a new submission is observed.
        mark = len((directory / "agent.log").read_text().splitlines())
        redis.config_set("maxmemory", int(redis.info("memory")["used_memory"] / 0.93))
        try:
            time.sleep(1.5)
            reply = client.post(
                url + "/v1/analysis/sessions/submit",
                headers=headers,
                json={
                    "requestId": str(uuid4()),
                    "selection": model,
                    "question": "汇总本次样本金额。",
                },
            )
            high_water = {
                "submit": [reply.status_code, reply.json().get("error", {}).get("reasonCode")],
                "readyzHttp": client.get(url + "/readyz").status_code,
                "agentNonAccessLogLines": [
                    line
                    for line in (directory / "agent.log").read_text().splitlines()[mark:]
                    if "HTTP/1.1" not in line
                ],
            }
        finally:
            redis.config_set("maxmemory", 0)
        time.sleep(1.5)

        raw = headers["X-Compass-Context"]
        context = TrustedContext.model_validate_json(
            base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
        )
        statements = []
        event.listen(
            engine,
            "before_cursor_execute",
            lambda conn, cur, sql, *rest: statements.append(sql.split()[0]),
        )
        read_counts = {}
        for limit in (1, 4):
            statements.clear()
            page = MessageReader(SimpleNamespace(engine=engine)).sessions(context, limit=limit)
            assert len(page.items) == limit
            read_counts[str(limit)] = statements.count("SELECT")
        audit = [
            {"kind": x["kind"], "runId": x["runId"]}
            for x in map(json.loads, (directory / "execution.jsonl").read_text().splitlines())
            if x["runId"] == rid
        ]
        access = [
            line.split('"')[1:]
            for line in (directory / "agent.log").read_text().splitlines()
            if 'HTTP/1.1"' in line
            and (f"/{rid}/" in line or "POST /v1/analysis/sessions/submit " in line)
        ]
        log = [f"{parts[0]}{parts[1]}" for parts in access]
        return {
            "round": number,
            "cases": dict(sorted(cases.items())),
            "timeline": timeline,
            "runTimeline": run_timeline,
            "executorAudit": audit,
            "accessLog": log,
            "otherOwnerHttp": other.status_code,
            "sessionListSelects": read_counts,
            "diagnostics": {
                "pauseResume": pause_resume,
                "redisFull": redis_full,
                "redisHighWater": high_water,
            },
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--rounds", default=3, type=int, choices=range(1, 11))
    args = parser.parse_args()
    files = [HERE / "evaluate.py", HERE / "homework_auth.py"]
    digest = hashlib.sha256(b"".join(p.read_bytes() for p in files)).hexdigest()
    result = {
        "revision": git("rev-parse", "HEAD"),
        "driverSha256": digest,
        "recordedUtc": datetime.now(UTC).isoformat(),
        "rounds": [],
    }
    for n in range(1, args.rounds + 1):
        with tempfile.TemporaryDirectory(prefix="compass-ch05-eval-") as d:
            trial = run_round(Path(d), n)
        result["rounds"].append(trial)
        print(f"round {n}:", {k: v["passed"] for k, v in trial["cases"].items()}, flush=True)
    rows = [r["cases"] for r in result["rounds"]]
    result["summary"] = {}
    for key in sorted(rows[0]):
        values = [r[key] for r in rows]
        requests = [v["requestMs"] for v in values if v["requestMs"] is not None]
        result["summary"][key] = {
            "passed": sum(v["passed"] for v in values),
            "total": len(values),
            "medianMs": statistics.median(v["ms"] for v in values),
            "medianRequestMs": statistics.median(requests) if requests else None,
        }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    return int(any(not v["passed"] for r in rows for v in r.values()))


if __name__ == "__main__":
    raise SystemExit(main())
