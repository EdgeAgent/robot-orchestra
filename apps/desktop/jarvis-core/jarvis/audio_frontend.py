"""AUDIO FRONT-END — wake word, VAD, turn detection.

Per the voice-modules research brief (2026-11-28), the stack is:

- **Wake word**: openWakeWord with a **self-trained "Jarvis" model**
  (their pre-trained models are CC BY-NC-SA; a self-trained head is
  ours, and can add a Kevin-voice verifier later). Porcupine is the
  runner-up but is AccessKey-gated — avoided.
- **VAD**: Silero VAD (ONNX, MIT, ~2 MB) via sherpa-onnx. Drives
  endpointing and barge-in (VAD running during playback + a rule:
  Kevin speaking >~300 ms stops the mouth and flushes the queue).
- **Turn detection**: Pipecat Smart Turn v3, standalone ONNX
  (BSD-2, weights and training data open; 8 MB int8, ~12 ms CPU).
  Audio-native — hears prosody, not just words.
- **One-runtime note**: sherpa-onnx alone can serve Parakeet, Silero,
  Moonshine (phone ears) and Kokoro — the whole audio front-end on a
  single Apache-2.0 dependency. These adapters prefer it.

Every adapter reports availability honestly and never fakes a
detection. The v1 loop's *working* wake path is transcript-based
(:class:`TranscriptWakeWord`): after transcription, the loop checks
for the wake word in the text. The always-on audio wake word swaps in
behind this same interface once the self-trained model exists.
"""

from __future__ import annotations

import os
from pathlib import Path

from .app_paths import models_dir
from .ears import BackendUnavailable, _read_wav_float

MODELS_DIR = models_dir()


# ----------------------------------------------------------------------
# Wake word
# ----------------------------------------------------------------------
class WakeWordDetector:
    name = "base"

    def available(self) -> tuple[bool, str]:
        raise NotImplementedError

    def detect_text(self, text: str) -> bool:
        raise NotImplementedError


class TranscriptWakeWord(WakeWordDetector):
    """The v1 working path: wake word spotted in the transcript."""

    name = "transcript"

    def __init__(self, wake_word: str = "jarvis"):
        self.wake_word = wake_word.lower()

    def available(self) -> tuple[bool, str]:
        return True, ""

    def detect_text(self, text: str) -> bool:
        return self.wake_word in text.lower()


class OpenWakeWordDetector(WakeWordDetector):
    """openWakeWord with a self-trained "Jarvis" model.

    Needs the ``openwakeword`` package AND our trained model file
    ($JARVIS_WAKEWORD_MODEL or models/jarvis.onnx). Training is a
    one-time <1 hr Colab job on synthetic speech — Kevin's step, by
    design (the model is his voice's gatekeeper). Until then this
    adapter reports unavailable and the loop uses TranscriptWakeWord.
    """

    name = "openwakeword"

    def __init__(self, model_path: str | Path | None = None):
        self.model_path = Path(model_path or os.environ.get(
            "JARVIS_WAKEWORD_MODEL", MODELS_DIR / "jarvis.onnx"))

    def available(self) -> tuple[bool, str]:
        try:
            import openwakeword  # noqa: F401
        except Exception as exc:
            return False, f"openwakeword not installed: {exc}"
        if not self.model_path.exists():
            return False, (f"Self-trained 'Jarvis' model not found at "
                           f"{self.model_path}. Train it with the "
                           "openWakeWord Colab pipeline (synthetic speech, "
                           "<1 hr); pre-trained models are CC BY-NC-SA and "
                           "not shippable.")
        return True, ""

    def detect_text(self, text: str) -> bool:
        # Audio-frame detection is the host's streaming job; the text
        # path defers to the transcript detector rather than faking it.
        raise BackendUnavailable(
            "OpenWakeWordDetector works on live audio frames, not text. "
            "Use TranscriptWakeWord for text, or wire the streaming "
            "detector on the target machine.")


# ----------------------------------------------------------------------
# VAD — Silero via sherpa-onnx
# ----------------------------------------------------------------------
class SileroVad:
    name = "silero-vad"

    def __init__(self, model_path: str | Path | None = None,
                 threshold: float = 0.5):
        self.model_path = Path(model_path or os.environ.get(
            "JARVIS_VAD_MODEL", MODELS_DIR / "silero_vad.onnx"))
        self.threshold = threshold
        self._vad = None

    def available(self) -> tuple[bool, str]:
        try:
            import sherpa_onnx  # noqa: F401
        except Exception as exc:
            return False, f"sherpa-onnx not importable: {exc}"
        if not self.model_path.exists() or self.model_path.stat().st_size < 100_000:
            return False, (f"Silero VAD model missing/invalid at "
                           f"{self.model_path} (expect ~2 MB ONNX).")
        return True, ""

    def _load(self):
        if self._vad is None:
            import sherpa_onnx
            config = sherpa_onnx.VadModelConfig()
            config.silero_vad.model = str(self.model_path)
            config.silero_vad.threshold = self.threshold
            config.sample_rate = 16000
            self._vad = sherpa_onnx.VoiceActivityDetector(
                config, buffer_size_in_seconds=60)
        return self._vad

    def speech_segments(self, audio_path: str | Path) -> list[tuple[float, float]]:
        """[(start_s, end_s), ...] speech segments in a wav file."""
        ok, why = self.available()
        if not ok:
            raise BackendUnavailable(why)
        samples, rate = _read_wav_float(audio_path)
        vad = self._load()
        # Feed in VAD-window chunks (512 samples), then flush: sherpa's
        # detector only emits finished segments as it processes, and
        # the tail of the file sits in the buffer until flushed.
        window = 512
        for i in range(0, len(samples), window):
            vad.accept_waveform(samples[i:i + window])
        if hasattr(vad, "flush"):
            vad.flush()
        segments = []
        while not vad.empty():
            seg = vad.front
            segments.append((seg.start / rate,
                             (seg.start + len(seg.samples)) / rate))
            vad.pop()
        return segments

    def has_speech(self, audio_path: str | Path) -> bool:
        return bool(self.speech_segments(audio_path))


