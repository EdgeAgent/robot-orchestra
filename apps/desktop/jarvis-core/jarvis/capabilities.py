"""CAPABILITIES — the ability inventory Jarvis routes to.

DESIGN LAW — FULL PIP PARITY: Jarvis is a voice front-end to
EVERYTHING Pip does. If Pip can do it in chat, Jarvis's job is to do
it from speech. This registry is that inventory, named — not roadmap
vague. Each capability declares:

- ``executor``: ``local`` (implemented in this package), or
  ``pip-bridge`` (executed by Pip's own stack on the host — Jarvis
  plans the work order, Pip's tools run it; same tools, same data).
- ``state_changing``: True when the capability changes state outside
  the conversation. Those route through the approval gate, always.

Research reach is first-class here (Kevin, 2026-11-28): live web
search, news and world-politics search, public-records lookups, and
web scraping are named capabilities, not a generic "search" bullet.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Capability:
    name: str
    description: str
    executor: str                 # "local" | "pip-bridge"
    state_changing: bool = False
    triggers: tuple[str, ...] = field(default_factory=tuple)


CAPABILITIES: tuple[Capability, ...] = (
    # -- memory & conversation (local) ---------------------------------
    Capability("memory-recall",
               "Answer from Memory in a Box; admit when it doesn't know.",
               "local", False,
               ("remember", "what do you know", "recall")),
    Capability("memory-store",
               "Store a fact Kevin states, with its source, into memory.",
               "local", False,
               ("remember that", "note that", "don't forget")),
    # -- scheduling (local core, gate for recurring/outward) -----------
    Capability("schedule",
               "Book a calendar event, reminder, or recurring job "
               "straight from speech — parsed, confirmed back by voice, "
               "booked. No forms, no typing.",
               "local", True,
               ("schedule", "remind me", "book", "every day", "every week")),
    # -- research reach (Pip's full stack, voice-driven) ---------------
    Capability("web-search",
               "Live web search on anything.",
               "pip-bridge", False,
               ("search for", "look up", "google", "find out")),
    Capability("news-search",
               "Live news and world-politics search — what's happening, "
               "who said what, as of now.",
               "pip-bridge", False,
               ("news", "headline", "politics", "election", "war", "latest on")),
    Capability("public-records",
               "Public-records lookups — property/assessor records, "
               "corporate filings, court and registry records.",
               "pip-bridge", False,
               ("public record", "assessor", "who owns", "filing", "registry")),
    Capability("web-scrape",
               "Scrape pages/sites into structured data Kevin can use.",
               "pip-bridge", False,
               ("scrape", "pull from that site", "extract")),
    # -- doing the work (Pip's stack) ----------------------------------
    Capability("build",
               "Build software, documents, pages, media — the full "
               "build stack, carried to the gate.",
               "pip-bridge", True,
               ("build", "make me", "create", "write me")),
    Capability("run-systems",
               "Run Kevin's systems and standing programmes (channels, "
               "pipelines, dashboards) and report real status.",
               "pip-bridge", True,
               ("run", "check on", "status of", "post")),
    Capability("outreach",
               "Draft and — after the gate — send outreach: email, "
               "messages, posts. Drafting is free; sending is gated.",
               "pip-bridge", True,
               ("send", "email", "message", "pitch", "post")),
    Capability("commerce",
               "Buying, selling, payments. Always gated, always "
               "confirmed back first.",
               "pip-bridge", True,
               ("buy", "order", "pay", "sell")),
)


def route_capability(text: str) -> Capability | None:
    """Keyword routing: the first capability whose triggers appear in
    the utterance. Deterministic and inspectable — the LLM-grade router
    on the host can override, never silently."""
    low = f" {text.lower()} "
    best: Capability | None = None
    best_len = 0
    for cap in CAPABILITIES:
        for trig in cap.triggers:
            if trig in low and len(trig) > best_len:
                best, best_len = cap, len(trig)
    return best


def inventory() -> list[dict]:
    return [{"name": c.name, "description": c.description,
             "executor": c.executor, "state_changing": c.state_changing}
            for c in CAPABILITIES]
