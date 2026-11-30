# ROBOT ORCHESTRA 0.7.1 — FULL UPGRADE SPEC & COMPARISON
### The "build it once, sit on it a while" release

_Compiled 2026-11-10. Status: test build built and engine-tested (44/44 new tests, 72/72 incl. existing suites); GUI proof + real-model drills run on Kevin's Windows machine._
_One-liner: **0.7.0 gave Roboto a team. 0.7.1 teaches the team to take big jobs — in parallel, under budget, with receipts, and repeatable.\"**_

---

## PART 1 — THE UPGRADES (full spec)

### Upgrade 1 — THE COMPOSER (new layer: `composer.cjs`)
Sits between Roboto's brain and execution. Every job is routed *before* anything runs.

| Route | When | Behaviour |
|---|---|---|
| SINGLE | 1–4 items, or no list | The 0.7.0 flow: the team handles it as one job |
| FAN-OUT | 5+ items (offered), **mandatory at 10+** | One agent per item, all in parallel, each in its own sandbox |
| BATCH | Same deterministic operation on a file list | One script for the whole list — never one agent per input. Executed by `batch-runner.cjs`: copy + rename supported inside a contained work dir; any other operation BLOCKS with a question instead of improvising; delete-class is never automated |

Contracts:
- **Decomposition:** one agent per item; the item's brief (≤120 chars) becomes the agent-screen title, verbatim. Roboto orchestrates only — he never does the items himself.
- **Structured results:** every agent returns one schema — `item / status / summary / evidence / artifacts / error{code,message}`. A result that doesn't fit = FAILED with code SCHEMA. Statuses: OK / FAILED / BLOCKED (blocked carries the agent's question for the human).
- **Budget math:** estimated calls = item count (fan-out) or 1 (single). Effective budget = estimate +10%, rounded up. Effective budget **over 20 = the plan stops for a fresh approval** on that exact plan before it runs.

### Upgrade 2 — THE FAN-OUT RUNNER (`fanout-runner.cjs`)
The enforcement layer. Everything below is code, not prompts.

- **Parallel execution:** all items start together (proven: 12 concurrent agents in tests).
- **Budgets enforced:** a run cannot exceed its cap. Exhaustion **PAUSES** the run — never kills it, never fails it.
- **Fresh-run semantics:** plan ids derive from the job text, so a repeated submission archives the old journal (receipts are never deleted) and executes for real — only an explicit resume replays.
- **Zero-loss resume:** every start/result is written to a journal on disk. Resume replays the journal — finished items are **never re-run** (proven by executor call-count in tests). Close the app mid-run, reopen, resume: the work is still there.
- **Failure policy COLLECT:** one item fails, the run continues, the failure is banked in the results with its error code.
- **Approval gate:** plans over the threshold return NEEDS-APPROVAL and execute zero calls until approved. Raising a budget mid-run past the effective cap re-gates at the new total.
- **Sandbox boundary, enforced by construction:** item folders are index-based (`item-001`, `item-002`…) inside the run folder, every path containment-checked. Hostile item text (`../../evil`) is data, never a path (escape test passes).
- **Artifact verification:** an agent may only claim a file that actually exists inside its own sandbox. Ghost claims fail the item with code ARTIFACT.
- **Timeouts:** per-agent timeout + whole-run wall-clock cap; a timeout pauses the run resumably instead of hanging it.

### Upgrade 3 — THE RUN BOARD + AGENT STATES (`run-board.cjs`)
The board is a view over the journal — if the journal doesn't say it, the board doesn't show it.

- Header facts per run: **route · budget used vs cap · failure policy · run state** (NOT-STARTED / RUNNING / PAUSED-BUDGET / PAUSED-TIME / NEEDS-APPROVAL / NEEDS-INPUT / COMPLETED).
- **Agent states (adopted from Herdr, 2026-11-10):** every agent is always in exactly one state — **WORKING / BLOCKED / DONE / IDLE** — filterable on the board.
- **The "needs you" queue:** an agent that can't proceed returns BLOCKED with its question. The board raises it in one queue instead of letting it sit silent, and the run lands as NEEDS-INPUT.
- **Notifications:** finish / blocked / question events are derived from the journal as a notification feed for the surface to render.
- Blocked items re-run on resume once the human answers; finished items never do.

### Upgrade 4 — REUSABLE SCORES (`scores.cjs`) — the +1 slot winner
- When a run finishes and the result is approved, save it as a **named Score**: instruction, items, route, budget, optional schedule (e.g. "Mondays 08:00").
- Re-running a proven job becomes **one action** — or it fires on its schedule.
- A Score is not a blank cheque: it re-enters through the same Composer and the same gates. A gated plan stays gated inside its Score.
- **Schedules that can fire:** human-written strings ("Mondays 08:00", "daily 08:00", "weekdays 09:30") parse into a due-check the app can poll; unparseable schedules never fire. Due is not approved — gates apply again at run time.
- Score files are versioned JSON (`kind: robot-orchestra-score, version: 1`) — forward-compatible by design.

