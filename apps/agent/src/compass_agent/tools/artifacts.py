"""Accepted PNG bytes are immutable and independent of sandbox workspaces."""

import hashlib
import json
import os
import re
import struct
import zlib
from dataclasses import dataclass, field
from time import monotonic
from uuid import UUID, uuid5

from compass_agent.execution_context import current_execution, execution_path
from compass_agent.tools.contracts import ArtifactRef, ToolExecutionContext, ToolRejected

ALLOWED_NAMED_MEDIA: dict[str, tuple[str, int]] = {
    ".png": ("image/png", 512 * 1024),
    ".csv": ("text/csv", 256 * 1024),
    ".md": ("text/markdown", 256 * 1024),
    ".json": ("application/json", 256 * 1024),
}
ROLE_BY_MEDIA: dict[str, str] = {
    "image/png": "diagnostic_chart",
    "text/csv": "contribution_matrix",
    "text/markdown": "attribution_report",
    "application/json": "attribution_view",
}
FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
MAX_RUN_ARTIFACTS = 8


@dataclass(frozen=True)
class StoredArtifact:
    ref: ArtifactRef
    owner: tuple[UUID, UUID, UUID]
    content: bytes = field(repr=False)


def validate_png(content: bytes) -> None:
    if not content or len(content) > 512 * 1024:
        raise ToolRejected("artifact_limit")
    if content[:8] != b"\x89PNG\r\n\x1a\n":
        raise ToolRejected("artifact_invalid")
    offset, chunks, image_data = 8, [], bytearray()
    width = height = color = 0
    while offset + 12 <= len(content):
        size = struct.unpack(">I", content[offset : offset + 4])[0]
        end = offset + size + 12
        if end > len(content) or len(chunks) >= 2048:
            raise ToolRejected("artifact_invalid")
        kind = content[offset + 4 : offset + 8]
        data = content[offset + 8 : end - 4]
        crc = struct.unpack(">I", content[end - 4 : end])[0]
        if zlib.crc32(kind + data) != crc or kind in {b"acTL", b"fcTL", b"fdAT"}:
            raise ToolRejected("artifact_invalid")
        chunks.append(kind)
        if kind == b"IHDR":
            if len(chunks) != 1 or len(data) != 13:
                raise ToolRejected("artifact_invalid")
            width, height, depth, color, compression, filtering, interlace = struct.unpack(
                ">IIBBBBB", data
            )
            if not (0 < width <= 2048 and 0 < height <= 2048 and width * height <= 1_048_576):
                raise ToolRejected("artifact_limit")
            if depth != 8 or color not in {2, 6} or compression or filtering or interlace:
                raise ToolRejected("artifact_invalid")
        if kind == b"IDAT":
            image_data.extend(data)
        if kind == b"IEND" and (size or end != len(content)):
            raise ToolRejected("artifact_invalid")
        offset = end
    if (
        offset != len(content)
        or not chunks
        or chunks[0] != b"IHDR"
        or chunks[-1] != b"IEND"
        or not image_data
    ):
        raise ToolRejected("artifact_invalid")
    try:
        decoder = zlib.decompressobj()
        decoded = decoder.decompress(image_data, 8 * 1024 * 1024 + 1)
        if len(decoded) > 8 * 1024 * 1024 or not decoder.eof or decoder.unused_data:
            raise ToolRejected("artifact_invalid")
        stride = 1 + width * (3 if color == 2 else 4)
        if len(decoded) != height * stride or any(
            decoded[row * stride] > 4 for row in range(height)
        ):
            raise ToolRejected("artifact_invalid")
    except zlib.error as error:
        raise ToolRejected("artifact_invalid") from error


