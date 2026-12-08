"""Check the recorded chapter 05 evaluation without a database or network."""

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = json.loads((HERE / "baseline.json").read_text())
FIX = json.loads((HERE / "improved.json").read_text())
ORDINARY = json.loads((HERE / "ordinary.json").read_text())

CASES = [f"C{number:02d}" for number in range(1, 11)]
NORMAL = {"C01", "C02", "C06"}
ABNORMAL = set(CASES) - NORMAL


def fail(message):
    raise SystemExit(f"verify_evidence: {message}")


def passed(document, key):
    return sum(1 for round_ in document["rounds"] if round_["cases"][key]["passed"])


def total(document, keys):
    return sum(passed(document, key) for key in keys)


def rounds(document, key):
    return [round_["cases"][key] for round_ in document["rounds"]]


def check(condition, message):
    if not condition:
        fail(message)


# Metadata and provenance.
check(BASE["revision"] == "98bda8b366dcb99a4c3b11445e6615674d2ded0d", "baseline revision")
check(FIX["revision"] == "587d617baf9ab1eb18ee1f384d3df81fdc8f5f1b", "fixed revision")
check(
    BASE["driverSha256"] == FIX["driverSha256"],
    "baseline and fixed runs used different drivers",
)
check(len(BASE["rounds"]) == len(FIX["rounds"]) == 3, "expected three rounds per version")

# Headline pass counts.
check(total(BASE, NORMAL) == 9, "baseline normal passes")
check(total(FIX, NORMAL) == 9, "fixed normal passes")
check(total(BASE, ABNORMAL) == 6, "baseline abnormal passes")
check(total(FIX, ABNORMAL) == 21, "fixed abnormal passes")
check(total(BASE, CASES) == 15, "baseline total")
check(total(FIX, CASES) == 30, "fixed total")
for key in CASES:
    check(passed(FIX, key) == 3, f"fixed {key} did not pass three rounds")

# Duplicate packets and cursor ownership.
duplicates = sum(
    round_["cases"]["C03"]["duplicatePackets"] + round_["cases"]["C04"]["duplicatePackets"]
    for round_ in BASE["rounds"]
)
check(duplicates == 78, f"baseline duplicate packet count is {duplicates}")
check(
    all(
        round_["cases"]["C03"]["duplicatePackets"] == 0
        and round_["cases"]["C04"]["duplicatePackets"] == 0
        for round_ in FIX["rounds"]
    ),
    "fixed run still received duplicate packets",
)
check(all(case["http"] == 200 for case in rounds(BASE, "C05")), "baseline C05")
check(
    all(case["http"] == 422 and case["error"] == "cursor_invalid" for case in rounds(FIX, "C05")),
    "fixed C05",
)

# Receipt replay and idempotency.
check(all(case["http"] == 409 for case in rounds(BASE, "C07")), "baseline C07")
for case in rounds(FIX, "C07"):
    check(case["http"] == 200 and case["sameReceipt"] is True, "fixed C07 receipt")
    check(case["claims"] == case["claimsBefore"] == 2, "fixed C07 claim count")
    check(case["runStatus"] == "completed", "fixed C07 run status")
check(all(case["error"] == "request_conflict" for case in rounds(FIX, "C08")), "fixed C08")
check(
    all(
        case["error"] == "stream_data_lost" and case["runStatus"] == "paused"
        for case in rounds(FIX, "C09")
    ),
    "fixed C09",
)
for case in rounds(FIX, "C10"):
    check(case["effects"] == {"calculated": 1, "finished": 1}, "fixed C10 effects")
    check(case["claims"] == 2, "fixed C10 claim count")
for case in rounds(FIX, "C06"):
    check(case["effects"] == {"calculated": 1, "finished": 1}, "fixed C06 effects")

# The C07 calculation count is kept in executorAudit, not in the case record.
for round_ in FIX["rounds"]:
    run_id = round_["cases"]["C07"]["runId"]
    calculated = [
        event
        for event in round_["executorAudit"]
        if event["kind"] == "calculated" and event["runId"] == run_id
    ]
    finished = [
        event
        for event in round_["executorAudit"]
        if event["kind"] == "finished" and event["runId"] == run_id
    ]
    check(len(calculated) == 1, "C07 calculated count")
    check(len(finished) == 1, "C07 finished count")

