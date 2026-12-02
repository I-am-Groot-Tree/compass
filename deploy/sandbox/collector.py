"""Runs in a fresh trusted container after compute deletion; fixed paths and bounded reads."""

import base64
import json
import os
import re
import stat
import sys

root_fd = os.open("/workspace", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
if len(sys.argv) > 1 and sys.argv[1] != "clean":
    if not re.fullmatch(r"[0-9a-f]{32}", sys.argv[1]):
        raise ValueError("invalid invocation")
    for name in ("executions", sys.argv[1]):
        child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        os.close(root_fd)
        root_fd = child


def read(name, limit):
    descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root_fd)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
            raise ValueError("invalid file")
        chunks = bytearray()
        while True:
            block = os.read(descriptor, min(65536, limit + 1 - len(chunks)))
            if not block:
                return bytes(chunks)
            chunks.extend(block)
            if len(chunks) > limit:
                raise ValueError("file limit")
    finally:
        os.close(descriptor)


def clean(directory):
    # The volume is mounted alone and no compute resource remains. Never follow symlinks.
    os.chmod(directory, 0o700, follow_symlinks=False)
    with os.scandir(directory) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                clean(entry.path)
                os.rmdir(entry.path)
            else:
                os.unlink(entry.path)


ALLOWED_ARTIFACTS = {
    ".png": ("image/png", 512 * 1024),
    ".csv": ("text/csv", 256 * 1024),
    ".md": ("text/markdown", 256 * 1024),
    ".json": ("application/json", 256 * 1024),
}
MAX_SANDBOX_ARTIFACTS = 4
MAX_STEP_RAW_BYTES = 1200 * 1024


def collect_named_artifacts(exec_dir_fd):
    try:
        art_fd = os.open(
            "artifacts", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=exec_dir_fd
        )
    except FileNotFoundError:
        return []
    collected = []
    total_raw = 0
    try:
        names = sorted(os.listdir(art_fd))
        if len(names) > MAX_SANDBOX_ARTIFACTS:
            raise ValueError("artifact count limit")
        for filename in names:
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", filename):
                raise ValueError("invalid artifact filename")
            ext = os.path.splitext(filename)[1].lower()
            if ext not in ALLOWED_ARTIFACTS:
                raise ValueError("unsupported artifact media type")
            media_type, byte_limit = ALLOWED_ARTIFACTS[ext]
            fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=art_fd)
            try:
                st = os.fstat(fd)
                if (
                    not stat.S_ISREG(st.st_mode)
                    or st.st_nlink != 1
                    or st.st_size == 0
                    or st.st_size > byte_limit
                ):
                    raise ValueError("invalid artifact stat")
                chunks = bytearray()
                while True:
                    block = os.read(fd, min(65536, byte_limit + 1 - len(chunks)))
                    if not block:
                        break
                    chunks.extend(block)
                    if len(chunks) > byte_limit:
                        raise ValueError("artifact size exceeded")
                raw = bytes(chunks)
                if total_raw + len(raw) > MAX_STEP_RAW_BYTES:
                    raise ValueError("step artifact total exceeded")
                total_raw += len(raw)
            finally:
                os.close(fd)
            if ext in {".csv", ".md"}:
                raw.decode("utf-8")
            elif ext == ".json":
                json.loads(raw.decode("utf-8"))
            collected.append(
                {
                    "name": filename,
                    "mediaType": media_type,
                    "dataBase64": base64.b64encode(raw).decode("ascii"),
                }
            )
        return collected
    finally:
        os.close(art_fd)


if len(sys.argv) > 1 and sys.argv[1] == "clean":
    clean("/workspace")
    print(json.dumps({"clean": not any(os.scandir("/workspace"))}))
else:
    result = {
        "result": json.loads(
            read("result.json", 1024 * 1024 if sys.argv[2:] == ["--skill"] else 64 * 1024)
        ),
        "chart": None,
        "artifacts": [],
    }
    try:
        result["chart"] = base64.b64encode(read("chart.png", 512 * 1024)).decode()
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        result["chartRejected"] = True
    try:
        result["artifacts"] = collect_named_artifacts(root_fd)
    except (OSError, ValueError):
        result["artifactsRejected"] = True
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
