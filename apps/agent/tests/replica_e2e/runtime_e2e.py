"""Exercise real Agent replicas, Scheduler delivery, SSE reconnection and resume retries."""

import base64
import json
import os
import signal
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from threading import Barrier
from typing import Any
from uuid import uuid4

import httpx
import psycopg
from compass_agent.promptops.service import bootstrap
from compass_agent.runtime.redis_stream import RedisStream
from compass_agent.runtime.stream_publication import publication_keys
from psycopg.rows import dict_row
from redis import Redis
from runtime_e2e_env import ROOT, IsolatedRuntime, wait_until
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

SUBMIT = "/v1/analysis/sessions/submit"
RUNS = "/v1/analysis/runs"


def body(response: httpx.Response, status: int) -> Any:
    assert response.status_code == status, (response.status_code, response.text)
    return response.json()


class BusinessAPI:
    def __init__(self, runtime, client):
        self.runtime, self.client = runtime, client
        self.actor_a, self.actor_b = str(uuid4()), str(uuid4())
        self.tenants = {
            actor: (str(uuid4()), str(uuid4())) for actor in (self.actor_a, self.actor_b)
        }

    def headers(self, actor, purpose="chat"):
        if purpose == "manage":
            scope = {"kind": "platform"}
        else:
            tenant, workspace = self.tenants[actor]
            scope = {"kind": "tenant", "tenant_id": tenant, "workspace_id": workspace}
        context = json.dumps({"actor_user_id": actor, "scope": scope, "purpose": purpose})
        encoded = base64.urlsafe_b64encode(context.encode()).decode().rstrip("=")
        return {"Authorization": "Bearer " + self.runtime.token, "X-Compass-Context": encoded}

    def provider(self, url):
        result = self.client.post(
            url + "/v1/models/providers",
            headers=self.headers(self.actor_a, "manage"),
            json={
                "operation_id": str(uuid4()),
                "catalog_id": "deepseek/deepseek-v4-pro",
                "api_model": "deepseek-v4-pro",
                "alias": "Lesson 20 CI",
                "base_url": "https://api.deepseek.com",
                "api_key": "local-fixture-only",
                "enabled": True,
                "chat_visible": True,
            },
        )
        return {"mode": "fixed", "provider_id": body(result, 201)["provider_id"]}

    def submit(self, url, actor, selection):
        return body(
            self.client.post(
                url + SUBMIT,
                headers=self.headers(actor),
                json={
                    "requestId": str(uuid4()),
                    "question": "lesson20-ci:hold",
                    "selection": selection,
                },
            ),
            202,
        )

    def query(self, statement, *parameters) -> Any:
        with (
            psycopg.connect(self.runtime.owner) as connection,
            connection.cursor(row_factory=dict_row) as cursor,
        ):
            cursor.execute(statement, parameters)
            return cursor.fetchone() if cursor.description else None

    def run(self, identifier):
        return self.query(
            """
            SELECT r.id, r.session_id, r.status, r.version, r.execution_epoch, r.checkpoint_no,
                   r.request_id, j.claim_count, j.worker_boot_id, j.status AS job_status
            FROM agent_run r JOIN agent_run_job j ON j.run_id=r.id WHERE r.id=%s
        """,
            identifier,
        )

    def status(self, identifier, status, job, *, timeout=20):
        def reached():
            row = self.run(identifier)
            return row if (row["status"], row["job_status"]) == (status, job) else None

        return wait_until(reached, f"{identifier} did not reach {status}/{job}", timeout=timeout)

    def audit(self, identifier, kind):
        ledger = self.runtime.directory / "execution.jsonl"
        if not ledger.exists():
            return []
        values = [json.loads(line) for line in ledger.read_text().splitlines()]
        return [row for row in values if row["runId"] == identifier and row["kind"] == kind]

    def held(self, identifier, process):
        wait_until(
            lambda: any(row["pid"] == process.pid for row in self.audit(identifier, "held")),
            f"Run {identifier} did not reach the controlled boundary on PID {process.pid}",
            timeout=32,
        )

    def events(self, url, identifier, *, after="0-0", first=False):
        output = []
        with self.client.stream(
            "GET",
            url + f"{RUNS}/{identifier}/events",
            params={"after": after},
            headers=self.headers(self.actor_a),
            timeout=22,
        ) as response:
            assert response.status_code == 200
            for line in response.iter_lines():
                if line.startswith("data: "):
                    output.append(json.loads(line.removeprefix("data: ")))
                    if first:
                        break
        return output

    def result(self, url, session):
        def completed():
            document = body(
                self.client.get(
                    url + f"/v1/analysis/sessions/{session}/messages",
                    headers=self.headers(self.actor_a),
                ),
                200,
            )
            answers = [
                row["event"]["payload"]
                for row in document["packets"]
                if row["event"]["type"] == "message.upsert"
                and row["event"]["payload"]["role"] == "assistant"
            ]
            return answers if any(item["status"] == "completed" for item in answers) else None

        values = wait_until(completed, f"Run result absent for Session {session}")
        assert [item["content"]["text"] for item in values] == ["验收汇总金额 380 分。"]


