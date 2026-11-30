# Robot Orchestra 0.7.1 — Update Outline
_Built 2026-11-10. This is the working outline. The full builder prompt already exists beside it: `robot-orchestra-0.7.1-update-prompt-2026-11-10.md`._

## The one-liner
**0.7.0 gave Roboto a team. 0.7.1 teaches the team to take big jobs** — one instruction in, the work routed, split, budgeted, watched, and reported back as one clean result.

## THE 3X BAR (Kevin, 2026-11-10: "three times better than the one we got now" — defined so it can be proven, not just claimed)
"Better" gets measured on five axes, each against the shipped 0.7.0, each proven by a drill receipt:

| Axis | 0.7.0 (now) | 0.7.1 bar (≥3x) | Proven by |
|---|---|---|---|
| **Speed on list jobs** | Items worked one after another | Same 12-item job finishes in ≤⅓ the wall-clock time via fan-out | Timed drill, both ways, same job |
| **Job scale** | One job = one task | One instruction runs a 50-item job end-to-end | 50-item fan-out drill |
| **Parallel work** | Hand-offs between agents, effectively serial | ≥10 agents working simultaneously, each in its own sandbox | Fan-out drill screen + journal |
| **Work lost on interruption** | A stopped/killed run restarts from zero | Resume loses **zero** completed items (journal replay, no re-runs) | Budget + resume drills |
| **Cost of repeating a proven job** | Full re-brief, full setup, every time | One action — run the saved Score (or it runs on schedule) | Score save + re-run drill |

**Ship rule:** 0.7.1 is not called "3x better" anywhere public until the receipts exist for speed, scale, and zero-loss resume at minimum. If an axis misses, the release notes say what it actually hit — the number is earned or it isn't used.

## Starting point (shipped, do not regress)
- v0.7.0 Preview is the current free release (Windows x64 + ARM64, GitHub + getrobotorchestra.com)
- Roboto (lead) → Scout / Builder / Reviewer in their own watchable windows; pause / takeover
- Approval gate on anything that ships; local-first (Ollama direct, OpenRouter direct, Hermes optional — never bundled)
- Real modules the update builds on: `brain-state.cjs` (Roboto decides) · `job-runner.cjs` (execution) · `agent-screens.cjs` · `sandbox-host.cjs`

## The update — 4 blocks

### 1. THE COMPOSER (new layer: `composer.cjs`, between brain and runner)
- [ ] **Route decision first, every job:** SINGLE agent / FAN-OUT / BATCH script
  - Fan-out at 5+ items, mandatory at 10+; same deterministic op on many inputs = one batch script, never one agent per input
- [ ] **Decomposition contract:** one agent per item; briefs ≤120 characters become the agent-screen titles, verbatim; Roboto orchestrates only — he doesn't do the items himself
- [ ] **Structured-results contract:** every agent returns the same schema — item / status / summary / evidence / artifacts / error{code, message}. A result that doesn't fit = FAILED with code SCHEMA. Roboto may only claim an artifact after verifying the file actually exists

### 2. THE RUNNER (enforcement lives in `job-runner.cjs`, not in prompts)
- [ ] **Budgets enforced in code:** effective cap = requested +10%; per-run wall-clock cap; per-agent timeout; budget settings editable
- [ ] **Exhaustion PAUSES the run** — resume replays the journal, no item ever re-runs
- [ ] **Failure policy: COLLECT by default** — one item fails, the run continues, the failure is banked in the results
- [ ] **Confirmation gate:** any plan with an effective budget over 20 agent calls stops for a fresh approval on the exact plan; mid-run budget raises re-gate at the new total; send / ship / pay / delete-class actions always gate
- [ ] **Sandbox boundary ENFORCED:** shared / isolated modes, deterministic collision-free output paths, and a real `../` escape test that must fail closed (the Battle Court lesson)

### 3. THE RUN BOARD (the user-visible screen)
- [ ] One board per run: **route · budget used vs. cap · failure policy · run state**
- [ ] **Agent states (adopted from Herdr, Kevin's call 2026-11-10):** every agent is always in exactly one visible state — WORKING / BLOCKED / DONE / IDLE — and the board can filter by state. An agent that needs input returns BLOCKED with its question; the board raises it in a **"needs you" queue** and fires a notification on **finish / blocked / question**. A blocked item re-runs on resume once the human answers; finished items never re-run. (Built into the test build's engine 2026-11-10: composer schema, runner NEEDS-INPUT status, run-board needsYou + notifications; screen rendering follows the same states.)
- [ ] **Detach/resume as a headline behaviour:** close the app mid-run, reopen, the run is there and resumable from its journal — proven in the resume drill
- [ ] Agent screens in a grid — brief = title, live status per agent
- [ ] The results journal underneath: every item, its status, summary, and evidence
- [ ] Pause / Take over on the board — and pausing must never corrupt the journal or the budget count
- [ ] Build rule (Kevin, 2026-11-10): the main dashboard stays hand-crafted; Builder builds new screens like this one with the Astryx UI kit, Roboto heads stay the face of the app

