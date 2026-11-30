"""EARS — speech-to-text backends behind one interface.

The bake-off is built in: every backend implements the same contract
(``transcribe(audio) -> Transcript`` plus ``input_level()`` for the
orb's audio-reactive feed), and ``jarvis ears-test <wav>`` runs a file
through every *available* backend and reports text + timing.

Backends:
- :class:`ParakeetEars` — NVIDIA Parakeet TDT 0.6B v3 via sherpa-onnx
  (the v1 default per the 2026-11-28 research brief: ~13x faster to
  final text than faster-whisper in independent tests, CPU int8).
- :class:`FasterWhisperEars` — local faster-whisper (the bake-off
  control; Kevin's previous ears). Needs the ``faster-whisper`` pip
  package in Jarvis's own venv.
- :class:`FakeEars` — deterministic test double.

A backend whose runtime or model files are absent raises
:class:`BackendUnavailable` with the reason — it NEVER fakes a
transcription.
"""

from __future__ import annotations

import time
import wave
from dataclasses import dataclass, field
from pathlib import Path


class BackendUnavailable(RuntimeError):
    """The backend's runtime/model is not present on this machine."""


@dataclass
class Transcript:
    text: str
    backend: str
    seconds: float = 0.0          # wall-clock transcription time
    audio_seconds: float = 0.0    # duration of the input audio
    language: str | None = None
    meta: dict = field(default_factory=dict)


def wav_duration_seconds(path: str | Path) -> float:
    with wave.open(str(path), "rb") as w:
        return w.getnframes() / float(w.getframerate())


def wav_peak_level(path: str | Path) -> float:
    """Peak amplitude (0..1) of a 16-bit PCM wav — the orb's level feed
    for recorded audio."""
    import struct
    with wave.open(str(path), "rb") as w:
        frames = w.readframes(w.getnframes())
        width = w.getsampwidth()
    if width != 2 or not frames:
        return 0.0
    samples = struct.unpack(f"<{len(frames) // 2}h", frames)
    return min(1.0, max(abs(s) for s in samples) / 32768.0)


class Ears:
    """Interface every STT backend implements."""

    name = "base"

    def available(self) -> tuple[bool, str]:
        """(True, "") if this backend can run here, else (False, why)."""
        raise NotImplementedError

    def transcribe(self, audio_path: str | Path) -> Transcript:
        raise NotImplementedError

    def input_level(self, audio_path: str | Path) -> float:
        """Audio-reactive level (0..1) for a chunk of input audio."""
        return wav_peak_level(audio_path)


class FasterWhisperEars(Ears):
    name = "faster-whisper"

    def __init__(self, model: str = "tiny", device: str = "cpu",
                 compute_type: str = "int8"):
        self.model_name = model
        self.device = device
        self.compute_type = compute_type
        self._model = None

    def available(self) -> tuple[bool, str]:
        try:
            import faster_whisper  # noqa: F401
            return True, ""
        except Exception as exc:  # ImportError or broken native deps
            return False, f"faster-whisper not importable: {exc}"

    def _load(self):
        if self._model is None:
            from faster_whisper import WhisperModel
            self._model = WhisperModel(self.model_name, device=self.device,
                                       compute_type=self.compute_type)
        return self._model

    def transcribe(self, audio_path):
        ok, why = self.available()
        if not ok:
            raise BackendUnavailable(why)
        model = self._load()
        # Decode the wav ourselves and hand faster-whisper a float
        # array: its PyAV decode path is version-fragile (the known
        # PyAV clash), and a wav file doesn't need it.
        samples, _rate = _read_wav_float(audio_path)
        import numpy as np
        audio = np.array(samples, dtype=np.float32)
        started = time.perf_counter()
        segments, info = model.transcribe(audio, beam_size=1)
        text = "".join(seg.text for seg in segments).strip()
        elapsed = time.perf_counter() - started
        return Transcript(text=text, backend=self.name, seconds=elapsed,
                          audio_seconds=wav_duration_seconds(audio_path),
                          language=getattr(info, "language", None))


