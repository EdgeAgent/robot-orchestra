# Robot Orchestra — voice server (V2)

The app-owned speech server for the floating head. Since the Jarvis-parity build (2026-11-29) the engines are the Jarvis stack: **Parakeet TDT** ears and **Kokoro (am_michael)** mouth via sherpa-onnx, with Faster-Whisper / Piper as disclosed fallbacks — `/health` and every `/stt` response name the engine that actually ran. `main.cjs`
(`startVoiceServer()`) spawns and stops this process — in normal use
nobody starts it by hand, and the microphone is never auto-started:
the server only transcribes utterances the companion window sends it.

| Route | What |
|---|---|
| `GET /health` | engine/config report (loopback-only, `micAutoStart: false`) |
| `POST /stt` | raw audio bytes (wav/mp3/webm/ogg/m4a) or `{"audioBase64": …}` → `{"text", "language", "engine"}` via Parakeet (sherpa-onnx), Faster-Whisper fallback |
| `POST /tts` | `{"text": …}` → WAV bytes via Kokoro (sherpa-onnx, am_michael), Piper fallback; `503 TTS_UNAVAILABLE` when no engine can run — audio is never faked |

Bind: `127.0.0.1:8766` (8765 stays with the HF realtime panel).
Config is environment-only: `RO_VOICE_PORT`, `RO_VOICE_WHISPER_MODEL`
(default `tiny`), `RO_VOICE_PIPER_BIN`, `RO_VOICE_PIPER_MODEL`,
`RO_VOICE_TTS_VOICE` (default `en_US-lessac-medium`), `RO_VOICE_STT_ENGINE` / `RO_VOICE_TTS_ENGINE` (defaults parakeet / kokoro), `RO_VOICE_PARAKEET_DIR` / `RO_VOICE_KOKORO_DIR` (model dirs; Jarvis's `~/workspace/jarvis/models` is on the search path), `RO_VOICE_PYTHON`
(read by the launcher, not the server).

Python deps: `faster-whisper` (plus its `av` decoder) in the Python
the launcher picks (`RO_VOICE_PYTHON`, else the Two Ears rig venv
`~/workspace/.venv-stt`, else `python3`). Piper is an external binary
with a local `.onnx` voice model, found via `RO_VOICE_PIPER_BIN` /
`RO_VOICE_PIPER_MODEL`, PATH, or the dev venv `~/workspace/.venvs/piper`.
