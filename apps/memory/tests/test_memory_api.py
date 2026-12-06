from uuid import uuid4

import pytest
from compass_memory.main import INTERNAL, app
from fastapi.testclient import TestClient

client = TestClient(app)
headers = {
    "X-Compass-Internal-Token": "memory-test",
    "X-Compass-Tenant-Id": "tenant",
    "X-Compass-Workspace-Id": "workspace",
    "X-Compass-User-Id": "user",
}


def test_health_survives_absent_or_unreachable_memory_db(monkeypatch):
    monkeypatch.delenv("MEMORY_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "invalid://never-read")
    assert client.get("/healthz").json() == {
        "service": "compass-memory",
        "stage": "foundation",
        "status": "ok",
    }
    assert client.get("/readyz").status_code == 503
    monkeypatch.setenv(
        "MEMORY_DATABASE_URL",
        "postgresql://compass_memory_runtime@127.0.0.1:1/compass_memory",
    )
    assert client.get("/readyz").status_code == 503


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/preload"),
        ("POST", "/items"),
        ("POST", "/search"),
        ("DELETE", f"/items/{uuid4()}"),
    ],
)
def test_all_operations_check_the_token_and_full_scope_before_validation(monkeypatch, method, path):
    monkeypatch.setenv("COMPASS_MEMORY_INTERNAL_TOKEN", "memory-test")
    assert client.request(method, INTERNAL + path).status_code == 401
    wrong = headers | {"X-Compass-Internal-Token": "wrong"}
    assert client.request(method, INTERNAL + path, headers=wrong).status_code == 401
    for key in ("X-Compass-Tenant-Id", "X-Compass-Workspace-Id", "X-Compass-User-Id"):
        missing = {k: v for k, v in headers.items() if k != key}
        assert client.request(method, INTERNAL + path, headers=missing).status_code == 403


@pytest.mark.parametrize(
    "invalid",
    [
        {"memory_type": "recent_prompt"},
        {"content": "  "},
        {"content": "a" * 501},
        {"scope_level": "tenant"},
        {"valid_days": -1},
        {"entity_tags": [""]},
        {"tenant_id": "override"},
        {"valid_days": "3"},
    ],
)
def test_only_valid_memory_shapes_reach_storage(monkeypatch, invalid):
    monkeypatch.setenv("COMPASS_MEMORY_INTERNAL_TOKEN", "memory-test")
    body = {"content": "汇报先列行动", "memory_type": "user_preference", "scope_level": "user"}
    assert client.post(INTERNAL + "/items", headers=headers, json=body | invalid).status_code == 422
