#!/usr/bin/env python3
"""Robot Orchestra — the Jarvis core host.

This is the thin host adapter that runs the ACTUAL Jarvis build
(the vendored `jarvis` package next to this file — Brain, Gate,
Scheduler, Capabilities, Memory) inside Robot Orchestra. The app
(main.cjs, via jarvis-core.cjs) spawns and stops this process; it is
never started by hand in normal use, and it captures no microphone —
RO's voice server + renderer own ears and mouth. This process is the
brain only: text in, Brain reply out.

HTTP contract = jarvis/server.py's contract, same paths and fields:

    POST /say    {"text": "..."}     -> {"reply", "awaiting_confirmation",
                                         "gate_action_id", "panel", ...}
    GET  /health                     -> {"ok": true, ...}
    GET  /gate                       -> pending approval queue
    POST /gate/approve {"id": "..."} -> approve + execute (Kevin's tap)
    POST /gate/reject  {"id": "..."} -> reject

…plus the fields a host router legitimately needs and server.py's
single-client phone server does not:

    "ownedByJarvis" (on /say) — computed STRUCTURALLY, never by
        matching reply text: true when the Brain routed the utterance
        to a capability (a TaskPlan exists), a repeat-back confirmation
        is pending or was consumed by this turn, a gate action or panel
        intent was produced, the turn stored a memory, or memory recall
        actually hit stored facts during the turn. RO's conversation
        router uses this to decide whether the Jarvis Brain owns the
        turn or the orchestra's own turn should take it.
    GET  /capabilities           -> the capability inventory
    GET  /schedule               -> upcoming booked items

TaskPlans execute through the executor bridge: when RO_JARVIS_EXEC_URL
is set, the executor POSTs the plan to RO's local API (token in
RO_JARVIS_EXEC_TOKEN) and RO's real machinery runs it — that is the
"pip-bridge" executor, with RO as the host. With no bridge configured
the executor keeps the upstream Brain default's honesty: it reports
the dispatch instead of pretending work happened.

Configuration (environment):
  RO_JARVIS_HOST          bind host, loopback only (default 127.0.0.1)
  RO_JARVIS_PORT          port (default 8771; 8765 is the HF panel,
                          8766 is RO's voice server — never shared)
  RO_JARVIS_STATE         state dir (memory + schedule). Default
                          ~/.robot-orchestra/jarvis-state. main.cjs
                          passes the app's userData/jarvis-state.
  RO_JARVIS_WAKE_WORD     wake word string (default "hey robot")
  RO_JARVIS_EXEC_URL      RO executor bridge endpoint (optional)
  RO_JARVIS_EXEC_TOKEN    shared token for the bridge (optional)
  RO_JARVIS_MEMORYBOX_ROOT  path to a memory-in-a-box checkout
                          (default: ~/workspace/memory-in-a-box when
                          it exists; otherwise the Brain's memory
                          falls back to its upstream local store)

Stdlib only — the vendored Brain path needs nothing else.

Threading note: this server is deliberately SINGLE-threaded (plain
HTTPServer, handlers run on the main thread). Memory in a Box holds a
SQLite connection, and SQLite connections are thread-bound — under a
threading server every memory store/recall fails with "SQLite objects
created in a thread can only be used in that same thread" (verified
live 2026-11-30). The Brain is also a one-conversation-at-a-time core
(its repeat-back slot is single by design), so serial turns are the
correct semantics, not a limitation. Upstream server.py's threading
server has the same latent constraint with a real MemoryBox.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from jarvis.brain import Brain  # noqa: E402
from jarvis.capabilities import inventory  # noqa: E402
from jarvis.config import JarvisConfig  # noqa: E402
from jarvis.gate import Gate, GateError  # noqa: E402
from jarvis.memory_adapter import (  # noqa: E402
    LocalFallbackMemory,
    MemoryAdapter,
    MemoryBoxAdapter,
)
from jarvis.scheduler import ScheduleBook  # noqa: E402

HOST = os.environ.get("RO_JARVIS_HOST", "127.0.0.1")
PORT = int(os.environ.get("RO_JARVIS_PORT", "8771"))

if HOST not in ("127.0.0.1", "localhost", "::1"):
    print("jarvis-core: refusing to bind a non-loopback host", flush=True)
    sys.exit(2)


class RecordingMemory(MemoryAdapter):
    """Host-side probe around the real memory adapter.

    The Brain's contract doesn't say whether a turn *used* memory;
    RO's router needs to know (a grounded recall answer is a Jarvis
    turn; an empty recall is not). This wrapper only observes calls —
    storage and recall themselves are the wrapped adapter's, untouched.
    """

    def __init__(self, inner: MemoryAdapter):
        self.inner = inner
        self.stored = 0
        self.recall_hit = False

    def reset(self) -> None:
        self.stored = 0
        self.recall_hit = False

    def remember(self, entity, claim, source):
        self.stored += 1
        return self.inner.remember(entity, claim, source)

    def recall(self, task, budget=800):
        out = self.inner.recall(task, budget=budget)
        if out:
            self.recall_hit = True
        return out

    def log(self, kind, text, source):
        return self.inner.log(kind, text, source)

    def facts(self):
        return self.inner.facts()


def open_ro_memory(state: Path) -> tuple[MemoryAdapter, str]:
    """Memory in a Box when importable, else the upstream fallback —
    the same production/fallback split as jarvis.memory_adapter."""
    root = os.environ.get("RO_JARVIS_MEMORYBOX_ROOT", "").strip()
    candidate = Path(root) if root else Path.home() / "workspace" / "memory-in-a-box"
    if candidate.is_dir():
        try:
            return MemoryBoxAdapter(state / "memory", memorybox_root=candidate), "memorybox"
        except Exception:
            pass
    return LocalFallbackMemory(state / "memory" / "fallback-facts.jsonl"), "local-fallback"


def make_executor():
    url = os.environ.get("RO_JARVIS_EXEC_URL", "").strip()
    token = os.environ.get("RO_JARVIS_EXEC_TOKEN", "")

    def execute(plan) -> str:
        if not url:
            # The upstream Brain default's own words: a dispatch is
            # reported as a dispatch, never as completed work.
            return ("dispatched to the Pip bridge "
                    "(no host executor wired in this process)")
        payload = json.dumps({
            "title": plan.title,
            "capability": plan.capability,
            "executor": plan.executor,
            "stateChanging": plan.state_changing,
            "steps": plan.steps,
        }).encode("utf-8")
        req = urllib.request.Request(
            url, data=payload, method="POST",
            headers={"Content-Type": "application/json",
                     "x-ro-jarvis-token": token})
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # the bridge being down is a result, not a crash
            return f"the Orchestra side could not run that just now ({exc})"
        return str(data.get("result")
                   or "the Orchestra side ran it (no summary returned)")

    return execute


def build_brain(state: Path) -> tuple[Brain, Gate, RecordingMemory, str]:
    state.mkdir(parents=True, exist_ok=True)
    inner, memory_kind = open_ro_memory(state)
    memory = RecordingMemory(inner)
    gate = Gate()
    config = JarvisConfig(
        wake_word=os.environ.get("RO_JARVIS_WAKE_WORD", "").strip() or "hey robot")
    brain = Brain(memory=memory, gate=gate,
                  schedule_book=ScheduleBook(state / "schedule.json"),
                  executor=make_executor())
    brain.config = config  # host context (wake word); Brain itself is config-free
    return brain, gate, memory, memory_kind


def handle_turn(brain: Brain, memory: RecordingMemory, text: str):
    # _pending is the Brain's repeat-back slot: a turn that consumes a
    # pending repeat-back (a "yes"/"no" verdict) is a Jarvis turn even
    # when the reply carries no plan of its own.
    pending_before = brain._pending is not None
    memory.reset()
    reply = brain.handle(text)
    owned = bool(
        reply.plan is not None
        or reply.awaiting_confirmation
        or reply.gate_action_id
        or reply.panel is not None
        or pending_before
        or memory.stored > 0
        or memory.recall_hit
    )
    return reply, owned


def make_handler(brain: Brain, gate: Gate, memory: RecordingMemory,
                 memory_kind: str):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):  # keep the console clean
            pass

        def _send(self, code: int, obj: dict):
            body = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self) -> dict:
            length = int(self.headers.get("Content-Length") or 0)
            if not length:
                return {}
            return json.loads(self.rfile.read(length).decode("utf-8"))

        def do_GET(self):
            if self.path == "/health":
                self._send(200, {"ok": True, "service": "jarvis-core",
                                 "pending_gate": len(gate.pending()),
                                 "memory": memory_kind,
                                 "wake_word": brain.config.wake_word})
            elif self.path == "/gate":
                self._send(200, {"pending": gate.pending()})
            elif self.path == "/capabilities":
                self._send(200, {"capabilities": inventory()})
            elif self.path == "/schedule":
                self._send(200, {"upcoming": brain.schedule_book.upcoming()})
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self):
            try:
                data = self._body()
                if self.path == "/say":
                    reply, owned = handle_turn(
                        brain, memory, str(data.get("text", "")))
                    self._send(200, {
                        "reply": reply.speech,
                        "awaiting_confirmation": reply.awaiting_confirmation,
                        "gate_action_id": reply.gate_action_id,
                        "panel": ({"kind": reply.panel.kind,
                                   "title": reply.panel.title}
                                  if reply.panel else None),
                        "plan": ({"title": reply.plan.title,
                                  "capability": reply.plan.capability,
                                  "executor": reply.plan.executor,
                                  "state_changing": reply.plan.state_changing}
                                 if reply.plan else None),
                        "ownedByJarvis": owned,
                    })
                elif self.path in ("/gate/approve", "/gate/reject"):
                    action_id = str(data.get("id", ""))
                    if self.path == "/gate/approve":
                        gate.approve(action_id)
                        entry = gate.execute(action_id)
                        self._send(200, {"executed": entry["action_id"],
                                         "title": entry["title"],
                                         "result": entry.get("result")})
                    else:
                        action = gate.reject(action_id)
                        self._send(200, {"rejected": action["id"]})
                else:
                    self._send(404, {"error": "not found"})
            except GateError as exc:
                self._send(409, {"error": str(exc)})
            except Exception as exc:  # never hang a client
                self._send(500, {"error": str(exc)})

    return Handler


def main() -> int:
    state = Path(os.environ.get(
        "RO_JARVIS_STATE",
        str(Path.home() / ".robot-orchestra" / "jarvis-state")))
    brain, gate, memory, memory_kind = build_brain(state)
    info = {
        "service": "jarvis-core",
        "port": PORT,
        "wakeWord": brain.config.wake_word,
        "memory": memory_kind,
        "capabilities": [c["name"] for c in inventory()],
    }
    (state / "jarvis-core-info.json").write_text(
        json.dumps(info, indent=2), encoding="utf-8")
    server = HTTPServer((HOST, PORT), make_handler(
        brain, gate, memory, memory_kind))
    print(f"jarvis-core on http://{HOST}:{PORT} "
          f"(memory: {memory_kind})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
