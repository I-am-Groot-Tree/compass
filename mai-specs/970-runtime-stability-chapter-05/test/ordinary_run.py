"""Smoke the normal managed Chat executor against the repository's loopback model host."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from evaluate import (
    HERE,
    BusinessAPI,
    IsolatedRuntime,
    body,
    git,
    install_prompts,
    ready,
    wait_until,
)
from sqlalchemy import create_engine


def run(directory):
    with ExitStack() as stack, httpx.Client(trust_env=False, timeout=15) as client:
        runtime = IsolatedRuntime(stack, directory)
        runtime.environment["PYTHONPATH"] += os.pathsep + str(HERE)
        engine = create_engine(runtime.environment["DATABASE_URL"])
        stack.callback(engine.dispose)
        install_prompts(engine)
        subprocess.run(
            [sys.executable, "-m", "compass_agent.seed"], env=runtime.environment, check=True
        )
        auth, _ = runtime.http("auth", "homework_auth:app")
        provider, _ = runtime.http("model", "apps.agent.tests.context_runtime_provider:app")
        ready(client, auth, "/openapi.json")
        ready(client, provider, "/openapi.json")
        url, _ = runtime.http(
            "agent",
            "apps.agent.tests.context_e2e_app:app",
            COMPASS_WEB_AUTHZ_URL=auth + "/authorize",
            COMPASS_DEMO_ENABLED="true",
            COMPASS_E2E_MODEL_PORT=str(urlsplit(provider).port),
        )
        ready(client, url, "/readyz")
        demo = body(client.get(url + "/v1/demo/overview"), 200)
        api = BusinessAPI(runtime, client)
        body(
            client.post(
                url + "/v1/models/providers",
                headers=api.headers(api.actor_a, "manage"),
                json={
                    "operation_id": str(uuid4()),
                    "catalog_id": "deepseek/deepseek-flash",
                    "api_model": "deepseek-flash",
                    "alias": "评测意图分类",
                    "base_url": "https://api.deepseek.com",
                    "api_key": "local-fixture-only",
                    "enabled": True,
                    "chat_visible": True,
                },
            ),
            201,
        )
        model = api.provider(url)
        headers = api.headers(api.actor_a)
        question = "经营问答：当前工作区能核实各区域的销售额吗？"
        accepted = body(
            client.post(
                url + "/v1/analysis/sessions/submit",
                headers=headers,
                json={"requestId": str(uuid4()), "question": question, "selection": model},
            ),
            202,
        )
        rid = accepted["runId"]
        wait_until(
            lambda: api.run(rid)["status"] in ("completed", "failed", "paused", "canceled"),
            "Run did not settle",
            timeout=60,
        )
        events = api.events(url, rid)
        rows = [p for envelope in events for p in envelope["packets"]]
        states = [p["event"]["payload"] for p in rows if p["event"]["type"] == "run.upsert"]
        snapshot = body(
            client.get(
                url + f"/v1/analysis/sessions/{accepted['sessionId']}/messages", headers=headers
            ),
            200,
        )
        assistant = [
            p["event"]["payload"]
            for p in snapshot["packets"]
            if p["event"]["type"] == "message.upsert"
            and p["event"]["payload"]["role"] == "assistant"
        ]
        model_calls = [
            line
            for line in (directory / "model.log").read_text().splitlines()
            if line.startswith("fixture ")
        ]
        return {
            "revision": git("rev-parse", "HEAD"),
            "question": question,
            "runId": rid,
            "sessionId": accepted["sessionId"],
            "submitHttp": 202,
            "status": states[-1]["status"],
            "reason": states[-1].get("reasonCode"),
            "answer": assistant[-1]["content"].get("text"),
            "assistantStatus": assistant[-1]["status"],
            "demo": demo,
            "modelCalls": model_calls,
            "timeline": [
                {"at": p["occurredAt"], "seq": p["seq"], "status": p["event"]["payload"]["status"]}
                for p in rows
                if p["event"]["type"] == "run.upsert"
            ],
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="compass-ch05-chat-") as name:
        result = run(Path(name))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(result["status"], result["assistantStatus"], len(result["modelCalls"]), result["reason"])
    raise SystemExit(
        0
        if result["status"] == "completed"
        and result["assistantStatus"] == "completed"
        and result["answer"]
        and result["modelCalls"]
        else 1
    )