class ParakeetEars(Ears):
    """Parakeet TDT 0.6B v3 via sherpa-onnx — the v1 default ears.

    Per the voice-modules research brief (2026-11-28): the model is
    NVIDIA's, but on Windows/CPU the sane runtime is ONNX through
    sherpa-onnx — NOT NeMo (Linux-first PyTorch, all pain no gain).
    int8, CPU, utterance mode: it finalises at the pause, ~0.10 s
    end-of-speech latency in independent tests vs ~1.37 s for
    faster-whisper. The bake-off on Kevin's mic still decides.

    Model files live in ``models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8``
    (override with $JARVIS_PARAKEET_DIR). Absent files or runtime ->
    :class:`BackendUnavailable` with the reason. Never a fake transcript.
    """

    name = "parakeet"

    def __init__(self, model_dir: str | Path | None = None, num_threads: int = 4):
        import os
        from .app_paths import models_dir
        default = models_dir() / "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
        self.model_dir = Path(model_dir or os.environ.get(
            "JARVIS_PARAKEET_DIR", default))
        self.num_threads = num_threads
        self._recognizer = None

    def _files(self) -> dict | None:
        if not self.model_dir.is_dir():
            return None
        onnx = {p.name: p for p in self.model_dir.glob("*.onnx")}
        pick = {}
        for part in ("encoder", "decoder", "joiner"):
            candidates = [p for n, p in onnx.items() if part in n]
            if not candidates:
                return None
            candidates.sort(key=lambda p: ("int8" not in p.name, p.name))
            pick[part] = candidates[0]
        tokens = self.model_dir / "tokens.txt"
        if not tokens.exists():
            return None
        pick["tokens"] = tokens
        return pick

    def available(self) -> tuple[bool, str]:
        try:
            import sherpa_onnx  # noqa: F401
        except Exception as exc:
            return False, f"sherpa-onnx not importable: {exc}"
        if self._files() is None:
            return False, (f"Parakeet model files not found in {self.model_dir}. "
                           "Download sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8 "
                           "from the sherpa-onnx ASR models release.")
        return True, ""

    def _load(self):
        if self._recognizer is None:
            import sherpa_onnx
            files = self._files()
            self._recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
                encoder=str(files["encoder"]), decoder=str(files["decoder"]),
                joiner=str(files["joiner"]), tokens=str(files["tokens"]),
                num_threads=self.num_threads, model_type="nemo_transducer")
        return self._recognizer

    def transcribe(self, audio_path):
        ok, why = self.available()
        if not ok:
            raise BackendUnavailable(why)
        samples, rate = _read_wav_float(audio_path)
        recognizer = self._load()
        started = time.perf_counter()
        stream = recognizer.create_stream()
        stream.accept_waveform(rate, samples)
        recognizer.decode_stream(stream)
        elapsed = time.perf_counter() - started
        return Transcript(text=stream.result.text.strip(), backend=self.name,
                          seconds=elapsed,
                          audio_seconds=wav_duration_seconds(audio_path),
                          language="en")


def _read_wav_float(path: str | Path) -> tuple[list[float], int]:
    """16-bit PCM wav -> float samples in [-1, 1]. Stdlib only."""
    import struct
    with wave.open(str(path), "rb") as w:
        rate = w.getframerate()
        frames = w.readframes(w.getnframes())
        width, channels = w.getsampwidth(), w.getnchannels()
    if width != 2:
        raise BackendUnavailable(f"Need 16-bit PCM wav, got sample width {width}.")
    samples = struct.unpack(f"<{len(frames) // 2}h", frames)
    if channels > 1:
        samples = samples[::channels]
    return [s / 32768.0 for s in samples], rate


class FakeEars(Ears):
    """Deterministic test double: returns canned text, records calls."""

    name = "fake"

    def __init__(self, text: str = "jarvis, what do you remember about squaresup"):
        self.text = text
        self.calls: list[str] = []

    def available(self) -> tuple[bool, str]:
        return True, ""

    def transcribe(self, audio_path):
        self.calls.append(str(audio_path))
        return Transcript(text=self.text, backend=self.name, seconds=0.01,
                          audio_seconds=1.0, language="en")

    def input_level(self, audio_path):
        return 0.5


def all_backends(model: str = "tiny") -> list[Ears]:
    # Parakeet is the v1 default (research brief, 2026-11-28);
    # faster-whisper is the bake-off control and the fallback for any
    # language Parakeet doesn't cover.
    return [ParakeetEars(), FasterWhisperEars(model=model)]


def ears_test(audio_path: str | Path, model: str = "tiny") -> list[dict]:
    """Run one wav through every backend; report per-backend results.

    Unavailable backends are reported as such — never silently skipped,
    never faked.
    """
    results = []
    for backend in all_backends(model=model):
        ok, why = backend.available()
        if not ok:
            results.append({"backend": backend.name, "available": False,
                            "reason": why})
            continue
        try:
            t = backend.transcribe(audio_path)
            results.append({"backend": backend.name, "available": True,
                            "text": t.text, "seconds": round(t.seconds, 3),
                            "audio_seconds": round(t.audio_seconds, 2),
                            "rtf": (round(t.seconds / t.audio_seconds, 3)
                                    if t.audio_seconds else None),
                            "language": t.language})
        except BackendUnavailable as exc:
            results.append({"backend": backend.name, "available": False,
                            "reason": str(exc)})
        except Exception as exc:  # a broken backend is a result, not a crash
            results.append({"backend": backend.name, "available": True,
                            "error": f"{type(exc).__name__}: {exc}"})
    return results
