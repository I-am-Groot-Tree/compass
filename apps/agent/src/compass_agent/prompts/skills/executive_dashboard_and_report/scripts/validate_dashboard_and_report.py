"""Apply the shared validator to the dashboard and its companion report."""

from dashboard_validator_core import validate  # pyright: ignore[reportMissingImports]

INVERSE_METRICS = {
    "return_rate",
    "refund_rate",
    "stockout_rate",
    "complaint_rate",
    "退货率",
    "退款率",
    "缺货率",
    "客诉率",
}


def validate_bundle(data):
    bundle = data["bundle"]
    bundle["report_markdown"] = data["params"].get(
        "report_markdown", bundle.get("report_markdown", "")
    )
    if not isinstance(bundle["report_markdown"], str):
        return {
            "violations": [
                {
                    "severity": "blocking",
                    "rule_code": "invalid_report",
                    "target_id": "report_markdown",
                    "fix": "请将报告正文作为 Markdown 文本传入。",
                }
            ]
        }
    return {
        "violations": validate(bundle, data["learned"], INVERSE_METRICS),
        "patch": {"report_markdown": bundle["report_markdown"]},
        "preview": {"summary": bundle["summary_json"]},
    }


if __name__ == "__main__":
    result = validate_bundle(globals()["data"])
