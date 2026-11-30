#!/usr/bin/env python3
"""
Robot Orchestra — the app-owned voice server (V2).

One small HTTP server on loopback only: http://127.0.0.1:8766
(Port 8765 stays with the Hugging Face realtime panel — never shared.)

  GET  /health -> engine/config report (mirrors voice-server.cjs
                  healthResponse: micAutoStart false, loopbackOnly true)
  POST /stt    -> speech-to-text. Body is raw audio bytes (wav / mp3 /
                  webm / ogg / m4a — anything PyAV decodes) or JSON
                  {"audioBase64": "..."}. Returns {"text", "language",
                  "engine"}.
                  STT engine: Parakeet TDT 0.6B v3 via sherpa-onnx
                  (the Jarvis stack's ears — the default since the
                  Jarvis-parity build), with Faster-Whisper (local
                  model, lazy-loaded) as the disclosed fallback when
                  Parakeet's runtime or model files are absent. The
                  response always names the engine that actually ran.
  POST /tts    -> text-to-speech. JSON {"text": "..."} in, WAV bytes
                  out. TTS engine: Kokoro via sherpa-onnx, voice
                  am_michael (the Jarvis stack's mouth — the default),
                  with Piper (local binary + a local voice model) as
                  the disclosed fallback. When neither engine can run,
                  /tts answers 503 TTS_UNAVAILABLE and /health says
                  ttsReady: false — it never fakes audio.

The app (main.cjs startVoiceServer) spawns and stops this process;
it is never started by hand in normal use, and it never captures a
microphone itself — the companion window sends it utterances.

Configuration (environment):
  RO_VOICE_HOST          bind host, loopback only (default 127.0.0.1)
  RO_VOICE_PORT          port (default 8766)
  RO_VOICE_WHISPER_MODEL faster-whisper model size (default "tiny")
  RO_VOICE_PIPER_BIN     path to the piper binary (else PATH / venv)
  RO_VOICE_PIPER_MODEL   path to the voice .onnx model
  RO_VOICE_TTS_VOICE     voice name to search for (default
                         "en_US-lessac-medium", matching voice-server.cjs)
  RO_VOICE_STT_ENGINE    parakeet | faster-whisper (default parakeet,
                         falling back to faster-whisper when Parakeet
                         is unavailable — always disclosed)
  RO_VOICE_TTS_ENGINE    kokoro | piper (default kokoro, falling back
                         to piper when Kokoro is unavailable)
  RO_VOICE_PARAKEET_DIR  Parakeet model dir (default: search
                         ~/workspace/jarvis/models, ~/.local/share/ro-voice)
  RO_VOICE_KOKORO_DIR    Kokoro model dir (same search)
  RO_VOICE_KOKORO_SID    Kokoro speaker id (default 0 = am_michael in
                         the multi-lang v1.1 voice table Jarvis uses)
"""
import base64
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("RO_VOICE_HOST", "127.0.0.1")
PORT = int(os.environ.get("RO_VOICE_PORT", "8766"))
WHISPER_MODEL = os.environ.get("RO_VOICE_WHISPER_MODEL", "tiny")
TTS_VOICE = os.environ.get("RO_VOICE_TTS_VOICE", "en_US-lessac-medium")
STT_ENGINE = os.environ.get("RO_VOICE_STT_ENGINE", "parakeet").strip().lower()
TTS_ENGINE = os.environ.get("RO_VOICE_TTS_ENGINE", "kokoro").strip().lower()
KOKORO_SID = int(os.environ.get("RO_VOICE_KOKORO_SID", "0"))

if HOST not in ("127.0.0.1", "localhost", "::1"):
    print("voice server: refusing to bind a non-loopback host", flush=True)
    sys.exit(2)

_model = None


def whisper_model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel

        _model = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")
    return _model