def publish_prompts(runtime):
    """Publish the packaged prompt baseline that analysis admission requires."""
    engine = create_engine(runtime.environment["DATABASE_URL"])
    try:
        with Session(engine) as tx, tx.begin():
            bootstrap(tx)
    finally:
        engine.dispose()


def ready(client, url, path):
    wait_until(
        lambda: client.get(url + path).status_code == 200,
        f"{path} unavailable on {url}",
        timeout=45,
        transient=(httpx.HTTPError,),
    )


def test_runtime_replica_and_scheduler_delivery():
    output = Path(os.environ.get("COMPASS_ACCEPTANCE_RESULTS", ROOT / "work/ci/lesson20-runtime"))
    directory = output / uuid4().hex[:8]
    directory.mkdir(parents=True)
    with ExitStack() as stack, httpx.Client(timeout=7, trust_env=False) as client:
        runtime = IsolatedRuntime(stack, directory)
        publish_prompts(runtime)
        authz, _ = runtime.http("authz", "runtime_e2e_host:support")
        ready(client, authz, "/openapi.json")
        settings = {"COMPASS_WEB_AUTHZ_URL": f"{authz}/authorize"}
        a, agent_a = runtime.http(
            "agent-a", "runtime_e2e_host:create_agent", factory=True, **settings
        )
        ready(client, a, "/readyz")
        api = BusinessAPI(runtime, client)
        model = api.provider(a)
        preview = body(
            client.post(
                a + "/v1/analysis/schedules/preview",
                headers=api.headers(api.actor_a, "schedule_manage"),
                json={
                    "cron": "0 9 * * 1",
                    "timezone": "Asia/Shanghai",
                    "selection": {"mode": "auto"},
                },
            ),
            200,
        )
        assert preview["autoRouting"] == {"flash": False, "pro": True}
        assert len(preview["times"]) == 5
        mismatched, _ = runtime.http(
            "mismatched",
            "runtime_e2e_host:create_agent",
            factory=True,
            COMPASS_ROUTING_PRO_PROVIDER_ID=str(uuid4()),
            **settings,
        )
        ready(client, mismatched, "/healthz")
        assert client.get(mismatched + "/readyz").status_code == 503
        first = api.submit(a, api.actor_a, model)
        run_a = first["runId"]
        api.held(run_a, agent_a)
        before = api.status(run_a, "running", "leased")
        assert before["checkpoint_no"] == 1
        second = api.submit(a, api.actor_b, model)
        run_b = second["runId"]
        assert api.status(run_b, "created", "ready")["claim_count"] == 0

        b, agent_b = runtime.http(
            "agent-b", "runtime_e2e_host:create_agent", factory=True, **settings
        )
        ready(client, b, "/readyz")
        api.held(run_b, agent_b)
        other = api.status(run_b, "running", "leased")
        assert other["worker_boot_id"] != before["worker_boot_id"]
        assert api.run(run_a)["execution_epoch"] == before["execution_epoch"]
        cursor = api.events(a, run_a, first=True)[-1]["cursors"][0]["seq"]

        cancel = client.post(
            a + f"{RUNS}/{run_b}/cancel", headers=api.headers(api.actor_b), json={}
        )
        body(cancel, 202)
        api.status(run_b, "canceled", "done", timeout=8)
        assert not api.audit(run_b, "finished")
        agent_a.kill()
        assert agent_a.wait(5) == -signal.SIGKILL
        api.held(run_a, agent_b)
        resumed = api.status(run_a, "running", "leased")
        assert resumed["checkpoint_no"] == before["checkpoint_no"]
        assert resumed["execution_epoch"] != before["execution_epoch"]
        assert resumed["claim_count"] == 2
        (directory / f"release-{run_a}").touch()
        api.status(run_a, "completed", "done")
        assert len(api.audit(run_a, "calculated")) == 1
        api.result(b, first["sessionId"])
        assert api.events(b, run_a, after=cursor)

        plan = body(
            client.post(
                b + "/v1/analysis/schedules",
                headers=api.headers(api.actor_a, "schedule_manage"),
                json={
                    "requestId": str(uuid4()),
                    "name": "CI scheduled delivery",
                    "question": "lesson20-ci:timed",
                    "selection": model,
                    "cron": "0 0 1 1 *",
                    "timezone": "UTC",
                    "enabled": True,
                },
            ),
            201,
        )
        api.query(
            "UPDATE agent_schedule SET next_fire_at=date_trunc('year', clock_timestamp()) "
            "WHERE id=%s",
            plan["id"],
        )
        runtime.spawn("scheduler", "compass_agent.scheduler.main", COMPASS_SCHEDULER_AGENT_URL=b)
        wait_until(
            lambda: api.query(
                "SELECT holder_id FROM agent_runtime_control "
                "WHERE key='scheduler' AND expires_at > clock_timestamp()"
            ),
            "Scheduler could not acquire its lease",
            timeout=45,
        )
        trigger = wait_until(
            lambda: api.query(
                "SELECT id,run_id FROM agent_schedule_trigger "
                "WHERE schedule_id=%s AND delivery_status='submitted'",
                plan["id"],
            ),
            "Scheduler did not submit the due plan",
            timeout=45,
        )
        terminal = api.status(str(trigger["run_id"]), "completed", "done")
        assert terminal["request_id"] == trigger["id"]
        assert api.query(
            "SELECT count(*) AS total FROM agent_run WHERE request_id=%s", trigger["id"]
        ) == {"total": 1}
        api.result(b, terminal["session_id"])
        scheduler_log = directory / "scheduler.log"
        wait_until(
            lambda: all(
                field in scheduler_log.read_text()
                for field in ("discovery_ms=", "admission_ms=", "oldest_ms=", "sync_ms=")
            ),
            "Scheduler did not record detection, admission, backlog and synchronization metrics",
        )


