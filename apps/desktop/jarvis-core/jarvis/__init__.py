"""Jarvis — Kevin's personal voice assistant. Runs like Pip.

A full voice front-end to everything Pip does: same brain (Memory in a
Box), same approval gate, same capabilities — from speech.
"""

from .brain import Brain, BrainReply, TaskPlan
from .config import JarvisConfig
from .gate import Gate, GateError
from .loop import VoiceLoop
from .presence import Presence, PanelIntent

__version__ = "0.1.0"
__all__ = ["Brain", "BrainReply", "TaskPlan", "Gate", "GateError",
           "VoiceLoop", "Presence", "PanelIntent", "JarvisConfig",
           "__version__"]