# Session list query count.
check(
    all(round_["sessionListSelects"] == {"1": 2, "4": 5} for round_ in BASE["rounds"]),
    "baseline session list SELECT count",
)
check(
    all(round_["sessionListSelects"] == {"1": 2, "4": 2} for round_ in FIX["rounds"]),
    "fixed session list SELECT count",
)

# Pause then resume.
base_pause = [trial for round_ in BASE["rounds"] for trial in round_["diagnostics"]["pauseResume"]]
fix_pause = [trial for round_ in FIX["rounds"] for trial in round_["diagnostics"]["pauseResume"]]
check(len(base_pause) == len(fix_pause) == 9, "pause trial count")
check(
    all(trial["http"] == 409 and trial["error"] == "state_conflict" for trial in base_pause),
    "baseline pause first request",
)
check(all(trial["http"] == 200 for trial in fix_pause), "fixed pause first request")
check(
    all(trial["effects"] == [1, 1] and trial["claims"] == 2 for trial in fix_pause),
    "fixed pause effects",
)
check(all(trial["streamTtl"] == -1 for trial in base_pause + fix_pause), "pause stream TTL")


# Redis full and admission watermarks.
def delivery_lines(redis_full):
    return [
        line
        for line in redis_full["agentNonAccessLogLines"]
        if line.startswith("runtime.delivery_failed")
    ]


for round_ in BASE["rounds"]:
    redis_full = round_["diagnostics"]["redisFull"]
    check(redis_full["readyzHttp"] == 200, "baseline readiness during Redis full")
    check(redis_full["secondSubmit"][0] == 202, "baseline second submit")
    check(
        not any(redis_full["runId"] in line for line in redis_full["agentNonAccessLogLines"]),
        "baseline logged the blocked run",
    )
    check(not delivery_lines(redis_full), "baseline delivery failure log")
for round_ in FIX["rounds"]:
    redis_full = round_["diagnostics"]["redisFull"]
    check(redis_full["readyzHttp"] == 503, "fixed readiness during Redis full")
    check(
        redis_full["secondSubmit"] == [503, "runtime_unavailable"],
        "fixed second submit",
    )
    check(len(delivery_lines(redis_full)) == 1, "fixed delivery failure log lines per round")
    water = round_["diagnostics"]["redisHighWater"]
    check(water["submit"] == [429, "runtime_stream_backpressure"], "fixed high water submit")
    check(water["readyzHttp"] == 200, "fixed high water readiness")

fixed_delivery = [
    line for round_ in FIX["rounds"] for line in delivery_lines(round_["diagnostics"]["redisFull"])
]
explicit = sum(
    1
    for round_ in FIX["rounds"]
    for line in delivery_lines(round_["diagnostics"]["redisFull"])
    if round_["diagnostics"]["redisFull"]["runId"] in line
)
merged = sum(1 for line in fixed_delivery if " runs=2 " in line)
check(len(fixed_delivery) == 3, f"fixed delivery failure lines are {len(fixed_delivery)}")
check(explicit == 2 and merged == 1, f"fixed delivery lines explicit={explicit} merged={merged}")

# Ordinary chat did not regress.
check(ORDINARY["status"] == "completed", "ordinary run status")
check(ORDINARY["assistantStatus"] == "completed", "ordinary assistant status")
check(ORDINARY["demo"]["orders"] == 397, "ordinary demo orders")
check(ORDINARY["demo"]["revenue_minor"] == 4000000, "ordinary demo revenue")
check("缺少可读取的区域销售数据" in ORDINARY["answer"], "ordinary answer")

print(
    "verify_evidence: OK "
    f"baseline={total(BASE, CASES)}/{len(CASES) * 3} "
    f"fixed={total(FIX, CASES)}/{len(CASES) * 3} "
    "C07 calculated=1 select=2/2 pause=0/9->9/9 delivery_failed=0->3"
)
sys.exit(0)