def frames(api, url, identifier, *, after=None, event_id=None, first=False):
    """Return (status, error code, SSE frame IDs, packet IDs) for one events request."""
    headers = api.headers(api.actor_a)
    if event_id:
        headers["Last-Event-ID"] = event_id
    ids, packets = [], []
    with api.client.stream(
        "GET",
        url + f"{RUNS}/{identifier}/events",
        params={"after": after} if after else None,
        headers=headers,
        timeout=22,
    ) as response:
        if response.status_code != 200:
            return response.status_code, json.loads(response.read())["error"]["code"], [], []
        for line in response.iter_lines():
            if line.startswith("id: "):
                ids.append(line.removeprefix("id: "))
            elif line.startswith("data: "):
                document = json.loads(line.removeprefix("data: "))
                packets.extend(packet["packetId"] for packet in document["packets"])
                if first:
                    break
    return 200, None, ids, packets


def single_agent(stack, client, directory):
    """Start one real Agent with its own PostgreSQL, Redis and authorization stub."""
    runtime = IsolatedRuntime(stack, directory)
    publish_prompts(runtime)
    authz, _ = runtime.http("authz", "runtime_e2e_host:support")
    ready(client, authz, "/openapi.json")
    url, agent = runtime.http(
        "agent",
        "runtime_e2e_host:create_agent",
        factory=True,
        COMPASS_WEB_AUTHZ_URL=f"{authz}/authorize",
    )
    ready(client, url, "/readyz")
    api = BusinessAPI(runtime, client)
    return runtime, url, agent, api, api.provider(url)


