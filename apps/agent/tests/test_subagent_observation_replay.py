import json

import pytest
from compass_agent.context_runtime.evidence import model_observation
from compass_agent.llm.continuation import canonical
from compass_agent.models.errors import ModelError
from compass_agent.runtime.journal import ExecutionJournal
from compass_agent.runtime.subagent import _tool_observation, _verified_observation
from compass_agent.tools.contracts import json_bytes


def test_evidence_observation_survives_sorted_storage_and_keeps_original_record_pointer():
    record = {"sku": "A", "stock": 35}
    receipt: dict = {"payload": {"second": record, "first": record}}
    receipt["observation_json"] = _tool_observation(receipt)
    observed = {
        "callId": "inventory",
        "status": "ok",
        "evidence": [{"evidenceId": "stock", "record": record}],
    }
    initial = _verified_observation(receipt, observed)
    replayed = _verified_observation(
        json.loads(canonical(receipt)), json.loads(canonical(observed))
    )
    assert replayed == initial
    assert json.loads(replayed)["verification"]["evidence"][0]["recordRef"] == "#/result/second"

    old = json_bytes(model_observation(receipt["payload"], observed)).decode()
    assert old != initial
    assert ExecutionJournal._same_child_observation(old, replayed)
    observed["status"] = "empty"
    assert not ExecutionJournal._same_child_observation(
        old, _verified_observation(receipt, observed)
    )

    receipt["payload"] = {"second": {"sku": "A", "stock": 34}, "first": record}
    with pytest.raises(ModelError, match="checkpoint_corrupt"):
        _verified_observation(receipt, observed)


@pytest.mark.parametrize(
    ("historical", "current"),
    [
        ('{"b":1,"a":true}', '{"a":1,"b":1}'),
        ('{"b":1,"a":1}', '{"a":1.0,"b":1}'),
        ('{"r":[1,2]}', '{"r":[2,1]}'),
        ('{"r":4,"r":5}', '{"r":5}'),
        ('{"r":1e1}', '{"r":10.0}'),
        ('{"r":NaN}', '{"r":NaN}'),
        ('{"r":1e900}', '{"r":Infinity}'),
        ('{"r": 1}', '{"r":1}'),
    ],
)
def test_old_wire_compatibility_accepts_only_key_order_changes(historical, current):
    assert not ExecutionJournal._same_child_observation(historical, current)
