"""Mirror host-dev Agent generations into the named volume exported by the local NAS."""

import logging
import os
import re
import subprocess
import time
from pathlib import Path
from uuid import uuid4

COMPOSE = [
    "docker",
    "compose",
    "--env-file",
    "work/sandbox/local.env",
    "-f",
    "deploy/compose/sandbox.yaml",
]
GENERATION = re.compile(r"g[0-9]+_[0-9a-f]{12}")


def sync(cache):
    published = set()
    while True:
        for marker in cache.glob("g*_*/.ready.json"):
            source = marker.parent
            name = source.name
            if name in published or not GENERATION.fullmatch(name):
                continue
            target = "/exports/skills/builtin/" + name
            remote = [*COMPOSE, "exec", "-T", "nas"]
            if subprocess.run([*remote, "test", "-f", target + "/.ready.json"]).returncode == 0:
                published.add(name)
                continue
            # A stage is private to this mirror. Consumers see a whole immutable directory.
            staging = "/exports/skills/builtin/.host-" + uuid4().hex
            try:
                subprocess.run([*COMPOSE, "cp", str(source), "nas:" + staging], check=True)
                subprocess.run([*remote, "mv", "-T", "--no-clobber", staging, target], check=True)
                published.add(name)
            except subprocess.CalledProcessError:
                logging.warning("NAS generation sync will retry %s", name)
            finally:
                subprocess.run([*remote, "rm", "-rf", staging], check=False)
        time.sleep(1)


if __name__ == "__main__":
    sync(
        Path(os.environ.get("COMPASS_SKILLS_BUNDLE_ROOT", "work/runtime/skills-bundles"))
        / "builtin"
    )