def test_event_cursor_and_resume_receipt_replay():
    output = Path(os.environ.get("COMPASS_ACCEPTANCE_RESULTS", ROOT / "work/ci/lesson20-runtime"))
    directory = output / uuid4().hex[:8]
    directory.mkdir(parents=True)
    with ExitStack() as stack, httpx.Client(timeout=12, trust_env=False) as client:
        runtime, url, agent, api, model = single_agent(stack, client, directory)
        redis = stack.enter_context(
            Redis.from_url(
                runtime.environment["COMPASS_REDIS_URL"],
                password=runtime.environment["COMPASS_REDIS_PASSWORD"],
            )
        )

        def control(identifier, action, command, actor=None):
            return client.post(
                url + f"{RUNS}/{identifier}/{action}",
                headers=api.headers(actor or api.actor_a),
                json=command,
            )

        def new_command(identifier):
            return {"requestId": str(uuid4()), "expectedVersion": api.run(identifier)["version"]}

        def paused():
            identifier = api.submit(url, api.actor_a, model)["runId"]
            api.held(identifier, agent)
            _, _, ids, prefix = frames(api, url, identifier, first=True)
            assert ids and prefix
            body(control(identifier, "pause", new_command(identifier)), 200)
            (directory / f"release-{identifier}").touch()
            api.status(identifier, "paused", "parked")
            return identifier, ids[-1], prefix

        def expire(identifier, *, terminal):
            keys = publication_keys(RedisStream.key(identifier))
            if terminal:
                wait_until(lambda: redis.ttl(keys[0]) > 0, "terminal stream TTL not set")
            with redis.pipeline() as pipe:
                for key in keys:
                    pipe.pexpire(key, 1)
                pipe.execute()
            wait_until(lambda: redis.exists(*keys) == 0, "Run stream still present")

        def effects(identifier):
            return [len(api.audit(identifier, kind)) for kind in ("calculated", "finished")]

        run, event_id, prefix = paused()
        command = new_command(run)
        accepted = body(control(run, "resume", command), 200)
        done = api.status(run, "completed", "done")
        assert effects(run) == [1, 1]

        _, _, ids, packets = frames(api, url, run)
        assert packets[: len(prefix)] == prefix and len(prefix) < len(packets)
        suffix = packets[len(prefix) :]
        upper = str(run).upper() + event_id[len(str(run)) :]
        for header in (event_id, upper):
            assert frames(api, url, run, after="0-0", event_id=header)[3] == suffix
        assert frames(api, url, run, after="0-0", event_id=ids[-1]) == (200, None, [], [])
        stranger = f"{uuid4()}:{event_id.partition(':')[2]}"
        assert frames(api, url, run, event_id=stranger) == (422, "cursor_invalid", [], [])

        expire(run, terminal=True)
        assert body(control(run, "resume", command), 200) == accepted
        changed = {**command, "expectedVersion": command["expectedVersion"] + 1}
        conflict = body(control(run, "resume", changed), 409)
        assert conflict["error"]["code"] == "request_conflict"
        assert control(run, "resume", command, api.actor_b).status_code == 404
        assert api.run(run)["claim_count"] == done["claim_count"]
        assert effects(run) == [1, 1]

        run, _, _ = paused()
        shared = new_command(run)
        barrier = Barrier(2)

        def replay():
            barrier.wait(timeout=5)
            return control(run, "resume", shared)

        with ThreadPoolExecutor(2) as pool:
            replies = [future.result(15) for future in [pool.submit(replay) for _ in range(2)]]
        assert [reply.status_code for reply in replies] == [200, 200]
        assert replies[0].json() == replies[1].json()
        assert api.status(run, "completed", "done")["claim_count"] == 2
        assert effects(run) == [1, 1]

        run, _, _ = paused()
        expire(run, terminal=False)
        lost = body(control(run, "resume", new_command(run)), 410)
        assert lost["error"]["code"] == "stream_data_lost"
        row = api.run(run)
        assert (row["status"], row["job_status"], row["claim_count"]) == ("paused", "parked", 1)
        assert effects(run) == [1, 0]


def test_resume_while_pause_boundary_drains():
    """A resume sent on the first paused event is kept until the worker slot drains."""
    output = Path(os.environ.get("COMPASS_ACCEPTANCE_RESULTS", ROOT / "work/ci/lesson20-runtime"))
    directory = output / uuid4().hex[:8]
    directory.mkdir(parents=True)
    with ExitStack() as stack, httpx.Client(timeout=12, trust_env=False) as client:
        _, url, agent, api, model = single_agent(stack, client, directory)

        def control(identifier, action, version):
            return client.post(
                url + f"{RUNS}/{identifier}/{action}",
                headers=api.headers(api.actor_a),
                json={"requestId": str(uuid4()), "expectedVersion": version},
            )

        def intent(identifier):
            return api.query(
                "SELECT reason_code, control_intent FROM agent_run WHERE id=%s", identifier
            )

        run = api.submit(url, api.actor_a, model)["runId"]
        api.held(run, agent)
        # Hold the recovery claim, as a supervisor that is still draining the old task does.
        api.query(
            "UPDATE agent_run_job SET recovery_token=%s, "
            "recovery_expires_at=clock_timestamp() + interval '1 hour' WHERE run_id=%s",
            uuid4(),
            run,
        )
        body(control(run, "pause", api.run(run)["version"]), 200)
        (directory / f"release-{run}").touch()
        draining = api.status(run, "paused", "reclaiming")
        assert intent(run) == {"reason_code": "user_paused", "control_intent": "pause"}

        receipt = body(control(run, "resume", draining["version"]), 200)
        assert (receipt["status"], receipt["version"]) == ("paused", draining["version"] + 1)
        queued = api.run(run)
        assert (queued["job_status"], queued["claim_count"]) == ("reclaiming", 1)
        assert intent(run) == {"reason_code": "queued", "control_intent": None}
        repeated = body(control(run, "resume", queued["version"]), 409)
        assert repeated["error"]["code"] == "state_conflict"

        api.query(
            "UPDATE agent_run_job SET recovery_expires_at=clock_timestamp() WHERE run_id=%s", run
        )
        done = api.status(run, "completed", "done")
        assert done["claim_count"] == 2
        assert [len(api.audit(run, kind)) for kind in ("calculated", "finished")] == [1, 1]
        api.result(url, done["session_id"])