# ---------------------------------------------------------------------
# Jarvis-stack engines: Parakeet ears + Kokoro mouth via sherpa-onnx.
# Same runtimes, same model files, same acceptance rules as
# ~/workspace/jarvis (ears.py::ParakeetEars, mouth.py::KokoroMouth).
# Absent runtime or model files -> the engine reports unavailable and
# the disclosed fallback runs instead; nothing is ever faked.
# ---------------------------------------------------------------------

def _model_search(env_var, dirname):
    env = os.environ.get(env_var)
    if env and os.path.isdir(env):
        return env
    for pat in (
        os.path.expanduser("~/workspace/jarvis/models/%s" % dirname),
        os.path.expanduser("~/.local/share/ro-voice/%s" % dirname),
        os.path.expanduser("~/ro-voice/%s" % dirname),
    ):
        if os.path.isdir(pat):
            return pat
    return None


PARAKEET_DIR = _model_search(
    "RO_VOICE_PARAKEET_DIR", "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
)
KOKORO_DIR = _model_search(
    "RO_VOICE_KOKORO_DIR", "sherpa-onnx-kokoro-multi-lang-v1_1"
)

_recognizer = None
_kokoro_tts = None


def _parakeet_files():
    if not PARAKEET_DIR:
        return None
    onnx = {}
    for name in os.listdir(PARAKEET_DIR):
        if name.endswith(".onnx"):
            onnx[name] = os.path.join(PARAKEET_DIR, name)
    pick = {}
    for part in ("encoder", "decoder", "joiner"):
        candidates = [p for n, p in onnx.items() if part in n]
        if not candidates:
            return None
        candidates.sort(key=lambda p: ("int8" not in os.path.basename(p), p))
        pick[part] = candidates[0]
    tokens = os.path.join(PARAKEET_DIR, "tokens.txt")
    if not os.path.isfile(tokens):
        return None
    pick["tokens"] = tokens
    return pick


def parakeet_ready():
    try:
        import sherpa_onnx  # noqa: F401
    except Exception:
        return False
    return _parakeet_files() is not None


def _parakeet_recognizer():
    global _recognizer
    if _recognizer is None:
        import sherpa_onnx

        files = _parakeet_files()
        _recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=files["encoder"],
            decoder=files["decoder"],
            joiner=files["joiner"],
            tokens=files["tokens"],
            num_threads=4,
            model_type="nemo_transducer",
        )
    return _recognizer


