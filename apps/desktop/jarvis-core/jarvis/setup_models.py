"""FIRST-RUN SETUP — models, wake word, audio devices.

Jarvis.exe ships **without** the ~1 GB of model files bundled inside
it (decision recorded in the README's packaging section): on first
launch it downloads exactly what it needs into ``models/`` beside the
exe, verifies what it can, and then runs fully offline forever after.

Rules, same as everywhere else in Jarvis:

- **Working sources only.** Every URL in the manifest was verified
  reachable (HTTP 200) from the build VM on 2026-11-28. The v1 note
  "Kokoro URLs 404/401" was about other locations (HF mirrors); the
  canonical sherpa-onnx release URLs below are the ones setup uses.
- **Pinned where we can pin.** Silero VAD carries a full SHA-256
  (verified against the file the v1 ears bake-off ran with). Kokoro
  additionally honours the research brief's supply-chain rule: the
  sherpa archives are release-pinned by name, and the KokoroMouth
  weights-hash rule is documented in ``mouth.py``.
- **Honest degradation.** A model that can't be fetched is reported
  MISSING with exactly what Jarvis loses without it — never silently
  skipped, never faked.
"""

from __future__ import annotations

import hashlib
import os
import sys
import tarfile
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

from .app_paths import models_dir as _default_models_dir

_GH = "https://github.com/k2-fsa/sherpa-onnx/releases/download"

# SHA-256 of the silero_vad.onnx the v1 bake-off ran with — the file
# served from the sherpa-onnx asr-models release (verified 2026-11-28).
SILERO_VAD_SHA256 = ("f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a93473"
                     "4c0b448e09b31")


class SetupError(RuntimeError):
    """A download/extract step failed; the reason is in the message."""


# ----------------------------------------------------------------------
# Model manifest
# ----------------------------------------------------------------------
@dataclass
class ModelSpec:
    name: str
    dest: str                    # path relative to the models dir
    kind: str                    # "archive" (tar.bz2) or "file"
    urls: tuple[str, ...]
    required: bool
    degrade: str                 # what Jarvis loses if this is missing
    sha256: str | None = None    # pinned hash of the downloaded file

    def target(self, models_dir: Path) -> Path:
        return models_dir / self.dest

    def present(self, models_dir: Path) -> bool:
        target = self.target(models_dir)
        if self.name == "parakeet":
            # Same acceptance rule the ears use (ParakeetEars._files).
            if not target.is_dir():
                return False
            names = [p.name for p in target.glob("*.onnx")]
            return (all(any(part in n for n in names)
                        for part in ("encoder", "decoder", "joiner"))
                    and (target / "tokens.txt").exists())
        if self.name == "kokoro":
            # Same rule as KokoroMouth._sherpa_files.
            if not target.is_dir():
                return False
            return (next(iter(sorted(target.glob("*.onnx"))), None) is not None
                    and (target / "voices.bin").exists()
                    and (target / "tokens.txt").exists())
        if self.name == "silero-vad":
            return target.exists() and target.stat().st_size >= 100_000
        if self.name == "smart-turn":
            return target.exists() and target.stat().st_size >= 1_000_000
        return target.exists()


MANIFEST: tuple[ModelSpec, ...] = (
    ModelSpec(
        name="parakeet",
        dest="sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
        kind="archive",
        urls=(f"{_GH}/asr-models/"
              "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",),
        required=True,
        degrade=("No ears — Jarvis cannot hear. Text mode still works "
                 "(type to the phone-client server, or `jarvis say`), "
                 "and faster-whisper remains as the bake-off control "
                 "once its own model is fetched by the faster-whisper "
                 "runtime."),
    ),
    ModelSpec(
        name="silero-vad",
        dest="silero_vad.onnx",
        kind="file",
        urls=(f"{_GH}/asr-models/silero_vad.onnx",),
        required=True,
        sha256=SILERO_VAD_SHA256,
        degrade=("No voice-activity detection — endpointing and "
                 "barge-in lose their trigger; the loop falls back to "
                 "fixed-length listens and Jarvis can be talked over "
                 "but cannot be interrupted cleanly."),
    ),
    ModelSpec(
        name="kokoro",
        dest="sherpa-onnx-kokoro-multi-lang-v1_1",
        kind="archive",
        urls=(f"{_GH}/tts-models/kokoro-multi-lang-v1_1.tar.bz2",
              f"{_GH}/tts-models/kokoro-multi-lang-v1_0.tar.bz2",
              f"{_GH}/tts-models/kokoro-en-v0_19.tar.bz2"),
        required=False,
        degrade=("No Kokoro voice — Jarvis falls back to the Windows "
                 "system voice (SAPI via PowerShell), or to text-only "
                 "where no system voice exists. Ears and brain are "
                 "unaffected. Notes: the multi-lang archives are the "
                 "working sherpa route (they ship lexicon files; the "
                 "en-v0_19 espeak path errors on current sherpa-onnx "
                 "builds), and their voice-id map differs — confirm "
                 "the sid for am_michael by ear after install."),
    ),
    ModelSpec(
        name="smart-turn",
        dest="smart-turn-v3.0.onnx",
        kind="file",
        urls=("https://huggingface.co/pipecat-ai/smart-turn-v3/"
              "resolve/main/smart-turn-v3.0.onnx",),
        required=False,
        degrade=("No Smart Turn detection — end-of-turn falls back to "
                 "VAD silence timing, which is the v1 default "
                 "behaviour anyway."),
    ),
)


