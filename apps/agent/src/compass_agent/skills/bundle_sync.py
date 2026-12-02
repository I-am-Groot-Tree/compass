"""Immutable PromptGeneration skill bundle materializer for local cache & Ganesha NAS."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import uuid
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from compass_agent.promptops.reader import PromptReader

SKILL_PREFIX = "skills/"
READY_MARKER = ".ready.json"
GEN_DIR_RE = re.compile(r"^g(\d+)_[0-9a-f]{12}$")


def generation_dir_name(generation: int, manifest_digest: str) -> str:
    return f"g{generation}_{manifest_digest[:12]}"


def bundle_digest(manifest_digest: str, items: tuple[tuple[str, str], ...]) -> str:
    # Version numbers are local to a database. Shared NAS may also host restored/test databases.
    if not any(path.endswith("/skill.yaml") for path, _ in items):
        return manifest_digest
    return hashlib.sha256(
        json.dumps([manifest_digest, items], ensure_ascii=False).encode()
    ).hexdigest()


def _force_writable_remove(func: Any, path: str, _exc: BaseException) -> None:
    try:
        os.chmod(path, stat.S_IRWXU)
    except OSError:
        pass
    func(path)


def _fsync_tree(directory: Path) -> None:
    for root, _dirs, filenames in os.walk(directory):
        root_path = Path(root)
        for filename in filenames:
            fd = os.open(root_path / filename, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        if hasattr(os, "O_DIRECTORY"):
            dir_fd = os.open(root_path, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)


def _fsync_dir(directory: Path) -> None:
    if hasattr(os, "O_DIRECTORY") and directory.is_dir():
        dir_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)


class SkillBundleSyncer:
    """Materialize immutable PromptGeneration skill trees onto namespace-partitioned storage."""

    def __init__(self, bundle_root: str | Path) -> None:
        self.bundle_root = Path(bundle_root)
        self.generations_root = self.bundle_root / "builtin"
        self._verified_dirs: set[str] = set()

    def generation_path(self, generation: int, manifest_digest: str) -> Path:
        return self.generations_root / generation_dir_name(generation, manifest_digest)

    def ensure_materialized(self, tx: Session, generation: int) -> tuple[Path, str]:
        """Ensure ``builtin/g{generation}_{digest12}`` is atomically materialized.

        Returns ``(generation_dir_path, sync_source)`` where ``sync_source`` is
        ``"nas_ro_mount"`` when backed by ``/var/lib/compass/skills`` or
        ``"local_gen_cache"`` otherwise.
        """
        info = PromptReader.describe(tx, generation)
        published = PromptReader.published_paths(tx, generation)
        skill_paths = tuple(sorted(p for p in published if p.startswith(SKILL_PREFIX)))
        loaded = PromptReader.load_exact(tx, generation, skill_paths) if skill_paths else ()
        directory_digest = bundle_digest(
            info.manifest_digest, tuple((item.path, item.body) for item in loaded)
        )
        dir_name = generation_dir_name(generation, directory_digest)
        target = self.generations_root / dir_name
        source_kind = (
            "nas_ro_mount"
            if str(self.bundle_root).startswith("/var/lib/compass/")
            else "local_gen_cache"
        )

        if dir_name in self._verified_dirs and (target / READY_MARKER).is_file():
            return target, source_kind
        if self._verify_ready_marker(target, generation, info.manifest_digest):
            self._verified_dirs.add(dir_name)
            return target, source_kind

        self.generations_root.mkdir(parents=True, exist_ok=True)

        staging = (
            self.generations_root / f".staging_{dir_name}_{os.getpid()}_{uuid.uuid4().hex[:8]}"
        )
        staging.mkdir(parents=True, exist_ok=False)
        try:
            checksums: dict[str, dict[str, object]] = {}
            staging_resolved = staging.resolve()
            for item in loaded:
                rel = item.path.removeprefix(SKILL_PREFIX)
                dest = (staging / rel).resolve()
                if staging_resolved not in dest.parents:
                    raise ValueError(f"Unsafe skill relative path: {item.path}")
                dest.parent.mkdir(parents=True, exist_ok=True)
                raw = item.body.encode("utf-8")
                dest.write_bytes(raw)
                os.chmod(dest, 0o444)
                checksums[rel] = {
                    "sha256": hashlib.sha256(raw).hexdigest(),
                    "bytes": len(raw),
                    "version": item.version,
                }
            marker = {
                "namespace": "builtin",
                "generation": generation,
                "manifestDigest": info.manifest_digest,
                "files": checksums,
            }
            marker_path = staging / READY_MARKER
            marker_path.write_text(
                json.dumps(marker, sort_keys=True, ensure_ascii=False), encoding="utf-8"
            )
            os.chmod(marker_path, 0o444)
            _fsync_tree(staging)
            try:
                os.replace(staging, target)
            except OSError:
                if not self._verify_ready_marker(target, generation, info.manifest_digest):
                    raise
        finally:
            if staging.exists():
                shutil.rmtree(staging, onexc=_force_writable_remove)

        _fsync_dir(self.generations_root)
        self._verified_dirs.add(dir_name)
        return target, source_kind

    def prune_stale_generations(
        self,
        *,
        keep_recent: int = 16,
        active_generations: set[int] | frozenset[int] = frozenset(),
    ) -> list[str]:
        """Remove obsolete generation directories under ``builtin/`` not pinned by active Runs."""
        if not self.generations_root.is_dir():
            return []
        discovered: list[tuple[int, Path]] = []
        for child in self.generations_root.iterdir():
            if not child.is_dir() or child.name.startswith("."):
                continue
            match = GEN_DIR_RE.fullmatch(child.name)
            if match:
                discovered.append((int(match.group(1)), child))
        discovered.sort(key=lambda item: item[0], reverse=True)
        keep_names = {path.name for _, path in discovered[: max(1, keep_recent)]}
        removed: list[str] = []
        for gen_no, path in discovered[max(1, keep_recent) :]:
            if gen_no in active_generations or path.name in keep_names:
                continue
            shutil.rmtree(path, onexc=_force_writable_remove)
            self._verified_dirs.discard(path.name)
            removed.append(path.name)
        return removed

    @staticmethod
    def _verify_ready_marker(target: Path, generation: int, manifest_digest: str) -> bool:
        marker_file = target / READY_MARKER
        if not marker_file.is_file():
            return False
        try:
            payload = json.loads(marker_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        if (
            payload.get("generation") != generation
            or payload.get("manifestDigest") != manifest_digest
            or not isinstance(payload.get("files"), dict)
        ):
            return False
        for rel, meta in payload["files"].items():
            file_path = target / rel
            if not file_path.is_file():
                return False
            if isinstance(meta, dict) and isinstance(meta.get("bytes"), int):
                if file_path.stat().st_size != meta["bytes"]:
                    return False
        return True
