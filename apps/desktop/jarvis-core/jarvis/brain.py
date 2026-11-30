"""THE BRAIN — Jarvis's conversation and task core.

Operating principles, in code:

1. **Full Pip parity.** Jarvis is a voice front-end to everything Pip
   does. An utterance is never "out of scope" — it becomes a work
   order routed to a named capability (see capabilities.py).

2. **The 98/2 job split.** Jarvis does ~98% of every task itself:
   recall, research planning, drafting, checking, carrying the work
   to the gate. Kevin's 2% is directing and approving. So the Brain
   doesn't just answer questions — it *plans tasks and carries them
   to the gate* (:class:`TaskPlan`), where Kevin's tap is the only
   remaining step.

3. **The Takeover Principle (design law).** Kevin is never handed
   homework the system can do itself. The only steps left to him are
   physically his (a card or password into a secure form, his tap at
   the gate). Any flow that ends "then Kevin does X manually" where X
   isn't hands-only is a spec violation.

4. **Grounded or silent.** Answers come from Memory in a Box or are
   admitted as unknown. The Brain never invents a fact.

5. **Repeat-back before consequences.** Anything state-changing is
   first repeated back ("I heard: … You want me to …?") and only
   proceeds on Kevin's spoken yes — then through the gate if the gate
   applies.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from .capabilities import route_capability
from .gate import Gate
from .memory_adapter import MemoryAdapter
from .presence import PanelIntent
from .scheduler import ScheduleBook, ScheduleIntent, parse_schedule_intent

_YES = {"yes", "yeah", "yep", "go ahead", "do it", "book it", "confirm", "ok", "okay"}
_NO = {"no", "cancel", "stop", "never mind", "nope", "don't", "dont"}


@dataclass
class TaskPlan:
    """A work order: Jarvis's 98%, itemised, heading for the gate."""
    title: str
    capability: str
    executor: str
    state_changing: bool
    steps: list[str] = field(default_factory=list)


@dataclass
class BrainReply:
    speech: str
    plan: TaskPlan | None = None
    panel: PanelIntent | None = None
    gate_action_id: str | None = None
    awaiting_confirmation: bool = False