### Upgrade 5 — PLUGINS, PHASE 1 (`plugins.cjs`) — added at Kevin's direction 2026-11-11
- **Install from a GitHub link or a folder.** A package with `robot-orchestra.plugin.json` at its root installs; no manifest = no install, full stop.
- **Phase 1 is data packs only:** Skills packs, Scores packs (registered straight into the Score store), agent templates, Council personas. A package carrying executable code is **refused** with a plain reason — code plugins are Tier 2, landing in 0.8 behind the full gate (AO is the reference backend plugin there).
- **Permissions are declared and validated:** plugins never get desktop control; files at most their own sandbox; network "internet" must list its hosts on the manifest.
- **Receipts like everything else:** installs journal source, pinned commit (git installs), manifest hash, and registrations. Uninstall removes exactly what the plugin registered. Updates are new installs — never silent.
- Proof so far: 5/5 tests (install/register, clean uninstall, code-package refusal, manifest/desktop refusals, git pinning) plus a live smoke — a real clone of a GitHub repo over https, refused correctly for a missing manifest.

### Upgrade 6 — PAID & DIRECT MODEL PROVIDERS (`models.cjs`) — added at Kevin's direction 2026-11-11
- **Bring your own key, use the models you want:** Anthropic (Claude), OpenAI (GPT), OpenRouter, xAI (Grok), Groq, Mistral, DeepSeek, Together — plus a **Custom** slot for any OpenAI-compatible endpoint (local servers included).
- One normalized interface behind the Composer: a fan-out runs on `ollama:<local>` today and `anthropic:claude-sonnet-4-5` or `openai:gpt-5` tomorrow — same budgets, same gates, same journal. Calls are the user's spend on their own account.
- **Key handling:** keys are the user's own, saved per provider in the app config; no read API ever returns key material (only hasKey + last 4); a missing key fails BEFORE any network call with a plain reason; a provider error surfaces with its HTTP status.
- Proof so far: 7/7 tests with a mocked transport (per-provider request shapes, key privacy, NO_KEY pre-flight, error mapping). Live paid calls are Kevin's to smoke with his own keys.

### Wiring (no design changes)
New API routes only, in `main.cjs`: `POST /api/runs/compose` · `POST /api/runs` · `GET /api/runs/board?planId=` · `GET|POST /api/scores`. Runs, journals, sandboxes and Scores live under the app's userData folder (`orchestra-runs\`). Version bumped 0.7.0 → 0.7.1. **UI, art, name, layout: untouched** — per Kevin's rule, nothing about the original design changes unless it's an obvious upgrade.

---

## PART 2 — THE WHOLE COMPARISON: 0.7.0 vs 0.7.1

| Axis | 0.7.0 (current release) | 0.7.1 (this update) |
|---|---|---|
| How jobs run | One job, worked start-to-finish by the team, items one at a time | Composer routes first: single / **fan-out in parallel** / batch script |
| Biggest practical job | One task | **One instruction → a 50-item job** |
| Agents at once | Hand-offs, effectively serial | **10–12+ agents simultaneously**, each in its own sandbox (test-proven) |
| Speed on a 12-item list job | 12 × one item's time | ~1 × one item's time at the engine level (pattern proof 24.0s → 2.0s; real-model number comes from the Windows drill) |
| Budgets | None in code — trust the prompt | **Enforced in code:** cap = estimate +10%; exhaustion pauses |
| If a run stops | Restart from zero, work lost | **Journal resume: zero finished items re-run, zero work lost** |
| If one item fails | Can sink or silently vanish | COLLECT: run continues, failure banked with an error code |
| Big plans | Run on trust | **>20 calls refuse to start** without approval for that exact plan |
| Agent results | Free-form text | **One schema for everybody;** malformed = FAILED (SCHEMA); ghost artifacts rejected (ARTIFACT) |
| Sandbox safety | Convention | **Enforced + escape-tested** (`../` cannot get out) |
| Agent visibility | Watchable windows | Windows + **Run Board data**: route, budget vs cap, per-item status |
| Agent states | Working, or not obviously anything | **WORKING / BLOCKED / DONE / IDLE** on every agent, filterable |
| Agent needs help | Sits silent until you notice | **BLOCKED + its question** in a needs-you queue, run flagged NEEDS-INPUT, notification fired |
| Repeating a good job | Re-brief from scratch, every time | **Save as a Score:** one-action re-run or scheduled |
| Extending the app | Rebuild the app | **Plugins (Phase 1):** paste a GitHub link, install a data pack — skills, Scores, agent templates, personas |
| Receipts | The chat scroll | **A journal per run:** every start, result, budget event — the run receipt |
| Voice | 0.7.0 voice stack | Unchanged (expansion still held for the Windows mic/WSL2/SPACE proof) |
| Design | The approved look | **Identical** — deliberately untouched |
| Models | Ollama local + OpenRouter | **+ direct providers with your own keys:** Anthropic, OpenAI, xAI, Groq, Mistral, DeepSeek, Together, any OpenAI-compatible endpoint — still local-first by default |

**Ratings (blunt, same scale as before):**

