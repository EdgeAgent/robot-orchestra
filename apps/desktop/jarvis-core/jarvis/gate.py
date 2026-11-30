"""THE APPROVAL GATE — Jarvis's 2% lives here.

Mirrors the discipline of the Agent Company OS gate
(~/workspace/agent-company-os/company_os/gate.py):

- Jarvis may *propose* state-changing actions freely (that's the 98%).
- A proposal sits ``pending`` until Kevin approves or rejects it.
- :func:`execute` is the single choke point every real-world effect must
  pass through, and it refuses anything that is not ``approved``.
- Rejected actions can never execute. Approved actions execute exactly
  once — a second execute attempt raises.

Listening, speaking, recalling and drafting never touch this module.
Only actions that change state outside the conversation do: sending,
posting, buying, running commands, booking on Kevin's behalf, creating
recurring jobs.
"""

from __future__ import annotations

import time
import uuid


class GateError(RuntimeError):
    """Raised when something tries to bypass the approval gate."""


class Gate:
    """In-memory approval queue with an audit log.

    Persistence is the host's job (the Brain serialises ``snapshot()``
    if it wants a durable queue); the gate itself is pure discipline.
    """

    def __init__(self) -> None:
        self._actions: dict[str, dict] = {}
        self.executed_log: list[dict] = []

    # -- proposing (the 98% flows into here) ---------------------------
    def propose(self, *, kind: str, title: str, detail: str = "",
                effect=None) -> dict:
        """Queue a state-changing action for Kevin's approval.

        ``effect`` is an optional zero-arg callable that performs the
        real-world change. It is ONLY ever invoked by :meth:`execute`,
        after approval. Keeping the callable on the action is what makes
        "approved runs exactly once" enforceable in one place.
        """
        action = {
            "id": "j" + uuid.uuid4().hex[:10],
            "kind": kind,
            "title": title,
            "detail": detail,
            "status": "pending",  # pending -> approved | rejected -> executed
            "proposed_at": time.time(),
            "_effect": effect,
        }
        self._actions[action["id"]] = action
        return self._public(action)

    # -- Kevin's 2%: direct and approve --------------------------------
    def approve(self, action_id: str) -> dict:
        action = self._must_find(action_id)
        if action["status"] != "pending":
            raise GateError(
                f"{action_id} is '{action['status']}', not pending — cannot approve.")
        action["status"] = "approved"
        return self._public(action)

    def reject(self, action_id: str) -> dict:
        action = self._must_find(action_id)
        if action["status"] != "pending":
            raise GateError(
                f"{action_id} is '{action['status']}', not pending — cannot reject.")
        action["status"] = "rejected"
        return self._public(action)

    # -- the single choke point -----------------------------------------
    def execute(self, action_id: str) -> dict:
        """Run an action's real-world effect — ONLY if Kevin approved it."""
        action = self._must_find(action_id)
        if action["status"] != "approved":
            raise GateError(
                f"BLOCKED: {action_id} ('{action['title']}') has status "
                f"'{action['status']}'. Nothing state-changing happens "
                "without Kevin's approval.")
        # Mark executed BEFORE running the effect: even if the effect
        # raises, the action can never be run twice.
        action["status"] = "executed"
        effect = action.get("_effect")
        result = effect() if effect is not None else None
        entry = {"action_id": action_id, "title": action["title"],
                 "kind": action["kind"], "executed_at": time.time(),
                 "result": result}
        self.executed_log.append(entry)
        return entry

    # -- views ------------------------------------------------------------
    def pending(self) -> list[dict]:
        return [self._public(a) for a in self._actions.values()
                if a["status"] == "pending"]

    def get(self, action_id: str) -> dict | None:
        action = self._actions.get(action_id)
        return self._public(action) if action else None

    def snapshot(self) -> list[dict]:
        return [self._public(a) for a in self._actions.values()]

    # -- internals ---------------------------------------------------------
    def _must_find(self, action_id: str) -> dict:
        action = self._actions.get(action_id)
        if action is None:
            raise GateError(f"No action with id '{action_id}'.")
        return action

    @staticmethod
    def _public(action: dict) -> dict:
        return {k: v for k, v in action.items() if not k.startswith("_")}