class ArtifactStore:
    def __init__(self):
        self._files: dict[str, StoredArtifact] = {}
        self._bytes: dict[UUID, int] = {}
        self._counts: dict[UUID, int] = {}
        self._expires: dict[UUID, float] = {}

    @staticmethod
    def _active_skill_meta() -> dict[str, object]:
        journal = current_execution.get()
        if journal is None:
            return {}
        path = execution_path.get()
        if path.startswith("root/model:"):
            path = "root"
        return dict((getattr(journal, "active_skill_meta", None) or {}).get(path, {}))

    def register(self, content: bytes, context: ToolExecutionContext) -> ArtifactRef:
        return self.register_named("chart.png", "image/png", content, context)

    def register_named(
        self,
        name: str,
        media_type: str,
        content: bytes,
        context: ToolExecutionContext,
        *,
        title: str | None = None,
        artifact_role: str | None = None,
    ) -> ArtifactRef:
        context.require_running()
        self.expire()
        if context.run_id not in self._bytes and len(self._bytes) >= 64:
            raise ToolRejected("artifact_capacity")
        if not FILENAME_RE.fullmatch(name):
            raise ToolRejected("artifact_invalid")
        ext = os.path.splitext(name)[1].lower()
        expected = ALLOWED_NAMED_MEDIA.get(ext)
        if expected is None or expected[0] != media_type:
            raise ToolRejected("artifact_invalid")
        if not content or len(content) > expected[1]:
            raise ToolRejected("artifact_limit")
        if media_type == "image/png":
            validate_png(content)
        elif media_type in {"text/csv", "text/markdown"}:
            try:
                content.decode("utf-8")
            except UnicodeDecodeError as error:
                raise ToolRejected("artifact_invalid") from error
        elif media_type == "application/json":
            try:
                json.loads(content.decode("utf-8"))
            except (UnicodeDecodeError, ValueError) as error:
                raise ToolRejected("artifact_invalid") from error

        identifier = str(uuid5(context.run_id, f"{context.step_id}/{context.call_id}/{name}"))
        digest = hashlib.sha256(content).hexdigest()
        previous = self._files.get(identifier)
        if previous:
            if previous.owner != context.owner or previous.ref.sha256 != digest:
                raise ToolRejected("artifact_conflict")
            return previous.ref
        count_used = self._counts.get(context.run_id, 0)
        if count_used >= MAX_RUN_ARTIFACTS:
            raise ToolRejected("artifact_limit")
        used = self._bytes.get(context.run_id, 0)
        if used + len(content) > 2 * 1024 * 1024:
            raise ToolRejected("artifact_limit")

        skill_meta = self._active_skill_meta()
        skill_id = str(skill_meta["skill_id"]) if skill_meta.get("skill_id") else None
        skill_title = str(skill_meta["skill_title"]) if skill_meta.get("skill_title") else None
        gen_val = skill_meta.get("generation")
        skill_gen = gen_val if isinstance(gen_val, int) else None
        resolved_role = artifact_role or (ROLE_BY_MEDIA.get(media_type) if skill_id else None)
        resolved_title = title
        if resolved_title is None and media_type == "text/markdown":
            first_heading = re.search(
                r"^#\s+(.+)$", content.decode("utf-8", errors="ignore"), re.MULTILINE
            )
            if first_heading:
                resolved_title = first_heading.group(1).strip()[:160]

        ref = ArtifactRef(
            identifier,
            name,
            media_type,
            context.run_id,
            context.step_id,
            context.call_id,
            len(content),
            digest,
            title=resolved_title,
            artifact_role=resolved_role,
            skill_id=skill_id,
            skill_title=skill_title,
            skill_generation=skill_gen,
        )
        if journal := current_execution.get():
            journal.artifact(ref, content)
        self._files[identifier] = StoredArtifact(ref, context.owner, bytes(content))
        self._bytes[context.run_id] = used + len(content)
        self._counts[context.run_id] = count_used + 1
        self._expires[context.run_id] = monotonic() + 1800
        return ref

    def read(self, identifier: str, owner: tuple[UUID, UUID, UUID], run_id: UUID) -> StoredArtifact:
        self.expire()
        item = self._files.get(identifier)
        if item is None or item.owner != owner or item.ref.run_id != run_id:
            raise ToolRejected("artifact_not_found")
        return item

    def expire(self) -> None:
        for run_id, deadline in tuple(self._expires.items()):
            if deadline <= monotonic():
                self.close_run(run_id)

    def close_run(self, run_id: UUID) -> None:
        self._files = {
            key: value for key, value in self._files.items() if value.ref.run_id != run_id
        }
        self._bytes.pop(run_id, None)
        self._counts.pop(run_id, None)
        self._expires.pop(run_id, None)