# ----------------------------------------------------------------------
# Download + extract (stdlib only)
# ----------------------------------------------------------------------
def download(url: str, dest: Path, sha256: str | None = None,
             log=print) -> Path:
    """Stream ``url`` to ``dest`` (via a .part file), verify the hash
    if one is pinned. Raises SetupError on any failure."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    request = urllib.request.Request(
        url, headers={"User-Agent": "Jarvis-Setup/0.2"})
    log(f"  downloading {url}")
    digest = hashlib.sha256()
    total = 0
    next_mark = 25 * 1024 * 1024
    try:
        with urllib.request.urlopen(request) as response, \
                open(part, "wb") as out:
            while True:
                chunk = response.read(256 * 1024)
                if not chunk:
                    break
                out.write(chunk)
                digest.update(chunk)
                total += len(chunk)
                if total >= next_mark:
                    log(f"    …{total // (1024 * 1024)} MB")
                    next_mark += 25 * 1024 * 1024
    except Exception as exc:
        part.unlink(missing_ok=True)
        raise SetupError(f"download failed: {exc}") from exc
    if sha256 and digest.hexdigest() != sha256:
        part.unlink(missing_ok=True)
        raise SetupError(
            f"SHA-256 mismatch for {dest.name}: got "
            f"{digest.hexdigest()}, expected {sha256}. File discarded.")
    os.replace(part, dest)
    log(f"  saved {dest.name} ({total // (1024 * 1024)} MB)")
    return dest


def extract_archive(archive: Path, models_dir: Path, dest_name: str,
                    log=print) -> None:
    """Extract a sherpa release tarball into ``models_dir``.

    The archives each contain one top-level folder; if it isn't named
    ``dest_name`` (the Kokoro multi-lang fallbacks), it is renamed so
    the adapters find the model where they look for it.
    """
    before = {p.name for p in models_dir.iterdir() if p.is_dir()}
    try:
        with tarfile.open(archive, "r:bz2") as tar:
            tar.extractall(models_dir, filter="data")
    except Exception as exc:
        raise SetupError(f"extract failed for {archive.name}: {exc}") from exc
    target = models_dir / dest_name
    if not target.exists():
        new_dirs = [p for p in models_dir.iterdir()
                    if p.is_dir() and p.name not in before]
        if len(new_dirs) == 1:
            original = new_dirs[0].name
            new_dirs[0].rename(target)
            log(f"  installed as {dest_name} (archive folder was "
                f"{original})")
        else:
            raise SetupError(
                f"archive did not produce {dest_name} "
                f"(found: {[p.name for p in new_dirs]})")


# ----------------------------------------------------------------------
# Per-model ensure
# ----------------------------------------------------------------------
@dataclass
class ModelStatus:
    name: str
    state: str                   # present | downloaded | missing
    required: bool
    detail: str = ""
    degrade: str = ""


def ensure_model(spec: ModelSpec, models_dir: Path, check_only: bool = False,
                 log=print, downloader=download) -> ModelStatus:
    if spec.present(models_dir):
        return ModelStatus(spec.name, "present", spec.required)
    if check_only:
        return ModelStatus(spec.name, "missing", spec.required,
                           detail="not downloaded (check-only run)",
                           degrade=spec.degrade)
    errors = []
    for url in spec.urls:
        try:
            if spec.kind == "archive":
                archive = models_dir / f".download-{spec.name}.tar.bz2"
                downloader(url, archive, sha256=spec.sha256, log=log)
                try:
                    extract_archive(archive, models_dir, spec.dest, log=log)
                finally:
                    archive.unlink(missing_ok=True)
            else:
                downloader(url, spec.target(models_dir),
                           sha256=spec.sha256, log=log)
        except SetupError as exc:
            errors.append(f"{url}: {exc}")
            continue
        if spec.present(models_dir):
            return ModelStatus(spec.name, "downloaded", spec.required,
                               detail=f"from {url}")
        errors.append(f"{url}: downloaded but model files incomplete")
    return ModelStatus(spec.name, "missing", spec.required,
                       detail="; ".join(errors), degrade=spec.degrade)


# ----------------------------------------------------------------------
# Wake word + audio devices
# ----------------------------------------------------------------------
def wake_word_status(models_dir: Path) -> dict:
    """The v1 working path is the transcript wake word. The always-on
    openWakeWord path needs Kevin's self-trained model — setup reports
    which state we're in, never pretends the model exists."""
    model = models_dir / "jarvis.onnx"
    if model.exists():
        return {"path": "openwakeword", "model": str(model),
                "note": "Self-trained 'Jarvis' model found — the "
                        "always-on audio wake word can be wired."}
    return {"path": "transcript", "model": None,
            "note": "Transcript wake word is active (Jarvis wakes when "
                    "the wake word appears in what it heard). The "
                    "always-on upgrade is the self-trained openWakeWord "
                    "model: a <1 hr Colab job on synthetic speech — "
                    "Kevin's step by design, and setup will pick the "
                    "model up from models/jarvis.onnx automatically."}


