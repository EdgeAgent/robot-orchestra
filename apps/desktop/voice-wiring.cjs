"use strict";
/**
 * Robot Orchestra — voice wiring, v1.
 *
 * This is the bridge between voice-control.cjs (pure logic) and
 * main.cjs (Electron). It is the part Kevin asked to be "wired into main":
 * a spoken command now actually routes, creates a screen, or pauses for
 * approval — it does not just get logged.
 *
 * What it does:
 *  - Wake word -> head goes to `listening`, then `thinking` on a confirmed
 *    transcript, then `speaking` when it answers.
 *  - "Agent N, <job>" / "Show Agent N" / "Stop Agent N" / "Stop everything"
 *    are handled, not echoed.
 *  - Risky jobs (send / ship / pay / delete) stop at a pending approval.
 *    The head speaks the exact job back and waits for a voice "yes" or
 *    "no". Nothing risky runs on a misheard command.
 *  - Every routed job gets its own agent screen, so it can be watched live
 *    and stopped without touching other agents.
 *
 * What it does NOT do (yet, honestly):
 *  - It does not capture the mic itself. main.cjs must feed it transcripts
 *    from a local STT server (Moonshine / Faster-Whisper on loopback).
 *    Until that server runs, use the HTTP endpoints / IPC below with typed
 *    commands, or the existing Hugging Face Talk button.
 *  - Sandbox: when a sandbox host is injected (main.cjs on Windows, or
 *    a test host), a voice job actually starts that agent's sandbox and
 *    the screen gets its loopback noVNC liveViewUrl. If the host reports
 *    failed / waiting-for-host, the screen pauses — it never runs blind.
 *    Without an injected host (old tests, headless runs) screens behave
 *    exactly as before, so no existing test is broken by this wiring.
 *  - It does not call Hermes / Ollama directly. It routes and records;
 *    main.cjs's existing /api/companion/chat and /api/orchestra/tasks
 *    routes stay the model path, so no new model call is invented here.
 *  - V2: main.cjs may inject opts.onDelegate. A gate-passed job is then
 *    handed to main's real execution path (Composer + runners); the
 *    delegate reports back through the screen log and say(). The gate
 *    still lives here and still runs first — delegation never
 *    bypasses it.
 *
 * Testable without Electron: pass a fake onHeadState / onMessage and run
 * test/voice-wiring.test.cjs with node --test.
 */
const {
  configWith,
  containsWakeWord,
  routeCommand,
  isScreenCommand,
  needsApproval,
  headStateFor,
  confirmPrompt,
} = require("./voice-control.cjs");
const {
  createScreens,
  createScreen,
  getScreen,
  logToScreen,
  pauseScreen,
  stopScreen,
  resumeScreen,
  stopAllScreens,
  setScreenLiveView,
  setScreenTakeover,
  listScreens,
  summaryForVoice,
} = require("./agent-screens.cjs");
const { createSandboxHost } = require("./sandbox-host.cjs");