def _decode_to_float(path):
    """Decode any supported audio file to (float samples, sample_rate).

    WAV goes through the stdlib; everything else through PyAV (the
    decoder faster-whisper already depends on). Resampled to 16 kHz
    mono — what Parakeet expects.
    """
    import struct
    import wave

    if path.endswith(".wav"):
        try:
            with wave.open(path, "rb") as w:
                frames = w.readframes(w.getnframes())
                width, rate, channels = w.getsampwidth(), w.getframerate(), w.getnchannels()
            if width == 2 and frames:
                samples = [s / 32768.0 for s in struct.unpack("<%dh" % (len(frames) // 2), frames)]
                if channels > 1:
                    samples = samples[::channels]
                return samples, rate
        except Exception:
            pass  # fall through to PyAV
    import av  # PyAV — ships with faster-whisper

    container = av.open(path)
    resampler = av.AudioResampler(format="flt", layout="mono", rate=16000)
    samples = []
    for frame in container.decode(audio=0):
        for out in resampler.resample(frame):
            samples.extend(out.to_ndarray().flatten().tolist())
    return samples, 16000


def parakeet_transcribe(path):
    samples, rate = _decode_to_float(path)
    recognizer = _parakeet_recognizer()
    stream = recognizer.create_stream()
    stream.accept_waveform(rate, samples)
    recognizer.decode_stream(stream)
    return stream.result.text.strip()


def _kokoro_files():
    if not KOKORO_DIR:
        return None
    model = None
    for name in sorted(os.listdir(KOKORO_DIR)):
        if name.endswith(".onnx"):
            model = os.path.join(KOKORO_DIR, name)
            break
    voices = os.path.join(KOKORO_DIR, "voices.bin")
    tokens = os.path.join(KOKORO_DIR, "tokens.txt")
    if not (model and os.path.isfile(voices) and os.path.isfile(tokens)):
        return None
    data_dir = os.path.join(KOKORO_DIR, "espeak-ng-data")
    lexicon = sorted(
        os.path.join(KOKORO_DIR, n)
        for n in os.listdir(KOKORO_DIR)
        if n.startswith("lexicon-") and n.endswith(".txt")
    )
    return {
        "model": model,
        "voices": voices,
        "tokens": tokens,
        "data_dir": data_dir if os.path.isdir(data_dir) else "",
        "lexicon": lexicon,
    }


def kokoro_ready():
    try:
        import sherpa_onnx  # noqa: F401
    except Exception:
        return False
    return _kokoro_files() is not None


def _kokoro():
    global _kokoro_tts
    if _kokoro_tts is None:
        import sherpa_onnx

        files = _kokoro_files()
        kokoro_cfg = sherpa_onnx.OfflineTtsKokoroModelConfig(
            model=files["model"],
            voices=files["voices"],
            tokens=files["tokens"],
            lexicon=",".join(files["lexicon"]),
            data_dir=files["data_dir"],
        )
        model_cfg = sherpa_onnx.OfflineTtsModelConfig(kokoro=kokoro_cfg, num_threads=4)
        _kokoro_tts = sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(model=model_cfg))
    return _kokoro_tts


def kokoro_synthesize_wav(text):
    import io
    import wave

    audio = _kokoro().generate(text, sid=KOKORO_SID, speed=1.0)
    samples = list(audio.samples)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(audio.sample_rate)
        frames = b"".join(
            int(max(-1.0, min(1.0, s)) * 32767).to_bytes(2, "little", signed=True)
            for s in samples
        )
        w.writeframes(frames)
    return buf.getvalue()


def active_stt_engine():
    if STT_ENGINE == "parakeet" and parakeet_ready():
        return "parakeet"
    return "faster-whisper"


def active_tts_engine():
    if TTS_ENGINE == "kokoro" and kokoro_ready():
        return "kokoro"
    return "piper"


def find_piper_bin():
    env = os.environ.get("RO_VOICE_PIPER_BIN")
    if env and os.path.isfile(env):
        return env
    on_path = shutil.which("piper")
    if on_path:
        return on_path
    sibling = os.path.join(os.path.dirname(sys.executable), "piper")
    if os.path.isfile(sibling):
        return sibling
    # Dev-machine fallback: the Piper venv used by the Two Ears rig.
    dev = os.path.expanduser("~/workspace/.venvs/piper/bin/piper")
    if os.path.isfile(dev):
        return dev
    return None


def find_piper_model():
    env = os.environ.get("RO_VOICE_PIPER_MODEL")
    if env and os.path.isfile(env):
        return env
    # Shallow, bounded search only — never a recursive tree walk.
    patterns = [
        os.path.expanduser(f"~/.local/share/piper/{TTS_VOICE}.onnx"),
        os.path.expanduser(f"~/piper-voices/{TTS_VOICE}.onnx"),
        os.path.expanduser(f"~/workspace/voices/{TTS_VOICE}.onnx"),
        os.path.expanduser(f"~/workspace/*/voices/{TTS_VOICE}.onnx"),
        os.path.expanduser(
            "~/workspace/goals/*/files/*/voices/%s.onnx" % TTS_VOICE
        ),
    ]
    for pat in patterns:
        hits = sorted(glob.glob(pat))
        if hits:
            return hits[0]
    return None


PIPER_BIN = find_piper_bin()
PIPER_MODEL = find_piper_model()


def tts_ready():
    # Kokoro (Jarvis stack) first; Piper is the disclosed fallback.
    return kokoro_ready() or bool(PIPER_BIN and PIPER_MODEL)


def synthesize_wav(text):
    """Run Piper for one utterance; returns WAV bytes."""
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        out_path = tmp.name
    try:
        proc = subprocess.run(
            [PIPER_BIN, "--model", PIPER_MODEL, "--output_file", out_path],
            input=text.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=120,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                "piper exited %d: %s"
                % (proc.returncode, proc.stderr.decode("utf-8", "replace")[:300])
            )
        with open(out_path, "rb") as fh:
            return fh.read()
    finally:
        try:
            os.unlink(out_path)
        except OSError:
            pass


SUFFIX_BY_TYPE = {
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # keep stdout for lifecycle logs
        sys.stdout.write("voice-server: %s\n" % (fmt % args))
        sys.stdout.flush()

    def _json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(length) if length > 0 else b""

    def do_GET(self):
        if self.path == "/health":
            self._json(
                200,
                {
                    "ok": True,
                    "host": HOST,
                    "port": PORT,
                    "stt": active_stt_engine(),
                    "sttReady": True,
                    "parakeetReady": parakeet_ready(),
                    "whisperModel": WHISPER_MODEL,
                    "tts": active_tts_engine(),
                    "kokoroReady": kokoro_ready(),
                    "ttsVoice": "am_michael" if active_tts_engine() == "kokoro" else TTS_VOICE,
                    "ttsReady": tts_ready(),
                    "micAutoStart": False,
                    "loopbackOnly": True,
                },
            )
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path == "/stt":
            return self._stt()
        if self.path == "/tts":
            return self._tts()
        self._json(404, {"error": "not found"})

    def _stt(self):
        raw = self._body()
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip()
        if ctype == "application/json":
            try:
                audio = base64.b64decode(json.loads(raw or b"{}").get("audioBase64") or "")
            except Exception:
                return self._json(400, {"error": "invalid JSON/base64 audio body"})
            suffix = ".wav"
        else:
            audio = raw
            suffix = SUFFIX_BY_TYPE.get(ctype, ".wav")
        if not audio:
            return self._json(400, {"error": "empty audio body"})
        path = None
        try:
            with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
                tmp.write(audio)
                path = tmp.name
            if active_stt_engine() == "parakeet":
                text = parakeet_transcribe(path)
                return self._json(
                    200,
                    {"text": text, "language": "en", "duration": None, "engine": "parakeet"},
                )
            segments, info = whisper_model().transcribe(
                path, language="en", beam_size=1
            )
            text = " ".join(s.text.strip() for s in segments).strip()
            self._json(
                200,
                {
                    "text": text,
                    "language": getattr(info, "language", "en"),
                    "duration": getattr(info, "duration", None),
                    "engine": "faster-whisper",
                },
            )
        except Exception as exc:  # engine errors are reported, never faked
            self._json(502, {"error": "STT failed: %s" % exc, "code": "STT_FAILED"})
        finally:
            if path:
                try:
                    os.unlink(path)
                except OSError:
                    pass

    def _tts(self):
        raw = self._body()
        try:
            text = str(json.loads(raw or b"{}").get("text") or "").strip()
        except Exception:
            return self._json(400, {"error": "invalid JSON body"})
        if not text:
            return self._json(400, {"error": "nothing to speak"})
        if not tts_ready():
            return self._json(
                503,
                {
                    "error": "No TTS engine is available on this machine "
                    "(kokoro model dir: %s; piper binary: %s, piper voice model: %s)"
                    % (KOKORO_DIR or "not found", PIPER_BIN or "not found", PIPER_MODEL or "not found"),
                    "code": "TTS_UNAVAILABLE",
                },
            )
        try:
            if active_tts_engine() == "kokoro":
                wav = kokoro_synthesize_wav(text[:2000])
            else:
                wav = synthesize_wav(text[:2000])
        except Exception as exc:
            return self._json(502, {"error": "TTS failed: %s" % exc, "code": "TTS_FAILED"})
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav)))
        self.end_headers()
        self.wfile.write(wav)


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(
        "voice-server: listening on http://%s:%d (stt=%s, tts=%s ready=%s)"
        % (HOST, PORT, active_stt_engine(), active_tts_engine(), tts_ready()),
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
