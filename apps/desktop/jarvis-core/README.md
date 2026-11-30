# Jarvis Core — the actual Jarvis build, inside Robot Orchestra

Kevin's order (2026-11-30): *"I want that Jarvis inside the fucking
robot orchestra."*

`jarvis/` in this folder is the **unmodified `jarvis` Python package**
from `~/workspace/jarvis` — the Brain (conversation + capability
routing + repeat-back confirmation), the Gate, the Scheduler, the
capability inventory, the memory adapter (Memory in a Box), Presence,
and the phone-client server contract. It is vendored so the packaged
app ships it, the same way `voice-server/` ships the voice server.

**Single source of truth stays `~/workspace/jarvis`.** Do not edit the
vendored copy. Change Jarvis there, run its tests, then re-sync:

```
node apps/desktop/scripts/sync-jarvis-core.cjs
```

`jarvis_host.py` is RO's host adapter (not part of the Jarvis repo):
it assembles the Brain the way `jarvis/cli.py` does and serves the
`server.py` contract on loopback :8771, adding the structural
`ownedByJarvis` flag RO's conversation router needs, and bridging
TaskPlan execution back into RO's local API. See its docstring.

Gap audit for this integration:
`~/workspace/your_files/jarvis-in-robot-orchestra-gap-2026-11-30.md`