function createVoiceWiring(options) {
  const opts = options || {};
  const config = configWith(opts.config);
  const screens = createScreens();
  let headState = "idle";
  let voiceEnabled = false;
  let pendingApproval = null; // { job, agentId, command }
  let lastTranscript = null;
  // Sandbox host: injected by main.cjs on Windows. In tests, pass
  // opts.sandboxHost (a createSandboxHost() instance or a fake with
  // start/stop). When absent, no sandbox is launched.
  const sandboxHost = opts.sandboxHost || null;

  function startSandboxFor(agentId, job) {
    if (!sandboxHost || !/^agent-\d+$/.test(String(agentId))) return null;
    let sandbox = null;
    try { sandbox = sandboxHost.start(agentId, job); } catch { sandbox = null; }
    if (!sandbox) return null;
    if (sandbox.status === "running" && sandbox.liveViewUrl) {
      setScreenLiveView(screens, agentId, sandbox.liveViewUrl);
      logToScreen(screens, agentId, `Sandbox live: ${sandbox.liveViewUrl}`);
      return sandbox;
    }
    // Host could not produce a stream: pause, do not run blind.
    pauseScreen(screens, agentId);
    logToScreen(screens, agentId, `Sandbox stream not ready (${sandbox.status}); agent paused.`);
    return sandbox;
  }
  function stopSandboxFor(agentId) {
    if (!sandboxHost) return;
    try { if (typeof sandboxHost.stop === "function") sandboxHost.stop(agentId); } catch {}
  }

  function emitHead(event) {
    headState = headStateFor(event);
    if (typeof opts.onHeadState === "function") opts.onHeadState(headState, event);
    return headState;
  }
  function say(text) {
    if (typeof opts.onMessage === "function") opts.onMessage(String(text || ""));
  }
  // V2 delegation hook: when main.cjs injects opts.onDelegate, a job
  // that has passed the approval gate is handed to the real execution
  // path (the Composer + runners in main.cjs) instead of only being
  // recorded on a screen. The delegate reports progress through the
  // screen log and say() — the same channels this module already uses.
  // Without an injected delegate, behavior is exactly the v1 wiring.
  function fireDelegate(agentId, agentName, job, command) {
    if (typeof opts.onDelegate !== "function") return;
    try {
      const p = opts.onDelegate({
        agentId,
        agentName,
        job,
        command,
        say,
        log: (line) => logToScreen(screens, agentId, line),
        head: (event) => emitHead(event),
      });
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch { /* a delegate failure must never break command handling */ }
  }
  // AUDIT FIX: screen commands must resolve role names, not just numbers.
  // Before this fix, "Show Outreach" / "Stop Research" failed because
  // screens are stored as agent-1 / agent-2, not as "outreach" / "research".
  function resolveAgentId(target) {
    const t = String(target || "").toLowerCase().trim();
    if (t.startsWith("agent-")) return t;
    if (t.startsWith("agent ")) return t.replace("agent ", "agent-");
    for (const agent of config.agents) {
      if (agent.names.map((n) => n.toLowerCase()).includes(t)) return agent.id;
    }
    return t;
  }

  function wake(transcript) {
    if (!containsWakeWord(transcript, config.wakeWord)) return { woke: false, headState };
    lastTranscript = String(transcript || "");
    emitHead("wake");
    return { woke: true, headState };
  }

  function handleCommand(rawCommand) {
    const command = String(rawCommand || "").trim().slice(0, 12000);
    if (!command) return { ok: false, error: "No command given.", headState };
    lastTranscript = command;

    // Answer a pending approval first — "yes" / "no" must never be routed
    // as a new job.
    if (pendingApproval) {
      const low = command.toLowerCase().trim();
      if (low === "yes" || low === "confirm" || low === "yes do it") {
        const approved = pendingApproval;
        pendingApproval = null;
        const screen = createScreen(screens, approved.agentId, approved.job);
        startSandboxFor(approved.agentId, approved.job);
        logToScreen(screens, approved.agentId, `Approved by voice: ${approved.job}`);
        emitHead("agent-working");
        say(`Approved. ${approved.agentId} is now working on: ${approved.job}`);
        fireDelegate(approved.agentId, approved.agentId, approved.job, approved.command);
        return { ok: true, approved: true, screen: listScreens(screens).find((s) => s.id === approved.agentId), headState };
      }
      if (low === "no" || low === "cancel" || low === "stop") {
        const dropped = pendingApproval;
        pendingApproval = null;
        emitHead("idle");
        say(`Cancelled. I will not ${dropped.job}.`);
        return { ok: true, approved: false, cancelled: true, headState };
      }
      emitHead("blocked-needs-approval");
      return { ok: false, needsApproval: true, prompt: confirmPrompt(pendingApproval.job), headState };
    }

    const screenCmd = isScreenCommand(command);
    if (screenCmd) {
      if (screenCmd.type === "show-all") {
        emitHead("speaking");
        say(summaryForVoice(screens));
        return { ok: true, action: "show-all", screens: listScreens(screens), headState };
      }
      if (screenCmd.type === "takeover") {
        const target = resolveAgentId(screenCmd.target);
        const screen = getScreen(screens, target);
        emitHead("speaking");
        if (!screen) { say(`No screen for ${screenCmd.target} yet.`); return { ok: false, error: `No screen for ${screenCmd.target}.`, headState }; }
        setScreenTakeover(screens, target);
        logToScreen(screens, target, "Voice takeover: Kevin has control of this screen.");
        say(`You have control of ${screen.id}. Say show, pause, or stop when you are done.`);
        return { ok: true, action: "takeover", screen: listScreens(screens).find((s) => s.id === target), headState };
      }
      if (screenCmd.type === "show") {
        const target = resolveAgentId(screenCmd.target);
        const screen = getScreen(screens, target);
        emitHead("speaking");
        if (!screen) { say(`No screen for ${screenCmd.target} yet.`); return { ok: false, error: `No screen for ${screenCmd.target}.`, headState }; }
        say(`${screen.id} is ${screen.status} on ${screen.job || "no job"}.`);
        return { ok: true, action: "show", screen: listScreens(screens).find((s) => s.id === screen.id), headState };
      }
      if (screenCmd.type === "pause") {
        const target = resolveAgentId(screenCmd.target);
        const screen = pauseScreen(screens, target);
        emitHead("idle");
        if (!screen) return { ok: false, error: `No screen for ${screenCmd.target}.`, headState };
        say(`${screen.id} paused.`);
        return { ok: true, action: "pause", screen: listScreens(screens).find((s) => s.id === target), headState };
      }
      if (screenCmd.type === "stop") {
        if (screenCmd.target === "everything") {
          stopAllScreens(screens);
          if (sandboxHost && typeof sandboxHost.stopAll === "function") { try { sandboxHost.stopAll(); } catch {} }
          emitHead("stop");
          say("All agents stopped.");
          return { ok: true, action: "stop-all", screens: listScreens(screens), headState };
        }
        const target = resolveAgentId(screenCmd.target);
        const screen = stopScreen(screens, target);
        stopSandboxFor(target);
        emitHead("stop");
        if (!screen) return { ok: false, error: `No screen for ${screenCmd.target}.`, headState };
        say(`${screen.id} stopped.`);
        return { ok: true, action: "stop", screen: listScreens(screens).find((s) => s.id === target), headState };
      }
      if (screenCmd.type === "continue") {
        // Resume the first paused screen, if any.
        const paused = listScreens(screens).find((s) => s.status === "paused");
        if (!paused) { say("Nothing is paused."); return { ok: false, error: "Nothing is paused.", headState }; }
        resumeScreen(screens, paused.id);
        emitHead("agent-working");
        say(`${paused.id} continuing.`);
        return { ok: true, action: "continue", screen: listScreens(screens).find((s) => s.id === paused.id), headState };
      }
    }

    const routed = routeCommand(command, config);
    emitHead("transcript-confirmed");
    if (needsApproval(routed.job)) {
      pendingApproval = { job: routed.job, agentId: routed.agentId, command };
      emitHead("blocked-needs-approval");
      const prompt = `That would ${routed.job} — say yes to approve, or no to cancel.`;
      say(prompt);
      return { ok: false, needsApproval: true, prompt, routed, headState };
    }

    const screen = createScreen(screens, routed.agentId, routed.job);
    const sandbox = startSandboxFor(routed.agentId, routed.job);
    if (sandbox && sandbox.status !== "running") {
      emitHead("idle");
      say(`${routed.agentId} paused — its sandbox stream is not ready yet.`);
      return { ok: false, error: "Sandbox stream not ready; agent paused.", routed, screen: listScreens(screens).find((s) => s.id === screen.id), headState };
    }
    logToScreen(screens, routed.agentId, `Voice job: ${routed.job}`);
    emitHead("agent-working");
    say(`${routed.agentId} is working on: ${routed.job}`);
    fireDelegate(routed.agentId, routed.agentName, routed.job, command);
    return { ok: true, routed, screen: listScreens(screens).find((s) => s.id === screen.id), headState };
  }

  return {
    config,
    screens,
    wake,
    handleCommand,
    get headState() { return headState; },
    get voiceEnabled() { return voiceEnabled; },
    setVoiceEnabled(v) { voiceEnabled = Boolean(v); return voiceEnabled; },
    setWakeWord(word) { config.wakeWord = String(word || config.wakeWord); return config.wakeWord; },
    get pendingApproval() { return pendingApproval; },
    get lastTranscript() { return lastTranscript; },
    listScreens: () => listScreens(screens),
    summaryForVoice: () => summaryForVoice(screens),
  };
}

module.exports = { createVoiceWiring };
