"""MOUTH — text-to-speech backends behind one interface.

Kevin's established voice is Kokoro (voice ``am_michael``). Every
backend implements ``speak(text)`` (blocking) and ``speak_async(text)``
returning a handle the loop can ``stop()`` for barge-in, plus
``output_level()`` — the amplitude feed that drives the reactor orb
while Jarvis is speaking.

Backends:
- :class:`KokoroMouth` — Kokoro TTS. Needs the Kokoro runtime; if it
  isn't installed it reports unavailable honestly.
- :class:`SystemTTSMouth` — OS fallback (``say`` on macOS, ``espeak`` /
  ``espeak-ng`` / ``flite`` on Linux, SAPI via PowerShell on Windows).
  On this VM none of those exist, so it will report unavailable here —
  that's the truth, and the interface is what the Nitro will use.
- :class:`NullMouth` — text-only: records what would be spoken. This is
  how Jarvis runs headless (server mode, tests) without pretending to
  have a voice.
- :class:`FakeMouth` — test double with a controllable level feed.
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import threading


class BackendUnavailable(RuntimeError):
    """The backend's runtime is not present on this machine."""


class SpeechHandle:
    """A running utterance. ``stop()`` is the barge-in hook."""

    def __init__(self, stop_fn=None, done_fn=None):
        self._stop_fn = stop_fn
        self._done_fn = done_fn or (lambda: True)
        self.stopped = False

    def stop(self):
        self.stopped = True
        if self._stop_fn:
            self._stop_fn()

    def done(self) -> bool:
        return self.stopped or self._done_fn()


class Mouth:
    name = "base"
    voice = ""

    def available(self) -> tuple[bool, str]:
        raise NotImplementedError

    def speak(self, text: str) -> None:
        handle = self.speak_async(text)
        while not handle.done():
            threading.Event().wait(0.05)

    def speak_async(self, text: str) -> SpeechHandle:
        raise NotImplementedError

    def output_level(self) -> float:
        """Current TTS output amplitude (0..1) — drives the orb."""
        return 0.0


