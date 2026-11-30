"use strict";
/**
 * Robot Orchestra — click-to-listen / click-to-hear for the floating head.
 *
 * User request, verbatim in spirit: "click the head, the robot head, for
 * him to start listening" — plus click-to-hear a spoken reply.
 *
 * This is PURE logic, no mic, no network, no new voice stack. It reuses
 * the existing voice system:
 *  - enabling: voice-wiring setVoiceEnabled / POST /api/voice/enable
 *  - listening: voice-mic-loop start/stop, fed by Moonshine/Piper on
 *    127.0.0.1:8766 or by browser SpeechRecognition in the UI
 *  - speaking: voice-mic-loop speak / browser speechSynthesis (local)
 *  - jobs and the approval gate: voice-wiring.cjs, untouched here.
 *    Clicking the head NEVER runs, re-runs, or approves a job.
 *
 * Click semantics (documented here, because one button does two jobs):
 *  1. Head is idle, no unheard reply pending
 *     -> FIRST click: enables voice AND starts listening.
 *        Head state: idle -> listening (lights / equaliser state in
 *        RobotHead terms). This click IS the consent — the mic is
 *        never started on launch, only by this click.
 *  2. Head is listening
 *     -> SECOND click: stops listening. Head state: listening -> idle.
 *        Voice stays enabled, so a third click starts listening again
 *        without re-enabling. Use the panel's Disable voice button to
 *        turn voice fully off.
 *  3. Head is idle AND an unheard spoken reply is pending
 *     (setSpokenReply was just called by a job result / speak-back)
 *     -> click REPLAYS that reply via onSpeak / TTS, head state:
 *        idle -> speaking, and the pending flag clears. The NEXT click
 *        then starts listening (rule 1). Replay never calls
 *        onTranscript / handleCommand, so it never re-runs a job and
 *        never answers a pending approval.
 *  4. Explicit hear(): replays the last spoken reply at any time,
 *     whether or not a click triggered it, under the same no-rerun rule.
 *     With no stored reply it returns { ok: false }, it does not speak
 *     an invented message.
 *
 * Head-state mapping (RobotHead states, already used by voice-control):
 *  idle = resting, listening = head cocked / equaliser, speaking = mouth
 *  moving with words. Lights / mouth are driven by the UI from this
 *  state; this module only reports the state, it does not draw.
 *
 * Loopback / identity rules, inherited, not re-argued here:
 *  - Loopback only: this module takes no endpoint at all, so it cannot
 *    point STT/TTS anywhere new. The mic loop it wires to already
 *    rejects non-loopback endpoints.
 *  - Orchestra identity, NOT Jarvis. Approval gate always lives in
 *    voice-wiring.cjs; this module cannot bypass it.
 */

function createHeadClick(options) {
  const opts = options || {};
  let enabled = false;
  let listening = false;
  let headState = "idle";
  let lastSpoken = null;
  let hearPending = false;
  let replayCount = 0;

  function emit(state) {
    headState = state;
    if (typeof opts.onHeadState === "function") opts.onHeadState(headState);
    return headState;
  }
  function startListening() {
    if (typeof opts.onListenStart === "function") opts.onListenStart();
    listening = true;
    return emit("listening");
  }
  function stopListening() {
    if (typeof opts.onListenStop === "function") opts.onListenStop();
    listening = false;
    return emit("idle");
  }

  // A job result / speak-back hands the head a reply to be heard.
  // This does NOT start listening and does NOT run a job.
  function setSpokenReply(text) {
    const msg = String(text || "").trim();
    if (!msg) return { ok: false, error: "Nothing to speak." };
    lastSpoken = msg;
    hearPending = true;
    // Do not yank the head out of listening mid-command; the pending
    // flag is what the next idle click uses.
    if (!listening) emit("speaking");
    return { ok: true, text: msg, hearPending: true, headState };
  }

  // Explicit replay: speak the stored reply again, no job, no approval
  // answer, no transcript. Safe to call from a "Hear again" button too.
  function hear() {
    if (!lastSpoken) return { ok: false, error: "No spoken reply to hear yet.", headState };
    replayCount += 1;
    hearPending = false;
    if (typeof opts.onSpeak === "function") {
      try { opts.onSpeak(lastSpoken); } catch { /* text is still stored */ }
    }
    emit("speaking");
    return { ok: true, action: "replayed-reply", text: lastSpoken, replayCount, headState };
  }

  function click() {
    // Rule 2: listening -> stop. This always wins, so a click can
    // never accidentally replay while the mic is live.
    if (listening) {
      stopListening();
      return { ok: true, action: "stopped-listening", enabled, listening: false, headState };
    }
    // Rule 3: idle + unheard reply -> replay it, do not start listening.
    if (hearPending && lastSpoken) {
      const replayed = hear();
      return { ok: true, action: "replayed-reply", text: replayed.text, replayCount, enabled, listening: false, headState };
    }
    // Rule 1: idle, nothing pending -> enable (first click) + listen.
    if (!enabled) {
      enabled = true;
      if (typeof opts.onEnable === "function") opts.onEnable(true);
    }
    startListening();
    return { ok: true, action: "started-listening", enabled, listening: true, headState };
  }

  function disable() {
    enabled = false;
    listening = false;
    hearPending = false;
    if (typeof opts.onEnable === "function") opts.onEnable(false);
    if (typeof opts.onListenStop === "function") opts.onListenStop();
    emit("idle");
    return { ok: true, enabled: false, listening: false, headState };
  }

  return {
    click, hear, setSpokenReply, disable,
    get enabled() { return enabled; },
    get listening() { return listening; },
    get headState() { return headState; },
    get lastSpoken() { return lastSpoken; },
    get hearPending() { return hearPending; },
    get replayCount() { return replayCount; },
  };
}

// Convenience wiring onto the existing mic loop, no new stack:
// head clicks drive loop.enable()/start()/stop(), hear() drives
// loop.speak(lastSpoken). The loop still enforces loopback-only
// endpoints and never auto-starts.
function createHeadClickForMicLoop(loop, options) {
  if (!loop) throw new Error("createHeadClickForMicLoop needs a mic loop.");
  return createHeadClick({
    onEnable: (v) => { if (v) loop.enable(); else loop.disable(); },
    onListenStart: () => loop.start(),
    onListenStop: () => loop.stop(),
    onSpeak: (text) => loop.speak(text),
    onHeadState: options && options.onHeadState,
  });
}

module.exports = { createHeadClick, createHeadClickForMicLoop };
