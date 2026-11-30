"""Where Jarvis lives on disk — source checkout vs frozen exe.

One rule drives the whole layout:

- **Source checkout** (this repo): home is the repo root, so
  ``models/`` and ``state/`` sit next to the ``jarvis`` package,
  exactly as v1 behaved.
- **Frozen exe** (PyInstaller): home is the folder that contains
  ``Jarvis.exe`` — NOT the temp extraction dir and NOT the current
  working directory (a desktop shortcut can start the exe from
  anywhere). ``models/`` and ``state/`` live beside the exe, outside
  PyInstaller's ``_internal`` folder, so the portable folder is
  user-writable, survives exe rebuilds, and zips up as-is — the same
  portable-folder model as Phone Hands' zip.
- **$JARVIS_APP_HOME** beats both, for tests and power users. The
  ``JARVIS_APP_`` prefix is deliberate: a bare ``$JARVIS_HOME`` is
  already used by other software (it is set in this project's own
  build-VM environment, pointing somewhere unrelated) — honouring it
  silently sent model lookups to the wrong folder. Found by a real
  failing run, 2026-11-28; never use the bare name.

Every module that used to derive paths from ``__file__`` parents goes
through here so the frozen layout works without per-module hacks.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    """True when running inside a PyInstaller (or similar) bundle."""
    return bool(getattr(sys, "frozen", False))


def app_home() -> Path:
    """Jarvis's home directory: models/, state/ and config live here."""
    override = os.environ.get("JARVIS_APP_HOME")
    if override:
        return Path(override).expanduser()
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


def models_dir() -> Path:
    override = os.environ.get("JARVIS_APP_MODELS_DIR")
    if override:
        return Path(override).expanduser()
    return app_home() / "models"


def state_dir() -> Path:
    return app_home() / "state"
