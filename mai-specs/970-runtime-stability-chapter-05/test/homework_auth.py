"""Loopback-only authorization upstream for the homework's isolated Agent processes."""

import os

from fastapi import FastAPI, Request, Response

app = FastAPI()


@app.post("/authorize")
def authorize(request: Request):
    if (
        request.headers.get("authorization")
        != "Bearer " + os.environ["COMPASS_AGENT_SERVICE_TOKEN"]
    ):
        return Response(status_code=403)
    return {
        "allowed": True,
        "visibility": {"details": True, "revision": "chapter-05"},
        "runEnvironment": {
            "tenantName": "评测租户",
            "workspaceName": "分析工作区",
            "timezone": "Asia/Shanghai",
        },
        "capabilityGrants": {"analysis": True, "model": True, "plugins": True},
    }