class KokoroMouth(Mouth):
    """Kokoro-82M — Kevin's pick and Roboto's voice (``am_michael``).

    Apache-2.0 code AND weights. **Supply-chain rule (research brief,
    2026-11-28): pin the exact weights revision and verify the SHA-256
    (v1.0 release prefix ``496dba11…``) — never pull "latest"; the HF
    account was briefly taken over in Nov 2026.**

    Two runtimes, one interface:
    - the ``kokoro`` pip package (Kevin's established chain), or
    - **sherpa-onnx** serving a Kokoro model directory — the same
      single dependency as the ears/VAD. The directory must ship
      lexicon files (the multi-lang v1_0/v1_1 archives do); the older
      kokoro-en-v0_19 archive relies on espeak-ng-data instead, and
      current sherpa-onnx builds reject it with "No lexicon
      available" (found by running it, 2026-11-28) — so v1_1 is the
      default directory and the first-run manifest's first URL.
      The v1.1 voice-id map differs from v1.0's: confirm the sid for
      ``am_michael`` by ear on the target machine (``sherpa_sid``).
      One sherpa-route caveat, found in the same run: the lexicon
      tokenizer *skips* out-of-vocabulary words (it dropped "Kevin"
      and "Jarvis" from a test sentence) where the pip route would
      phonemize them — a custom lexicon entry list is the fix, and
      it's a known gap until then.

    Synthesis is real on both routes; audio-device playback is host
    wiring (the Nitro's sound stack). While synthesising, the peak
    amplitude feeds ``output_level()`` for the orb.
    """

    name = "kokoro"
    PINNED_WEIGHTS_SHA256_PREFIX = "496dba11"

    def __init__(self, voice: str = "am_michael", lang: str = "a",
                 speed: float = 1.0, sherpa_model_dir=None, sherpa_sid: int = 0):
        self.voice = voice
        self.lang = lang
        self.speed = speed
        import os
        from pathlib import Path as _P
        from .app_paths import models_dir as _models_dir
        default_dir = _models_dir() / "sherpa-onnx-kokoro-multi-lang-v1_1"
        self.sherpa_model_dir = _P(sherpa_model_dir or os.environ.get(
            "JARVIS_KOKORO_DIR", default_dir))
        self.sherpa_sid = sherpa_sid
        self._pipeline = None
        self._tts = None
        self._level = 0.0
        self._stop = threading.Event()
        self.last_wav: str | None = None

    def _sherpa_files(self):
        d = self.sherpa_model_dir
        if not d.is_dir():
            return None
        model = next(iter(sorted(d.glob("*.onnx"))), None)
        voices, tokens = d / "voices.bin", d / "tokens.txt"
        if model and voices.exists() and tokens.exists():
            data_dir = d / "espeak-ng-data"
            lexicon = sorted(d.glob("lexicon-*.txt"))
            return {"model": model, "voices": voices, "tokens": tokens,
                    "data_dir": data_dir if data_dir.is_dir() else None,
                    "lexicon": lexicon}
        return None

    def available(self) -> tuple[bool, str]:
        try:
            import kokoro  # noqa: F401
            return True, ""
        except Exception:
            pass
        try:
            import sherpa_onnx  # noqa: F401
            if self._sherpa_files():
                return True, ""
            return False, (f"Kokoro model files not found in "
                           f"{self.sherpa_model_dir} and the kokoro pip "
                           "package is not installed.")
        except Exception as exc:
            return False, (f"Neither Kokoro runtime is available: {exc}. "
                           "Kevin's Kokoro chain runs on his own stack; "
                           "wire it on the target machine or use the "
                           "system fallback.")

    def _load_sherpa(self):
        if self._tts is None:
            import sherpa_onnx
            files = self._sherpa_files()
            kokoro_cfg = sherpa_onnx.OfflineTtsKokoroModelConfig(
                model=str(files["model"]), voices=str(files["voices"]),
                tokens=str(files["tokens"]),
                lexicon=",".join(str(p) for p in files["lexicon"]),
                data_dir=str(files["data_dir"] or ""))
            model_cfg = sherpa_onnx.OfflineTtsModelConfig(
                kokoro=kokoro_cfg, num_threads=4)
            self._tts = sherpa_onnx.OfflineTts(
                sherpa_onnx.OfflineTtsConfig(model=model_cfg))
        return self._tts

    def _speak_sherpa(self, text: str) -> None:
        import wave as _wave
        tts = self._load_sherpa()
        audio = tts.generate(text, sid=self.sherpa_sid, speed=self.speed)
        samples = list(audio.samples)
        if samples:
            self._level = min(1.0, max(abs(s) for s in samples))
        from pathlib import Path as _P
        from .app_paths import state_dir as _state_dir
        out = _state_dir() / "last-utterance.wav"
        out.parent.mkdir(parents=True, exist_ok=True)
        with _wave.open(str(out), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(audio.sample_rate)
            import struct as _struct
            w.writeframes(b"".join(
                _struct.pack("<h", int(max(-1.0, min(1.0, s)) * 32767))
                for s in samples))
        self.last_wav = str(out)
        self._level = 0.0

    def _load(self):
        if self._pipeline is None:
            from kokoro import KPipeline
            self._pipeline = KPipeline(lang_code=self.lang)
        return self._pipeline

    def speak_async(self, text: str) -> SpeechHandle:
        ok, why = self.available()
        if not ok:
            raise BackendUnavailable(why)
        self._stop.clear()
        try:
            import kokoro  # noqa: F401
            use_sherpa = False          # Kevin's established chain first
        except Exception:
            use_sherpa = True           # sherpa-onnx route (same runtime as ears)

        def _run():
            try:
                if use_sherpa:
                    self._speak_sherpa(text)
                    return
                pipeline = self._load()
                for _gs, _ps, audio in pipeline(text, voice=self.voice,
                                                speed=self.speed):
                    if self._stop.is_set():
                        break
                    try:
                        import numpy as _np
                        self._level = float(min(1.0, _np.abs(audio).max()))
                    except Exception:
                        self._level = 0.5
                self._level = 0.0
            except Exception:
                self._level = 0.0

        thread = threading.Thread(target=_run, daemon=True)
        thread.start()
        return SpeechHandle(stop_fn=self._stop.set,
                            done_fn=lambda: not thread.is_alive())

    def output_level(self) -> float:
        return self._level


class SystemTTSMouth(Mouth):
    name = "system"

    # Windows SAPI via PowerShell: the script reads the text from
    # stdin, so no quoting/escaping of Kevin's words is ever needed.
    SAPI_SCRIPT = ("Add-Type -AssemblyName System.Speech; "
                   "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                   "$s.Speak([Console]::In.ReadToEnd())")

    def __init__(self):
        self.voice = "system"
        self._proc: subprocess.Popen | None = None
        self._cmd = self._detect()

    @property
    def _via_stdin(self) -> bool:
        return bool(self._cmd) and self._cmd[0] == "powershell"

    @staticmethod
    def _detect() -> list[str] | None:
        if sys.platform == "win32" and shutil.which("powershell"):
            return ["powershell", "-NoProfile", "-Command",
                    SystemTTSMouth.SAPI_SCRIPT]
        if shutil.which("say"):
            return ["say"]
        for tool in ("espeak-ng", "espeak", "flite"):
            if shutil.which(tool):
                return [tool]
        return None

    def available(self) -> tuple[bool, str]:
        if self._cmd:
            return True, ""
        return False, ("No system TTS found (looked for Windows "
                       "PowerShell/SAPI, macOS `say`, espeak-ng, "
                       "espeak, flite). None exist on this VM.")

    def speak_async(self, text: str) -> SpeechHandle:
        ok, why = self.available()
        if not ok:
            raise BackendUnavailable(why)
        if self._via_stdin:
            self._proc = subprocess.Popen(
                self._cmd, stdin=subprocess.PIPE, text=True,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            # Short utterances fit the pipe buffer; write + close so
            # the SAPI script sees EOF and starts speaking.
            try:
                self._proc.stdin.write(text)
                self._proc.stdin.close()
            except (BrokenPipeError, OSError):
                pass
        else:
            self._proc = subprocess.Popen(
                self._cmd + [text],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        def _stop():
            if self._proc and self._proc.poll() is None:
                self._proc.terminate()

        return SpeechHandle(
            stop_fn=_stop,
            done_fn=lambda: self._proc is None or self._proc.poll() is not None)

    def output_level(self) -> float:
        # System TTS gives no amplitude tap; a steady mid level while the
        # process runs keeps the orb alive without inventing a waveform.
        if self._proc and self._proc.poll() is None:
            return 0.5
        return 0.0


class NullMouth(Mouth):
    """Text-only mouth: records utterances, produces no audio."""

    name = "null"

    def __init__(self):
        self.voice = "none"
        self.spoken: list[str] = []

    def available(self) -> tuple[bool, str]:
        return True, ""

    def speak_async(self, text: str) -> SpeechHandle:
        self.spoken.append(text)
        return SpeechHandle(done_fn=lambda: True)


class FakeMouth(Mouth):
    """Test double: instant speech, scriptable output level."""

    name = "fake"

    def __init__(self, level: float = 0.7):
        self.voice = "fake"
        self.spoken: list[str] = []
        self._level = level
        self._speaking = False
        self.last_handle: SpeechHandle | None = None

    def available(self) -> tuple[bool, str]:
        return True, ""

    def speak_async(self, text: str) -> SpeechHandle:
        self.spoken.append(text)
        self._speaking = True

        def _stop():
            self._speaking = False

        handle = SpeechHandle(stop_fn=_stop, done_fn=lambda: not self._speaking)
        self.last_handle = handle
        return handle

    def finish(self):
        self._speaking = False

    def output_level(self) -> float:
        return self._level if self._speaking else 0.0


def default_mouth(voice: str = "am_michael") -> Mouth:
    """Best available mouth on this machine, in Kevin's preference order."""
    for mouth in (KokoroMouth(voice=voice), SystemTTSMouth()):
        ok, _why = mouth.available()
        if ok:
            return mouth
    return NullMouth()