### 4. THE +1 SLOT — FILLED: REUSABLE SCORES (Kevin approved 2026-11-10)
- [ ] **Save an approved run as a named Score:** the job, parameterised — re-runnable in one action, or on a schedule
- [ ] **The moment:** when a fan-out finishes and the user approves the result, Roboto offers "Run this every Monday at 8:00?" — saving is one tap
- [ ] Scheduled runs still respect every gate: budgets, sandbox, and the >20-call approval rule (a schedule is not a blank cheque)
- **How it got the slot:** scored head-to-head against Council Mode (Desk Framework in-app) — Scores 45/60, Council Mode 38/60 (won on build cost + retention, lost on originality). **Council Mode headlines 0.8** with the Desk Framework doc as its spec seed. Kevin confirmed the full package 2026-11-10 ("That all sounds good")

### 5. PLUGINS — PHASE 1 (added at Kevin's direction 2026-11-11: "I kind of wanted it in a 7.1")
- [ ] **Install from a GitHub link or a folder:** a package with `robot-orchestra.plugin.json` at its root installs — no manifest, no install
- [ ] **Phase 1 = data packs only:** Skills packs, Scores packs, agent templates, Council personas register on install; Scores land in the Score store
- [ ] **Code plugins refused in 0.7.1** (Tier 2 arrives in 0.8 behind the full gate); plugins NEVER get desktop permissions; every install is journaled with source + commit + manifest hash; uninstall removes exactly what the plugin registered
- Spec: `robot-orchestra-plugins-spec-2026-11-11.md` · Built: `plugins.cjs` + `/api/plugins` routes · Tested: 5/5 incl. live GitHub clone smoke

### 6. PAID & DIRECT MODEL PROVIDERS (added at Kevin's direction 2026-11-11)
- [ ] **Bring-your-own-key providers:** Anthropic, OpenAI, OpenRouter, xAI, Groq, Mistral, DeepSeek, Together + a Custom OpenAI-compatible slot — one normalized chat interface behind the Composer (`models.cjs`)
- [ ] Fan-out model choice becomes `<provider>:<model>`; keys never returned by read APIs (hasKey + last4 only); missing key fails before any network call
- Built + tested: 7/7 with mocked transport (no live paid calls — Kevin smokes with his own keys)

## Build order
1. Reconcile the tree against the shipped 0.7.0 release state; set version 0.7.1 (the local tree still reads 0.6.0 — fix that first, regress nothing)
2. `composer.cjs` — route decision + decomposition + results schema
3. Runner enforcement — budgets, journal, pause/resume, gate, sandbox test
4. Run Board UI on top of the real contracts (not before — the board displays the runner's truth)
5. The +1 slot, if Kevin picks one
6. Acceptance drills (below) on Windows, with receipts

## Done = six drills, real run receipts (docs are not evidence)
1. **Fan-out drill** — a 12-item job routes FAN-OUT, 12 screens, 12 structured results
2. **Failure drill** — one agent returns a broken result → SCHEMA failure banked, run completes
3. **Budget drill** — budget exhausts mid-run → run pauses; resume finishes without re-running any item
4. **Gate drill** — a 25-call plan stops for approval before a single agent fires
5. **Sandbox drill** — an agent tries a `../` escape → blocked, logged, run unharmed
6. **Regression drill** — everything 0.7.0 did still works (team, screens, pause/takeover, approval gate, Ollama route)
_An environment that can't run the app says CANNOT RUN — it never audits the README and calls it a pass._

## Out of scope for 0.7.1 (locked)
- Voice expansion — held until Kevin's live Windows mic + WSL2 + SPACE proof run
- Microsoft Store / MSIX packaging and Azure signing (separate track, waiting on Kevin's portal steps)
- Any rebrand, new head, or name change — and no Jarvis branding, ever
- Bundling Hermes; any new desktop-control permissions
- Battle Court (stays separate)

## Why this shape wins
0.7.0's promise is "a team you can watch." Its limit is one job at a time, run on trust. 0.7.1 removes the limit (fan-out), removes the trust problem (budgets, journal, enforced sandbox, gate), and makes the whole thing visible on one board. That's the upgrade the Facebook "coming soon" post already promised — Composer · Fan-Out Runs · Run Board — so the outline and the announcement match.

## Open decisions for Kevin
- [ ] Pick the +1 headline feature when the research brief lands
- [ ] Hand the built prompt to the builder on his PC (his step) — files/runs come back here for audit against this outline before anything ships
