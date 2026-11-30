"""PHONE-AS-CLIENT SERVER — Kevin's phone as a thin voice client.

Design: the brain lives in one place (this process, on Kevin's
machine); the phone is just ears + mouth + the orb. This module is the
v1 skeleton with a *working local text endpoint*:

    POST /say    {"text": "..."}     -> {"reply": "...", ...}
    GET  /health                     -> {"ok": true, ...}
    GET  /gate                       -> pending approval queue
    POST /gate/approve {"id": "..."} -> approve + execute (Kevin's tap)
    POST /gate/reject  {"id": "..."} -> reject

Voice streaming from the phone is roadmap (see README) — the endpoint
contract is the same brain either way, so a streaming client drops in
without a brain change. Stdlib only.
"""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .brain import Brain
from .gate import Gate, GateError


def make_handler(brain: Brain, gate: Gate):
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
                self._send(200, {"ok": True, "service": "jarvis",
                                 "pending_gate": len(gate.pending())})
            elif self.path == "/gate":
                self._send(200, {"pending": gate.pending()})
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self):
            try:
                data = self._body()
                if self.path == "/say":
                    reply = brain.handle(str(data.get("text", "")))
                    self._send(200, {
                        "reply": reply.speech,
                        "awaiting_confirmation": reply.awaiting_confirmation,
                        "gate_action_id": reply.gate_action_id,
                        "panel": ({"kind": reply.panel.kind,
                                   "title": reply.panel.title}
                                  if reply.panel else None),
                    })
                elif self.path in ("/gate/approve", "/gate/reject"):
                    action_id = str(data.get("id", ""))
                    if self.path == "/gate/approve":
                        gate.approve(action_id)
                        entry = gate.execute(action_id)
                        self._send(200, {"executed": entry["action_id"],
                                         "title": entry["title"]})
                    else:
                        action = gate.reject(action_id)
                        self._send(200, {"rejected": action["id"]})
                else:
                    self._send(404, {"error": "not found"})
            except GateError as exc:
                self._send(409, {"error": str(exc)})
            except Exception as exc:  # never hang a phone client
                self._send(500, {"error": str(exc)})

    return Handler


def serve(brain: Brain, gate: Gate, host: str, port: int) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((host, port), make_handler(brain, gate))
    return server
