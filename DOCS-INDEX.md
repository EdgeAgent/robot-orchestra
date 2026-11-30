# Robot Orchestra 0.7.1 — Docs Index
_Everything about this release, in one list. This build folder is self-contained: the three docs below travel with the code._

**In this folder**
- `SPEC-071.md` — the full spec & comparison (the master document: upgrades, contracts, 0.7.0-vs-0.7.1 table, ratings, 3X Bar evidence, what's locked out, release checklist)
- `OUTLINE-071.md` — the working outline with build order and checkboxes (incl. the 3X Bar and the Herdr agent-states requirement)
- `PLUGINS-071.md` — the plugins spec (Phase 1 in 0.7.1: data packs + install-from-GitHub; Phase 2 code backends in 0.8)
- `TESTING-071.md` — how to run this build, the test commands, the four Windows drills, and the honest limits

**The code (apps/desktop/)**
- `composer.cjs` — routing (SINGLE / FAN-OUT / BATCH), decomposition, results schema (OK / FAILED / BLOCKED)
- `fanout-runner.cjs` — parallel execution, budgets, gates, journal, pause/resume, fresh-run semantics, sandbox enforcement
- `batch-runner.cjs` — the BATCH executor (copy / rename in a contained work dir; everything else blocks with a question)
- `run-board.cjs` — Run Board state from the journal: agent states, needs-you queue, notifications
- `scores.cjs` — Reusable Scores + schedule parsing and due checks
- `models.cjs` — direct model providers (Anthropic, OpenAI, OpenRouter, xAI, Groq, Mistral, DeepSeek, Together, custom) with user-owned keys behind one chat interface
- `plugins.cjs` — Phase 1 plugin installer: manifest validation, Tier-1 data packs from folder or GitHub, journaled installs, clean uninstall
- `main.cjs` — 0.7.0 app with the new API routes added (`/api/runs`, `/api/runs/compose`, `/api/runs/board`, `/api/scores`); design untouched
- `test/` — `npm run test:071` runs all 32 new tests; the repo's existing suites also pass (60/60 total headless)

**Kept with the goal (outside this folder)**
- Builder prompt + addendum: `~/workspace/goals/robot-orchestra-voice-control-and-multi-screen-sandbox/files/robot-orchestra-0.7.1-update-prompt-2026-11-10.md`
- Research brief (GitHub generative-AI scan): `~/workspace/your_files/robot-orchestra-071-upgrade-research-2026-11-10.md`
- The Desk Framework (0.8's Council Mode spec seed): `~/workspace/your_files/the-desk-framework-2026-11-10.md`