def test_redis_write_rejection_is_visible_and_stops_admission():
    """A full Redis makes the replica unready and refuses new work instead of stalling quietly."""
    output = Path(os.environ.get("COMPASS_ACCEPTANCE_RESULTS", ROOT / "work/ci/lesson20-runtime"))
    directory = output / uuid4().hex[:8]
    directory.mkdir(parents=True)
    with ExitStack() as stack, httpx.Client(timeout=12, trust_env=False) as client:
        runtime, url, _, api, model = single_agent(stack, client, directory)
        redis = stack.enter_context(
            Redis.from_url(
                runtime.environment["COMPASS_REDIS_URL"],
                password=runtime.environment["COMPASS_REDIS_PASSWORD"],
            )
        )
        log = directory / "agent.log"

        def submit():
            return client.post(
                url + SUBMIT,
                headers=api.headers(api.actor_a),
                json={
                    "requestId": str(uuid4()),
                    "question": "lesson20-ci:hold",
                    "selection": model,
                },
            )

        redis.config_set("maxmemory", redis.info("memory")["used_memory"] + 2048)
        try:
            stalled = body(submit(), 202)["runId"]
            (directory / f"release-{stalled}").touch()
            wait_until(
                lambda: client.get(url + "/readyz").status_code == 503,
                "Readiness stayed 200 while Redis rejected outbox delivery",
                timeout=10,
            )
            refused = body(submit(), 503)
            assert refused["error"]["code"] == "runtime_unavailable"
            assert "runtime.delivery_failed" in log.read_text()
            assert api.run(stalled)["claim_count"] == 0
        finally:
            redis.config_set("maxmemory", 0)
        wait_until(lambda: client.get(url + "/readyz").status_code == 200, "Readiness not restored")
        done = api.status(stalled, "completed", "done", timeout=40)
        assert done["claim_count"] == 1
        assert "runtime.delivery_recovered" in log.read_text()
        api.result(url, done["session_id"])


def test_redis_high_water_pauses_admission_before_writes_fail():
    """Near maxmemory new work is refused while accepted work still finishes."""
    output = Path(os.environ.get("COMPASS_ACCEPTANCE_RESULTS", ROOT / "work/ci/lesson20-runtime"))
    directory = output / uuid4().hex[:8]
    directory.mkdir(parents=True)
    with ExitStack() as stack, httpx.Client(timeout=12, trust_env=False) as client:
        runtime, url, agent, api, model = single_agent(stack, client, directory)
        redis = stack.enter_context(
            Redis.from_url(
                runtime.environment["COMPASS_REDIS_URL"],
                password=runtime.environment["COMPASS_REDIS_PASSWORD"],
            )
        )
        log = directory / "agent.log"

        def submit():
            return client.post(
                url + SUBMIT,
                headers=api.headers(api.actor_a),
                json={
                    "requestId": str(uuid4()),
                    "question": "lesson20-ci:hold",
                    "selection": model,
                },
            )

        accepted = body(submit(), 202)["runId"]
        api.held(accepted, agent)
        redis.config_set("maxmemory", int(redis.info("memory")["used_memory"] / 0.93))
        try:
            wait_until(
                lambda: "runtime.admission_paused" in log.read_text(),
                "Admission was not paused near the Redis memory limit",
                timeout=10,
            )
            assert "runtime.redis_memory_high" in log.read_text()
            refused = body(submit(), 429)
            assert refused["error"]["code"] == "runtime_backpressure"
            assert refused["error"]["reasonCode"] == "runtime_stream_backpressure"
            assert client.get(url + "/readyz").status_code == 200
            (directory / f"release-{accepted}").touch()
            assert api.status(accepted, "completed", "done")["claim_count"] == 1
        finally:
            redis.config_set("maxmemory", 0)
        wait_until(
            lambda: "runtime.admission_resumed" in log.read_text(), "Admission did not resume"
        )
        resumed = body(submit(), 202)["runId"]
        (directory / f"release-{resumed}").touch()
        api.status(resumed, "completed", "done")
