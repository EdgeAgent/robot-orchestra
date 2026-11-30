"""THE VOICE LOOP — wake word → listen → transcribe → think → speak.

A state machine with pluggable Ears and Mouth. States:

    idle → listening → transcribing → thinking → speaking → idle
                              ↓ (state-changing request)
                          confirming → (Kevin's yes) → thinking/speaking
    any state → error

**Barge-in:** while ``speaking``, if the input side hears Kevin (wake
word or a level spike via :meth:`VoiceLoop.barge_in`), playback stops
immediately and the loop drops back to ``listening``. The orb's
audio-reactive feed comes from the same levels: mic amplitude while
listening, the Mouth's ``output_level()`` while speaking
(see presence.py).
"""

from __future__ import annotations

from pathlib import Path

from .brain import Brain, BrainReply
from .config import JarvisConfig
from .ears import Ears
from .mouth import Mouth, SpeechHandle
from .presence import Presence

STATES = ("idle", "listening", "transcribing", "thinking", "speaking",
          "confirming", "working", "error")


class VoiceLoop:
    def __init__(self, ears: Ears, mouth: Mouth, brain: Brain,
                 config: JarvisConfig | None = None,
                 presence: Presence | None = None):
        self.ears = ears
        self.mouth = mouth
        self.brain = brain
        self.config = config or JarvisConfig()
        self.presence = presence or Presence()
        self.state = "idle"
        self.state_history: list[str] = ["idle"]
        self._speech: SpeechHandle | None = None
        self._mic_level = 0.0

    # ------------------------------------------------------------------
    def _set(self, state: str) -> None:
        assert state in STATES, f"unknown loop state {state}"
        self.state = state
        self.state_history.append(state)

    def heard_wake_word(self, text: str) -> bool:
        return self.config.wake_word.lower() in text.lower()

    # ------------------------------------------------------------------
    def run_once(self, audio_path: str | Path,
                 require_wake_word: bool = True) -> BrainReply | None:
        """One full turn from a recorded utterance file.

        Returns None (and falls back to idle) when the wake word is
        required and absent — Jarvis doesn't answer rooms, only Kevin.
        """
        try:
            self._set("listening")
            self._mic_level = self.ears.input_level(audio_path)
            self._set("transcribing")
            transcript = self.ears.transcribe(audio_path)
            text = transcript.text.strip()
            if require_wake_word and not self.heard_wake_word(text):
                self._set("idle")
                return None
            return self.handle_text(text)
        except Exception:
            self._set("error")
            raise

    def handle_text(self, text: str) -> BrainReply:
        """The thinking → speaking half of a turn (phone clients and
        tests enter here; the brain is identical either way)."""
        self._set("thinking")
        reply = self.brain.handle(text)
        self.speak(reply.speech)
        if reply.awaiting_confirmation:
            # The repeat-back is spoken; now Jarvis waits on Kevin's word.
            self._set("confirming")
        return reply

    # ------------------------------------------------------------------
    def speak(self, text: str) -> SpeechHandle:
        self._set("speaking")
        self._speech = self.mouth.speak_async(text)
        return self._speech

    def barge_in(self) -> bool:
        """Kevin started talking over Jarvis: stop playback, listen."""
        if self.state == "speaking" and self._speech is not None:
            self._speech.stop()
            self._speech = None
            self._set("listening")
            return True
        return False

    # ------------------------------------------------------------------
    def orb_frame(self):
        """Current reactor-orb animation parameters (presence.py)."""
        tts_level = self.mouth.output_level() if self.state == "speaking" else 0.0
        mic_level = self._mic_level if self.state == "listening" else 0.0
        return self.presence.frame(self.state, mic_level=mic_level,
                                   tts_level=tts_level)
