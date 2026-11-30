"""MEMORY — Jarvis's brain sits on Memory in a Box.

Jarvis talks to memory through the :class:`MemoryAdapter` interface
only. Two implementations:

- :class:`MemoryBoxAdapter` — the real thing: wraps
  ``memorybox.MemoryBox`` from ~/workspace/memory-in-a-box (imported
  from that repo, not vendored). This is the production path.
- :class:`LocalFallbackMemory` — a small JSONL fact store with the
  same contract, used when the memorybox package can't be imported
  (e.g. a fresh machine before setup). It is a fallback, not a
  replacement: no packer, no forgetting engine, no supersede logic.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


class MemoryAdapter:
    """The contract the Brain uses. Implementations must never invent
    facts: ``recall`` returns only what was actually stored."""

    def remember(self, entity: str, claim: str, source: str) -> str:
        raise NotImplementedError

    def recall(self, task: str, budget: int = 800) -> str:
        """Prompt-ready context for `task`; "" when nothing is stored."""
        raise NotImplementedError

    def log(self, kind: str, text: str, source: str) -> None:
        raise NotImplementedError

    def facts(self) -> list[dict]:
        raise NotImplementedError


class MemoryBoxAdapter(MemoryAdapter):
    def __init__(self, path: str | Path, memorybox_root: str | Path | None = None):
        root = Path(memorybox_root) if memorybox_root else (
            Path(__file__).resolve().parents[2] / "memory-in-a-box")
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        from memorybox import MemoryBox  # imported from Kevin's repo
        self._mem = MemoryBox.open(str(path))

    def remember(self, entity, claim, source):
        return self._mem.remember(entity, claim, source=source)

    def recall(self, task, budget=800):
        pack = self._mem.pack(task, budget=budget)
        return pack.context or ""

    def log(self, kind, text, source):
        self._mem.log(kind, text, source=source)

    def facts(self):
        return [{"entity": f.get("entity"), "claim": f.get("claim"),
                 "source": f.get("source")} for f in self._mem.facts()]


class LocalFallbackMemory(MemoryAdapter):
    """JSONL-backed minimal memory. Honest limits: keyword-overlap
    recall, no token packer, no forgetting, corrections append."""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.touch(exist_ok=True)
        self._episodes: list[dict] = []

    def _facts(self) -> list[dict]:
        out = []
        for line in self.path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                out.append(json.loads(line))
        return out

    def remember(self, entity, claim, source):
        if not source:
            raise ValueError("Memory requires a source — no source, no fact.")
        record = {"entity": entity, "claim": claim, "source": source}
        with open(self.path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
        return f"local-{len(self._facts())}"

    def recall(self, task, budget=800):
        words = {w.strip(".,?!").lower() for w in task.split() if len(w) > 2}
        hits = []
        for fact in self._facts():
            hay = f"{fact['entity']} {fact['claim']}".lower()
            if words & {w.strip(".,?!") for w in hay.split()}:
                hits.append(f"- {fact['entity']}: {fact['claim']} "
                            f"(source: {fact['source']})")
        return "\n".join(hits)

    def log(self, kind, text, source):
        self._episodes.append({"kind": kind, "text": text, "source": source})

    def facts(self):
        return self._facts()


def open_memory(path: str | Path) -> MemoryAdapter:
    """Production memory if Memory in a Box imports, else the fallback."""
    try:
        return MemoryBoxAdapter(path)
    except Exception:
        fallback_path = Path(path) / "fallback-facts.jsonl"
        return LocalFallbackMemory(fallback_path)
