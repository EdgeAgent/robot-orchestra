"""SCHEDULING FROM SPEECH — a first-class brain capability.

Kevin (2026-11-28): "Scheduling anything I say just like you."
Voice in → scheduled. No forms, no typing.

Flow: spoken intent → :func:`parse_schedule_intent` → the Brain
confirms it back by voice ("Tuesday at 2 PM, call with Nolan — book
it?") → booked into the :class:`ScheduleBook`.

Gate rules (unchanged by convenience):
- One-off personal events/reminders book locally after Kevin's spoken
  confirmation.
- **Recurring** items and anything **outward-facing** (inviting other
  people) are state-changing commitments: they go through the approval
  gate and are only booked when the approved action executes.

The parser is deterministic (regex + date arithmetic) so it can be
tested and can never hallucinate a date. Anything it can't parse
returns ``None`` and the Brain asks a clarifying question instead of
guessing.
"""

from __future__ import annotations

import json
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

WEEKDAYS = {"monday": 0, "tuesday": 1, "wednesday": 2, "thursday": 3,
            "friday": 4, "saturday": 5, "sunday": 6}

_TIME_RE = re.compile(
    r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(noon|midnight)\b|\b(\d{1,2}):(\d{2})\b",
    re.IGNORECASE)
_RECURRENCE = (
    (re.compile(r"\bevery day\b|\bdaily\b", re.I), "daily"),
    (re.compile(r"\bevery week\b|\bweekly\b", re.I), "weekly"),
    (re.compile(r"\bevery (monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b", re.I), "weekly"),
)


@dataclass
class ScheduleIntent:
    title: str
    when: datetime
    kind: str = "event"                    # event | reminder
    recurrence: str | None = None          # None | daily | weekly
    invitees: list[str] = field(default_factory=list)

    @property
    def outward_facing(self) -> bool:
        return bool(self.invitees)

    @property
    def needs_gate(self) -> bool:
        """Recurring or outward-facing scheduling respects the gate."""
        return self.recurrence is not None or self.outward_facing

    def describe(self) -> str:
        when = self.when.strftime("%A %B %d at %I:%M %p")
        bits = [f"{self.kind} '{self.title}' on {when}"]
        if self.recurrence:
            bits.append(f"repeating {self.recurrence}")
        if self.invitees:
            bits.append(f"with {', '.join(self.invitees)}")
        return ", ".join(bits)


def _parse_time(text: str, base: datetime) -> datetime | None:
    m = _TIME_RE.search(text)
    if not m:
        return None
    if m.group(4):  # noon / midnight
        hour = 12 if m.group(4).lower() == "noon" else 0
        minute = 0
    elif m.group(5):  # 24h HH:MM
        hour, minute = int(m.group(5)), int(m.group(6))
    else:
        hour = int(m.group(1))
        minute = int(m.group(2) or 0)
        ampm = m.group(3).lower()
        if ampm == "pm" and hour != 12:
            hour += 12
        if ampm == "am" and hour == 12:
            hour = 0
    return base.replace(hour=hour, minute=minute, second=0, microsecond=0)


def _parse_day(text: str, now: datetime) -> datetime | None:
    low = text.lower()
    day = now
    if "tomorrow" in low:
        day = now + timedelta(days=1)
    elif "today" in low or "tonight" in low:
        day = now
    else:
        for name, idx in WEEKDAYS.items():
            if re.search(rf"\b{name}\b", low):
                delta = (idx - now.weekday()) % 7
                if delta == 0:
                    delta = 7  # "on Tuesday" said on Tuesday = next week
                day = now + timedelta(days=delta)
                break
        else:
            # A bare time with no day: today if still ahead, else tomorrow.
            t = _parse_time(text, now)
            if t is not None:
                return t if t > now else t + timedelta(days=1)
            return None
    t = _parse_time(text, day)
    if t is None:
        # Default to 9 AM when a day is named but no time is.
        return day.replace(hour=9, minute=0, second=0, microsecond=0)
    return t


def _clean_title(text: str) -> str:
    t = text.strip(" .")
    t = re.sub(r"^(jarvis[,\s]+)?", "", t, flags=re.I)
    t = re.sub(r"\b(remind me to|remind me|schedule|book|add|set)\b", "", t, flags=re.I)
    t = re.sub(r"\b(at|on|for)\s+(\d{1,2}(:\d{2})?\s*(am|pm)|noon|midnight|\d{1,2}:\d{2})\b", "", t, flags=re.I)
    t = re.sub(r"\b(today|tonight|tomorrow|every day|every week|daily|weekly)\b", "", t, flags=re.I)
    t = re.sub(r"\bevery (monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b", "", t, flags=re.I)
    t = re.sub(r"\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b", "", t, flags=re.I)
    t = re.sub(r"\s+", " ", t).strip(" ,.")
    t = re.sub(r"^to\s+", "", t)  # "remind me tomorrow at 9 to call X" -> "call X"
    return t or "Untitled"


def parse_schedule_intent(text: str, now: datetime | None = None) -> ScheduleIntent | None:
    """Parse a spoken scheduling instruction. None = couldn't parse;
    the Brain must ask, never guess."""
    now = now or datetime.now()
    low = text.lower()
    if not any(k in low for k in ("remind", "schedule", "book", "every day",
                                  "every week")) and " at " not in low:
        return None
    when = _parse_day(text, now)
    if when is None:
        return None
    recurrence = None
    for pattern, name in _RECURRENCE:
        if pattern.search(text):
            recurrence = name
            break
    kind = "reminder" if "remind" in low else "event"
    invitees: list[str] = []
    m = re.search(r"\bwith ([A-Z][a-z]+(?: [A-Z][a-z]+)?)", text)
    if m:
        invitees = [m.group(1)]
    return ScheduleIntent(title=_clean_title(text), when=when, kind=kind,
                          recurrence=recurrence, invitees=invitees)


class ScheduleBook:
    """Local JSON store of booked items. The host syncs this to
    Kevin's real calendar; in v1 this book IS the record Jarvis reads
    back from, and it never claims a calendar sync it didn't do."""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            self.path.write_text("[]", encoding="utf-8")

    def _load(self) -> list[dict]:
        return json.loads(self.path.read_text(encoding="utf-8") or "[]")

    def _save(self, items: list[dict]) -> None:
        self.path.write_text(json.dumps(items, indent=2), encoding="utf-8")

    def book(self, intent: ScheduleIntent) -> dict:
        items = self._load()
        record = {"id": "s" + uuid.uuid4().hex[:10],
                  "title": intent.title,
                  "when": intent.when.isoformat(),
                  "kind": intent.kind,
                  "recurrence": intent.recurrence,
                  "invitees": intent.invitees}
        items.append(record)
        self._save(items)
        return record

    def upcoming(self, now: datetime | None = None) -> list[dict]:
        now = now or datetime.now()
        out = [i for i in self._load()
               if i["recurrence"] or datetime.fromisoformat(i["when"]) >= now]
        return sorted(out, key=lambda i: i["when"])
