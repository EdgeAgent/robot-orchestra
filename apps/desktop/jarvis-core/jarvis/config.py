"""Jarvis configuration. Plain dataclass, JSON-overridable.

Presence config lives here too: Roboto is Kevin's character asset
(bare floating head — never boxed, never framed); the reactor orb is
the minimised form of the same presence.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class PresenceConfig:
    form: str = "reactor-orb"          # resting/minimised form
    character: str = "roboto"          # Kevin's character asset
    character_note: str = ("Roboto: bare floating head, no box/frame ever. "
                           "The orb is the reactor-style minimised form of "
                           "the same presence, not a different character.")
    panels_enabled: bool = True        # pop-up panels + browser windows
    audio_reactive: bool = True        # orb driven by mic/TTS amplitude


@dataclass
class JarvisConfig:
    wake_word: str = "jarvis"
    memory_path: str = "state/memory"          # Memory in a Box directory
    schedule_path: str = "state/schedule.json"
    whisper_model: str = "tiny"                # ears bake-off default
    kokoro_voice: str = "am_michael"           # Kevin's established voice
    server_host: str = "127.0.0.1"
    server_port: int = 8765
    presence: PresenceConfig = field(default_factory=PresenceConfig)

    @classmethod
    def load(cls, path: str | Path | None) -> "JarvisConfig":
        if path is None:
            return cls()
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        presence = PresenceConfig(**data.pop("presence", {}))
        return cls(presence=presence, **data)
