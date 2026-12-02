"""Fixed entrypoint for untrusted Python; isolation is provided by the container runtime."""

import argparse
import json
import os
import re
import resource
import sys
from pathlib import Path

os.umask(0o077)
parser = argparse.ArgumentParser()
parser.add_argument("invocation", nargs="?")
parser.add_argument("--skill")
parser.add_argument("--generation")
parser.add_argument("--script")
args = parser.parse_args()
skill_mode = args.skill is not None
file_limit = 1024 * 1024 if skill_mode else 512 * 1024
resource.setrlimit(resource.RLIMIT_FSIZE, (file_limit, file_limit))
resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
resource.setrlimit(resource.RLIMIT_CPU, (20, 20))
root = Path("/workspace")
if args.invocation:
    if not re.fullmatch(r"[0-9a-f]{32}", args.invocation):
        raise ValueError("invalid invocation")
    root = root / "executions" / args.invocation
os.chdir(root)
source_path = root / "source.py"
if skill_mode:
    if not (
        re.fullmatch(r"[a-z][a-z0-9_]{2,39}", args.skill)
        and re.fullmatch(r"g[0-9]+_[0-9a-f]{12}", args.generation or "")
        and re.fullmatch(r"[a-z][a-z0-9_]{0,79}\.py", args.script or "")
    ):
        raise ValueError("invalid skill invocation")
    package = Path("/mnt/skills/builtin") / args.generation / args.skill
    source_path = package / "scripts" / args.script
    if source_path.resolve(strict=True) != source_path:
        raise ValueError("invalid skill path")
    # Only the package and platform library are trusted import roots.
    sys.path.insert(0, str(package / "scripts"))
    sys.path.insert(0, "/opt/compass/lib")
source = source_path.read_text()
if len(source.encode()) > (256 * 1024 if skill_mode else 16 * 1024):
    raise ValueError("source limit")
raw = (root / "input.json").read_bytes()
if len(raw) > (2 * 1024 * 1024 if skill_mode else 128 * 1024):
    raise ValueError("input limit")
artifacts_root = root / "artifacts"
artifacts_root.mkdir(parents=True, exist_ok=True)
skills_mount = "/mnt/skills/builtin" if Path("/mnt/skills/builtin").is_dir() else "/mnt/skills"
namespace = {
    "__name__": "__main__",
    "__file__": str(source_path),
    "data": json.loads(raw),
    "result": None,
    "output_dir": str(root),
    "artifacts_dir": str(artifacts_root),
    "skills_root": skills_mount,
    "shared_dir": "/workspace/shared",
    "chart_path": str(root / "chart.png"),
}
with open(root / "stdout.log", "w") as log:
    sys.stdout = sys.stderr = log
    exec(compile(source, str(source_path), "exec"), namespace)
    payload = json.dumps(namespace["result"], ensure_ascii=False, allow_nan=False).encode()
    if len(payload) > (1024 * 1024 if skill_mode else 64 * 1024):
        raise ValueError("result limit")
    (root / "result.json").write_bytes(payload)