class Brain:
    def __init__(self, memory: MemoryAdapter, gate: Gate,
                 schedule_book: ScheduleBook,
                 executor: Callable[[TaskPlan], str] | None = None):
        self.memory = memory
        self.gate = gate
        self.schedule_book = schedule_book
        # The executor is the host's Pip bridge. The default records the
        # dispatch honestly instead of pretending work happened.
        self.executor = executor or (
            lambda plan: "dispatched to the Pip bridge "
                         "(no host executor wired in this process)")
        self._pending: dict | None = None  # repeat-back awaiting yes/no

    # ------------------------------------------------------------------
    def handle(self, text: str) -> BrainReply:
        text = (text or "").strip()
        if not text:
            return BrainReply("I didn't catch that.")
        if self._pending is not None:
            verdict = self._verdict(text)
            if verdict is True:
                return self._confirm_pending()
            if verdict is False:
                self._pending = None
                return BrainReply("Cancelled. Nothing done.")
            # Not a verdict: Kevin changed the subject — the old
            # repeat-back is stale, drop it and route the new utterance.
            self._pending = None
        return self._route(text)

    # ------------------------------------------------------------------
    def _verdict(self, text: str) -> bool | None:
        low = text.lower().strip(" .!")
        if low in _YES:
            return True
        if low in _NO:
            return False
        return None  # not a verdict: treat as a new utterance

    def _route(self, text: str) -> BrainReply:
        # Scheduling first: it's first-class and time-shaped.
        intent = parse_schedule_intent(text)
        if intent is not None:
            self._pending = {"type": "schedule", "intent": intent, "heard": text}
            return BrainReply(
                speech=(f"I heard: {text}. Book this — {intent.describe()}? "
                        "Say yes to confirm."),
                awaiting_confirmation=True)

        low = text.lower()
        if low.startswith(("remember that", "note that", "don't forget")):
            claim = text.split(" ", 2)[-1] if " " in text else text
            self.memory.remember("Kevin", claim, source="Kevin, voice")
            self.memory.log("note", claim, source="Kevin, voice")
            return BrainReply(f"Remembered: {claim}")

        cap = route_capability(text)
        if cap is not None and cap.name == "schedule":
            # Routed as scheduling but unparseable: ask, never guess.
            return BrainReply(
                "I can schedule that, but I couldn't pin down the day or "
                "time. Say it like: 'remind me tomorrow at 9 to call Nolan'.")

        if cap is None or cap.name == "memory-recall" or _looks_like_question(text):
            return self._answer_from_memory(text)

        # Everything else is a task: plan it, carry it to the gate.
        plan = TaskPlan(
            title=text, capability=cap.name, executor=cap.executor,
            state_changing=cap.state_changing,
            steps=[f"Route to capability '{cap.name}' ({cap.executor})",
                   "Do the work: research / draft / build / check",
                   "Carry the result to the gate" if cap.state_changing
                   else "Report the result back to Kevin"])
        if cap.state_changing:
            self._pending = {"type": "task", "plan": plan, "heard": text}
            return BrainReply(
                speech=(f"I heard: {text}. That changes things outside this "
                        "conversation, so I'll do the work and queue it for "
                        "your approval — nothing goes out without your tap. "
                        "Say yes and I'll start."),
                plan=plan, awaiting_confirmation=True)
        return self._dispatch(plan)

    # ------------------------------------------------------------------
    def _answer_from_memory(self, text: str) -> BrainReply:
        context = self.memory.recall(text)
        if context:
            return BrainReply(f"From memory: {context}")
        return BrainReply(
            "I don't have that in memory, and I won't guess. I can search "
            "for it live if you say 'search for it'.")

    def _confirm_pending(self) -> BrainReply:
        pending, self._pending = self._pending, None
        if pending["type"] == "schedule":
            intent: ScheduleIntent = pending["intent"]
            if intent.needs_gate:
                action = self.gate.propose(
                    kind="schedule", title=f"Book {intent.kind}: {intent.title}",
                    detail=intent.describe(),
                    effect=lambda: self.schedule_book.book(intent))
                return BrainReply(
                    speech=(f"{intent.describe()} — that's "
                            + ("recurring" if intent.recurrence else "outward-facing")
                            + ", so it's queued for your approval at the gate. "
                              "Nothing is booked until you tap it."),
                    panel=PanelIntent("approval", "Scheduling awaiting approval",
                                      {"describe": intent.describe()}),
                    gate_action_id=action["id"])
            record = self.schedule_book.book(intent)
            return BrainReply(
                speech=f"Booked: {intent.describe()}.",
                panel=PanelIntent("schedule", "Booked",
                                  {"record": record}))
        return self._dispatch(pending["plan"], confirmed=True)

    def _dispatch(self, plan: TaskPlan, confirmed: bool = False) -> BrainReply:
        if plan.state_changing:
            action = self.gate.propose(
                kind=plan.capability, title=plan.title,
                detail="; ".join(plan.steps),
                effect=lambda: self.executor(plan))
            self.memory.log("decided", f"Task queued at gate: {plan.title}",
                            source="Jarvis brain")
            return BrainReply(
                speech=(f"Working on it. The result will sit at the gate as "
                        f"'{plan.title}' — your tap is the only step left."),
                plan=plan,
                panel=PanelIntent("approval", "Awaiting your approval",
                                  {"title": plan.title}),
                gate_action_id=action["id"])
        result = self.executor(plan)
        self.memory.log("note", f"Task dispatched: {plan.title} -> {result}",
                        source="Jarvis brain")
        return BrainReply(
            speech=f"On it: {plan.title}. {result}.",
            plan=plan,
            panel=PanelIntent("status", "Working", {"title": plan.title}))


def _looks_like_question(text: str) -> bool:
    low = text.lower().strip()
    return low.endswith("?") or low.startswith(
        ("what", "who", "when", "where", "why", "how", "do you", "did", "is "))
