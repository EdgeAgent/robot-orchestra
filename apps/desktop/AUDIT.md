# Robot Orchestra — voice-control-v1 audit, 2026-10-26

Done to the best ability possible without a live Windows run. This is
the audit, not a promise that the live run will be flawless — the live
risks are named at the end, with exactly what Kevin needs to provide.

## What was audited
- voice-control.cjs, agent-screens.cjs, voice-wiring.cjs, job-runner.cjs,
  sandbox-host.cjs, voice-server.cjs, main.cjs wiring, preload.cjs,
  demo-m1.cjs, setup-wsl2-sandbox.ps1, all tests.

## Bugs found and fixed
1. **Role-name screen commands failed (FIXED).** Screens are stored as
   agent-1 / agent-2, so "Show Outreach" / "Stop Research" / "Pause
   Builder" returned "no screen" before the fix. Added resolveAgentId()
   in voice-wiring.cjs, mapping role names and "Agent N" to agent-N.
   Test added: screen commands work by role name.
2. **Approval "yes"/"no" could be misrouted (CHECKED, OK).** Pending
   approval is answered before routing, so "yes" never becomes a new job.
3. **Mic permissions (CHECKED, OK).** main.cjs allows audio only, app
   origin only, app windows only. No video, no other origin.
4. **Voice endpoints (CHECKED, OK).** Same-origin check at the top of
   the server applies to /api/voice/* too. Mic is never auto-started.
5. **Keys scan (CLEAN).** No hard-coded API keys, secrets, or passwords
   in the new voice code. Scan pattern: sk-*, ghp_*, AKIA*, password=,
   api_key=, client_secret=.

## Situations this code is built to survive
- Misheard risky command: approval gate pauses, head speaks the exact
  job, waits for "yes"/"no". No send/ship/pay/delete on a mishear.
- Free model loops: job guard narrows, retries once, escalates to Kevin.
- One agent crashes / stops: other screens keep running, stop is per-screen.
- Sandbox stream dies: agent pauses, does not run blind.
- Wake word collision: wake word is config, change one line, no retraining.
- Wrong branch: main is untouched. If voice branch breaks, main still runs.

## Live risks I cannot eliminate from here — need Kevin's PC to prove
1. **SPACE in WSL2 vs Hyper-V.** SPACE needs Linux + KVM. WSL2 may not
   provide KVM. If SPACE fails in WSL2, fallback is a Hyper-V Ubuntu VM
   with KVM, or Daytona. This is the biggest live unknown.
2. **SPACE's real CLI flags.** The WSL2 launch command in sandbox-host.cjs
   uses a plausible `space-agent start` form. If SPACE's actual CLI differs,
   that command must be corrected on the PC — it is one line, in one file.
3. **STT/TTS binaries.** Moonshine / Faster-Whisper and Piper must be
   installed and running on 127.0.0.1:8765 on his PC. This repo provides
   config + health logic, not the binaries themselves.
4. **Mic + Windows permissions.** Electron allows audio only, but Windows
   itself must grant the app mic access, and the mic must actually hear him.
5. **Free-model tool calling.** Guard limits damage, but a weak free model
   may still fail a multi-step job and escalate. That is expected, not a bug.

## What Pip needs from Kevin for the live run
1. His Windows PC, repo checked out on branch voice-control-v1.
2. Run apps/desktop/scripts/setup-wsl2-sandbox.ps1 as Administrator.
3. Install Moonshine (or Faster-Whisper) + Piper in WSL2, start them on
   127.0.0.1:8765. Tell Pip if that port is already in use.
4. Wake word choice: default is "robot" — tell Pip if he wants a different word.
5. A live test window: talk to the head, try "Outreach, draft outreach
   for London plumbers", "Show Outreach", "Stop Research", and a risky
   one like "send the batch" (expect it to pause and ask). Tell Pip what
   the head actually said and what each screen actually showed.
6. Tell Pip whether SPACE starts in WSL2, or errors — paste the error
   exactly. That decides WSL2 vs Hyper-V.
7. No passwords, keys, or tokens in chat, ever. None are needed for this run.


## Addendum — 2026-10-29 voice + split-screen polish (local only, NOT pushed)
1. **Wiring -> sandbox host (FIXED).** `voice-wiring.cjs` now accepts `opts.sandboxHost`; `main.cjs` injects a real `createSandboxHost` with Node spawn. A voice job starts its sandbox and the screen gets its loopback noVNC `liveViewUrl`; a failed / waiting host pauses that screen instead of running blind. Stopping a screen also stops its sandbox. Test: `test/voice-sandbox-mic.test.cjs`.
2. **Port collision (FIXED).** Moonshine/Piper voice server moved to `127.0.0.1:8766` (`voice-server.cjs`, `voice-control.cjs`, `voice-deps-check.cjs`). Hugging Face realtime keeps `ws://127.0.0.1:8765/v1/realtime`. Old AUDIT text and any doc still saying 8765 for Moonshine/Piper is stale — 8766 is correct for Moonshine/Piper.
3. **Mic loop + UI toggle (ADDED).** `voice-mic-loop.cjs` (pure logic: enable -> start -> feedTranscript -> speak, loopback-only, never auto-starts) and `site/src/VoiceControlPanel.tsx` (visible Enable voice toggle, Listen button, typed-command fallback, speak-back, per-screen Show / Take over / Stop buttons), wired into `site/src/App.tsx` next to the HF panel.
4. **Parsing widened (FIXED).** Name anywhere in the sentence, polite fillers ("please", "show me…"), "Take over Agent N" split-screen control, "scout" alias for Research. Approval-first for send/ship/pay/delete is unchanged.
5. **Names / version reconciled (DOCUMENTED).** Voice roles Outreach/Research/Builder are job roles; Hermes specialists are Scout/Builder/Reviewer, with Reviewer as the gate, not a screen. Package 0.7.0 = in development, unreleased; released installer remains 0.6.0.
6. **Test count (FIXED).** README 19/19 was stale. Voice + related suites: 41/41 on 2026-10-29. `local-api.test.cjs` still 503 headless (site/dist not built) — documented in README, not a voice regression, not hidden.
7. **Still NOT proven live:** real mic -> STT -> Boss -> spoken reply on Windows, real noVNC stream from a WSL2 sandbox, SPACE + KVM in WSL2 (Hyper-V fallback untested), and a real browser agent inside a sandbox (browser-use/Stagehand/Playwright is not yet wired into a sandbox). Those need Kevin's Windows live run — see README live-run step.
8. **Click-to-listen / click-to-hear on the head (ADDED 2026-10-29, local only, NOT pushed).** `apps/desktop/head-click.cjs` (pure logic, no new voice stack): first click enables voice AND starts listening (that click IS the consent, mic never auto-starts on launch), second click stops listening, idle click with an unheard reply replays it via TTS without re-running a job or answering an approval, and `hear()` does the same from a Hear-again button. Wired onto the existing mic loop via `createHeadClickForMicLoop` and into `site/src/VoiceControlPanel.tsx` as a clickable RobotHead (listening/speaking/idle states, Hear reply again button). Test: `test/head-click.test.cjs` (7 tests). UI panel is code-reviewed only, not compiled here (no pnpm/node_modules in this VM).
9. **Right-click scan-to-Brain (ADDED 2026-10-29, local only, NOT pushed).** New `apps/browser-extension/scan-to-brain.mjs` (pure preview/duplicate/confirm logic, no fetch, no listeners, no side effects on import); new extension menu "Scan page to Brain…" in `service-worker.js` (existing "Scan this site" menu untouched); side-panel Brain section in `sidepanel.html`/`sidepanel.js` running the existing crawler in single-page mode (`crawlSite`, maxPages=1, maxDepth=0); desktop endpoints `POST /api/knowledge/scan-page-preview` (never writes) and `POST /api/knowledge/scan-page-confirm` (explicitConsent required, duplicate re-checked, 409 if already in Brain) in `main.cjs`; native-host bridge types `browser-scan-to-brain-preview`/`browser-scan-to-brain-confirm` in `Program.cs`. Tests: `apps/browser-extension/test/scan-to-brain.test.mjs` (7 tests) and `apps/desktop/test/scan-to-brain-desktop.test.cjs` (3 tests). Still needs Kevin's Windows live run: load the unpacked extension in Chrome/Edge, right-click a real page, confirm the preview, and check the Brain library — plus a real browser agent inside a sandbox is still not wired, so "watch it browse live" remains designed, not demonstrated.