| | 0.7.0 | 0.7.1 |
|---|---|---|
| Throughput | 3/10 | 9/10 |
| Job scale | 3/10 | 9/10 |
| Reliability | 4/10 | 9/10 |
| Control & safety | 6/10 | 9/10 |
| Repeatability | 2/10 | 8/10 |
| Oversight | 7/10 | 8/10 |
| Design | 8/10 | 8/10 (unchanged) |
| Proven in the real world | 7/10 — shipped | 5/10 — until the Windows drills land |
| **Overall** | **6.5/10** | **8.5/10 as an engine; 7/10 all-in today** (idea 9 · build 8 · proof 5 · audience 2) |

---

## PART 3 — THE 3X BAR & THE EVIDENCE

Kevin's bar: **at least 3x better than 0.7.0, proven — not claimed.** "3x" is not used publicly until receipts exist for speed, scale, and zero-loss resume at minimum.

| Drill | Bar | Evidence so far |
|---|---|---|
| Speed — same 12-item job, serial vs fan-out, timed | Fan-out ≤ ⅓ the time | Engine: 12×300ms items in ~0.3s (12 concurrent). Pattern proof: 24.0s → 2.0s. **Real-model timing: Windows drill, pending** |
| Scale — one instruction, 50 items | Completes end-to-end | Routing + gate logic tested at 25 items; **50-item live run: Windows drill, pending** |
| Parallelism | ≥10 agents at once | **Proven in tests** (concurrency counter ≥10) |
| Zero-loss resume | 0 finished items re-run | **Proven in tests** (budget pause at 5, resume, executor calls total exactly 12) |
| Gate | >20-call plan runs 0 calls unapproved | **Proven in tests** |
| Sandbox escape | `../` gets out 0 times | **Proven in tests** (fan-out and batch) |
| Fresh re-run | Same job submitted twice executes twice | **Proven in tests** (archived journal, call counts) |
| Score schedule | Fires on the right day/time only | **Proven in tests** (Mon 08:00 fires, Tue 08:00 doesn't) |

Test totals: **44/44 new tests pass** (composer, fan-out runner, scores, run-board states, gap-fixes, plugins, model providers) and **72/72 across every headless suite including the existing ones** (voice wiring, voice control, job-runner, knowledge, ollama, head-click). One pre-existing failure in `npm test` (a chat-layout assertion, 120 ≠ 240) exists in untouched 0.7.0 too — not from this update, flagged in TESTING-071.md.

---

## PART 4 — WHY THIS ONE LASTS (the "don't update for a while" case)

This release was deliberately built as infrastructure, not features-of-the-month:

1. **The contracts are the platform.** Routing, the results schema, budgets, and the journal are now fixed points. Future capabilities (Council Mode, a real coding Builder, MCP tools) plug into the Composer and the schema instead of requiring a rewrite — the same way the Herdr agent-states upgrade landed *inside* this build in an afternoon without touching the design.
2. **Everything leaves a receipt.** Journals per run mean any future version can replay, audit, and score past work. Data compounds; opinions don't.
3. **Scores make it sticky without new code.** Every job a user proves once becomes a reusable asset. The library of Scores grows with use, not with releases.
4. **The gates are load-bearing.** Budgets, approvals, sandbox enforcement, and artifact verification are the parts competitors skip — and the parts that let a user trust bigger jobs over time.
5. **Nothing fashionable is load-bearing.** No dependency on one model, one provider, or one UI trend: Ollama local or OpenRouter today, anything with the same call shape tomorrow.

What a future update would add *on top of* this spec, without changing it: the Run Board **screen** rendering this data layer in the Astryx kit · Council Mode (0.8) · voice expansion after the Windows proof · Microsoft Store packaging.

## PART 5 — DELIBERATELY NOT IN 0.7.1 (locked, with homes)
- **Council Mode** (the Desk Framework inside the app — scored debate, consensus bar, decision scoring): headlines **0.8**; spec seed = The Desk Framework document.
- **Voice expansion:** held until Kevin's live Windows run proves mic + WSL2 + SPACE on 0.7.0.
- **Microsoft Store / MSIX + Azure signing:** separate track, waiting on Kevin's Partner Center steps.
- **Rebrand / Jarvis anything:** rejected permanently. Bundling Hermes: no. New desktop-control permissions: no. Battle Court: stays separate.

## PART 6 — WHAT'S LEFT BEFORE THIS IS "RELEASED" (not just built)
1. Kevin's Windows run of the test build: app opens, GUI behaves, design identical.
2. The four drills in TESTING-071.md on real models (speed, scale, resume, gate) — receipts recorded.
3. Package the installers from this tree (x64 + ARM64), mirror to GitHub as the 0.7.1 release, point getrobotorchestra.com at it (the site already counts downloads via GitHub since the 2026-11-10 fix).
4. Announce from the Page post that's already live ("0.7.1 coming soon") — the receipts decide what the announcement may claim.

_Files: build tree `~/workspace/robot-orchestra-071-build/` · test zip `robot-orchestra-0.7.1-test-build.zip` · outline `robot-orchestra-0.7.1-update-outline-2026-11-10.md` · builder prompt `robot-orchestra-0.7.1-update-prompt-2026-11-10.md` · this spec._
