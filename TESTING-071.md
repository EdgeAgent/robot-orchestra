# Robot Orchestra 0.7.1 — TEST BUILD

_For Kevin's Windows test run. This is the 0.7.0 release tree with the 0.7.1 update built in. The original design is untouched — no UI, art, name, or layout changes. What changed is underneath: how big jobs are routed, run, budgeted, and saved._

## What's new in 0.7.1
1. **The Composer** (`apps/desktop/composer.cjs`) — every job gets a route first: SINGLE / FAN-OUT (5+ items, mandatory at 10+) / BATCH (same file op on a list = one script). One structured-results schema for every agent; a result that doesn't fit the schema counts as FAILED (code SCHEMA).
2. **The fan-out runner** (`apps/desktop/fanout-runner.cjs`) — one agent per item, **in parallel**, each in its own sandbox folder. Budgets enforced in code (effective cap = estimate +10%); exhaustion **pauses** the run; resume replays the journal and **never re-runs a finished item**. Failure policy COLLECT. Plans over 20 effective calls **do not start** without an explicit approval for that exact plan. Artifact claims are verified on disk before they're banked.
3. **The Run Board state** (`apps/desktop/run-board.cjs`) — route, budget used vs cap, per-item status, all derived from the run journal. (Data layer wired via API; the board *screen* design is unchanged.)
3b. **Agent states + needs-you (Herdr lesson, added 2026-11-10)** — every agent reads WORKING / BLOCKED / DONE / IDLE; an agent that needs input returns BLOCKED with its question, the run lands as NEEDS-INPUT, and the board exposes a **needs-you queue** plus notifications (finish / blocked / question). Blocked items re-run on resume once answered; finished items never do.
4. **Batch runner** (`apps/desktop/batch-runner.cjs`) — the BATCH route executes: copy/rename inside the app's contained work dir (`orchestra-runs\work`), journal + schema results, escaping paths fail per item, unsupported operations BLOCK with a question. Plus **fresh-run semantics** (re-submitting the same job executes for real; the old journal is archived, never deleted) and **Score schedules that can fire** ("Mondays 08:00" / "daily 08:00" / "weekdays 09:30" parse into due checks; due still passes every gate).
6. **Plugins — Phase 1** (`apps/desktop/plugins.cjs`) — paste a GitHub link or point at a folder; a package with a `robot-orchestra.plugin.json` manifest installs its data (Skills packs, Scores packs, agent templates, personas). Packages carrying executable code are REFUSED in 0.7.1 (Tier 2 code plugins are 0.8); plugins never get desktop permissions; installs are journaled with source + pinned commit + manifest hash; uninstall removes exactly what the plugin registered. API: `GET /api/plugins`, `POST /api/plugins/install` {source}, `POST /api/plugins/remove` {id}. Smoke-tested live 2026-11-11: cloned a real GitHub repo over https and refused it correctly (no manifest).
7. **Paid & direct model providers** (`apps/desktop/models.cjs`) — Anthropic, OpenAI, OpenRouter, xAI, Groq, Mistral, DeepSeek, Together + Custom (any OpenAI-compatible endpoint). Save your own key per provider (`POST /api/models/key`), list providers without ever seeing key material (`GET /api/models/providers`), test a key (`POST /api/models/test`), and run fan-outs on `anthropic:claude-sonnet-4-5`, `openai:gpt-5`, etc. Missing key fails before any network call. Live paid calls are yours to smoke — the tests use a mocked transport.
8. **Reusable Scores** (`apps/desktop/scores.cjs`) — save an approved run's plan as a named Score, with an optional schedule. A Score re-enters through the same Composer and the same gates; a gated plan stays gated.
5. Version bumped to 0.7.1. New API routes in main.cjs (no UI changes): `POST /api/runs/compose`, `POST /api/runs`, `GET /api/runs/board?planId=…`, `GET|POST /api/scores`.

## Run it (Windows)
```
cd apps\desktop
npm install
npm start
```
Ollama must be running with a model installed for real fan-out runs (the runner calls your local model once per item, in parallel).

## Test the new engine without the GUI (works anywhere)
```
cd apps\desktop
npm run test:composer
npm run test:fanout
npm run test:scores
npm run test:board
npm run test:gaps
npm run test:plugins
npm run test:models
```
44 tests cover (composer, fanout, scores, run-board states, gap-fixes, plugins, model providers): routing thresholds, batch detection, schema failures, **parallel timing (12 items × 300 ms finishing in ~0.3 s, 10+ agents concurrent)**, the >20-call approval gate, budget pause + resume with zero re-runs, sandbox escape attempts (`../../evil` item text stays data, never a path), and ghost-artifact rejection.

## Try a real fan-out from the app's API (app running, Ollama up)
```
curl -X POST localhost:4178/api/runs/compose -H "Content-Type: application/json" -d "{\"job\":\"Research each:\n- Alpha\n- Beta\n- Gamma\n- Delta\n- Epsilon\n- Zeta\"}"
curl -X POST localhost:4178/api/runs -H "Content-Type: application/json" -d "{\"job\":\"Research each:\n- Alpha\n- Beta\n- Gamma\n- Delta\n- Epsilon\n- Zeta\",\"model\":\"ollama:<your-model>\"}"
```
Runs, journals, per-item sandboxes, and Scores live under the app's userData folder: `orchestra-runs\`.

## The 3X drills (the release bar — do these on this machine)
1. **Speed:** same 12-item job, serial vs fan-out, timed. Bar: fan-out ≤ ⅓ the wall-clock.
2. **Scale:** one instruction, 50 items, end-to-end.
3. **Zero-loss resume:** start a 12-item run with `budgetCap: 5` → it pauses at 5; resume → finishes the other 7, first 5 never re-run (watch the journal).
4. **Gate:** a 25-item job must refuse to start until `approved: true` is sent for that plan.

## Honest limits of this build
- The engine (Composer, runner, Scores, board state) is unit-tested headless — 44/44 pass. The **Electron GUI itself was not run** in the build environment (Linux VM, no display): `CANNOT RUN` the full app there. Your Windows run is the GUI proof.
- One pre-existing test failure ships in 0.7.0 and is **not** from this update: `npm test` (local-api) fails a chat-layout assertion (120 !== 240) on the untouched 0.7.0 tree too. Flagged, not hidden.
- Voice is unchanged from 0.7.0 (still gated on your mic/WSL2/SPACE proof). No Store/MSIX work, no rebrand, Hermes not bundled — all per the outline's locked scope.