# ----------------------------------------------------------------------
# Turn detection — Pipecat Smart Turn v3 (standalone ONNX)
# ----------------------------------------------------------------------
def _hz_to_mel_slaney(freq: float):
    """Slaney mel scale (the one librosa/Whisper use by default)."""
    import numpy as np
    f = np.asarray(freq, dtype=np.float64)
    m = 3.0 * f / 200.0
    log_region = f >= 1000.0
    m = np.where(log_region,
                 15.0 + 27.0 * np.log(np.maximum(f, 1000.0) / 1000.0)
                 / np.log(6.4), m)
    return m


def _mel_to_hz_slaney(mel):
    import numpy as np
    m = np.asarray(mel, dtype=np.float64)
    f = 200.0 * m / 3.0
    log_region = m >= 15.0
    return np.where(log_region,
                    1000.0 * 6.4 ** ((np.maximum(m, 15.0) - 15.0) / 27.0),
                    f)


def whisper_log_mel(samples, sample_rate: int = 16000):
    """Whisper-style log-mel features: (80, 800) for 8 s of 16 kHz audio.

    The Smart Turn v3 ONNX model does NOT eat raw waveform — its
    ``input_features`` is (batch, 80, 800), the Whisper feature
    extractor's output (found by running the real model, 2026-11-28;
    the v1 adapter fed it waveform and the model rejected the rank).
    This reproduces that extractor in numpy: 400-sample Hann STFT,
    160 hop, 80 Slaney mel bins, log10 with Whisper's clamp and
    scaling. Short audio is zero-padded to the full 8 s window.
    """
    import numpy as np
    audio = np.asarray(samples, dtype=np.float32)
    window_samples = 8 * sample_rate
    if len(audio) > window_samples:
        audio = audio[-window_samples:]
    if len(audio) < window_samples:
        audio = np.pad(audio, (0, window_samples - len(audio)))
    n_fft, hop = 400, 160
    padded = np.pad(audio, (n_fft // 2, n_fft // 2), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, n_fft)[::hop]
    frames = frames[:800]                       # exactly the model window
    window = np.hanning(n_fft + 1)[:-1]         # periodic Hann, as torch
    spectrum = np.fft.rfft(frames * window, n=n_fft, axis=-1)
    magnitudes = (np.abs(spectrum) ** 2).T     # (freq bins, frames)

    fft_freqs = np.linspace(0, sample_rate // 2, n_fft // 2 + 1)
    mel_points = _mel_to_hz_slaney(
        np.linspace(float(_hz_to_mel_slaney(0.0)),
                    float(_hz_to_mel_slaney(sample_rate / 2.0)), 82))
    filters = np.zeros((80, len(fft_freqs)))
    for i in range(80):
        left, centre, right = mel_points[i], mel_points[i + 1], mel_points[i + 2]
        filters[i] = np.maximum(
            0.0, np.minimum((fft_freqs - left) / max(centre - left, 1e-9),
                            (right - fft_freqs) / max(right - centre, 1e-9)))
    enorm = 2.0 / (mel_points[2:] - mel_points[:-2])
    filters *= enorm[:, None]

    mel_spec = filters @ magnitudes
    log_spec = np.log10(np.maximum(mel_spec, 1e-10))
    log_spec = np.maximum(log_spec, log_spec.max() - 8.0)
    return ((log_spec + 4.0) / 4.0).astype(np.float32)


class SmartTurnDetector:
    """End-of-turn detection: is Kevin actually done talking?

    Audio-native ONNX model (Whisper-tiny-encoder based, ~8 MB int8,
    ~12 ms CPU). Input: the Whisper log-mel features of up to 8 s of
    16 kHz audio — computed by :func:`whisper_log_mel`. Output: one
    logit; the probability is its sigmoid. Model file:
    $JARVIS_SMART_TURN_MODEL or models/smart-turn-v3.0.onnx
    (HF: pipecat-ai/smart-turn-v3).
    """

    name = "smart-turn-v3"

    def __init__(self, model_path: str | Path | None = None):
        self.model_path = Path(model_path or os.environ.get(
            "JARVIS_SMART_TURN_MODEL", MODELS_DIR / "smart-turn-v3.0.onnx"))
        self._session = None

    def available(self) -> tuple[bool, str]:
        try:
            import onnxruntime  # noqa: F401
        except Exception as exc:
            return False, f"onnxruntime not importable: {exc}"
        if not self.model_path.exists():
            return False, (f"Smart Turn v3 model not found at "
                           f"{self.model_path} (HF: pipecat-ai/smart-turn-v3).")
        return True, ""

    def _load(self):
        if self._session is None:
            import onnxruntime as ort
            self._session = ort.InferenceSession(
                str(self.model_path), providers=["CPUExecutionProvider"])
        return self._session

    def turn_complete_probability(self, audio_path: str | Path) -> float:
        ok, why = self.available()
        if not ok:
            raise BackendUnavailable(why)
        import math
        samples, rate = _read_wav_float(audio_path)
        features = whisper_log_mel(samples, rate)[None, :, :]
        session = self._load()
        input_name = session.get_inputs()[0].name
        out = session.run(None, {input_name: features})
        logit = float(out[0].flatten()[0])
        return 1.0 / (1.0 + math.exp(-logit))

    def is_turn_complete(self, audio_path: str | Path,
                         threshold: float = 0.5) -> bool:
        return self.turn_complete_probability(audio_path) >= threshold