def _winmm_counts() -> tuple[int, int]:
    """(input devices, output devices) via Windows winmm. win32 only."""
    import ctypes
    winmm = ctypes.windll.winmm
    return (int(winmm.waveInGetNumDevs()), int(winmm.waveOutGetNumDevs()))


def audio_device_report(platform: str | None = None,
                        counts_fn=None) -> dict:
    """Microphone/speaker check. Real counts on Windows (winmm needs
    no extra dependency); honestly 'unknown' elsewhere — this VM has
    no audio hardware to probe, and we don't fake a pass."""
    platform = platform or sys.platform
    report = {"platform": platform, "input_devices": None,
              "output_devices": None, "status": "unknown", "notes": []}
    if platform == "win32":
        try:
            inputs, outputs = (counts_fn or _winmm_counts)()
        except Exception as exc:
            report["notes"].append(f"winmm device count failed: {exc}")
            return report
        report["input_devices"] = inputs
        report["output_devices"] = outputs
        if inputs > 0 and outputs > 0:
            report["status"] = "ok"
        elif inputs > 0:
            report["status"] = "warn"
            report["notes"].append(
                "No speakers/headphones found — Jarvis can hear but "
                "not be heard; text replies still work.")
        else:
            report["status"] = "warn"
            report["notes"].append(
                "No microphone found — voice input is impossible on "
                "this machine until one is connected. Text mode and "
                "the phone client still work.")
        return report
    report["notes"].append(
        "Audio device counts are probed on Windows via winmm; on this "
        "platform setup reports them as unknown rather than guessing.")
    return report


# ----------------------------------------------------------------------
# The whole first run
# ----------------------------------------------------------------------
@dataclass
class SetupReport:
    models: list[ModelStatus] = field(default_factory=list)
    wake_word: dict = field(default_factory=dict)
    audio: dict = field(default_factory=dict)
    models_dir: str = ""

    @property
    def ready(self) -> bool:
        """True when every *required* model is in place."""
        return all(s.state != "missing" for s in self.models if s.required)

    def lines(self) -> list[str]:
        out = [f"Jarvis first-run setup — models in {self.models_dir}"]
        for s in self.models:
            mark = {"present": "OK      ", "downloaded": "FETCHED ",
                    "missing": "MISSING "}[s.state]
            req = "required" if s.required else "optional"
            out.append(f"[{mark}] {s.name} ({req})"
                       + (f" — {s.detail}" if s.detail else ""))
            if s.state == "missing" and s.degrade:
                out.append(f"           without it: {s.degrade}")
        out.append(f"Wake word: {self.wake_word.get('path')} — "
                   f"{self.wake_word.get('note')}")
        audio = self.audio
        if audio.get("input_devices") is not None:
            out.append(f"Audio: {audio['input_devices']} input(s), "
                       f"{audio['output_devices']} output(s) "
                       f"[{audio['status']}]")
        else:
            out.append(f"Audio: not probed on {audio.get('platform')} "
                       "(checked on Windows at first run).")
        for note in audio.get("notes", []):
            out.append(f"  audio note: {note}")
        out.append("READY — Jarvis runs fully offline from here."
                   if self.ready else
                   "NOT READY — a required model is missing (see "
                   "above). Text mode still works; re-run "
                   "`jarvis setup` with an internet connection.")
        return out


def run_setup(models_dir: Path | None = None, check_only: bool = False,
              log=print, downloader=download) -> SetupReport:
    models_dir = Path(models_dir) if models_dir else _default_models_dir()
    models_dir.mkdir(parents=True, exist_ok=True)
    report = SetupReport(models_dir=str(models_dir))
    for spec in MANIFEST:
        report.models.append(ensure_model(
            spec, models_dir, check_only=check_only, log=log,
            downloader=downloader))
    report.wake_word = wake_word_status(models_dir)
    report.audio = audio_device_report()
    return report
