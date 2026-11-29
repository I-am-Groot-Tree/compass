"""Explicitly seed Lesson 28 built-in Streamable HTTP MCP marketplace presets.

Never called implicitly on Agent API import, schema export, or process startup.
Run from Compass root:
  uv run --directory apps/agent python ../../examples/showcases/lesson-28-mcp-plugins/seed_presets.py
"""

from __future__ import annotations

import argparse
import json
from dataclasses import replace

from compass_agent.database import get_engine
from compass_agent.plugins.presets import DEFAULT_BUILTIN_PRESETS, sync_builtin_presets


def main() -> None:
    parser = argparse.ArgumentParser(description="Seed built-in plugin marketplace presets")
    parser.add_argument(
        "--internal-endpoint",
        default="http://127.0.0.1:8198/mcp",
        help="Endpoint override for the local demo retail MCP preset if desired",
    )
    args = parser.parse_args()
    engine = get_engine()
    presets = tuple(
        replace(p, endpoint=args.internal_endpoint) if p.slug == "retail_promo_mcp" else p
        for p in DEFAULT_BUILTIN_PRESETS
    )
    try:
        synced_ids = sync_builtin_presets(engine, presets=presets)
        print(
            json.dumps(
                {
                    "preset_count": len(presets),
                    "synced_count": len(synced_ids),
                    "slugs": [p.slug for p in presets],
                },
                ensure_ascii=False,
            )
        )
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
