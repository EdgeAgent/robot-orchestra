"use strict";
/**
 * Robot Orchestra — voice mic loop, v1 (pure logic, no mic, no network).
 *
 * What this is: the missing feed between a local STT/TTS server and
 * voice-wiring.cjs. main.cjs / the UI feed it transcripts; it never
 * captures audio itself, and it never auto-starts.
 *
 * Rules, immutable:
 *  - Mic never auto-starts. start() only works after Kevin explicitly
 *    enables voice (UI toggle -> /api/voice/enable, or setVoiceEnabled).
 *  - Loopback only: STT/TTS endpoints must be 127.0.0.1 / localhost.
 *    A non-loopback endpoint is rejected, not warned-and-allowed.
 *  - Speak-back is best-effort: if TTS is unavailable, the text is still
 *    returned to the UI as text — never silently dropped, never faked
 *    as spoken.
 *  - Approval gate lives in voice-wiring.cjs, not here. This loop only
 *    feeds transcripts in and speaks replies out.
 *
 * How it is used on Windows (main.cjs):
 *   const loop = createMicLoop({
 *     onTranscript: (t) => voiceWiring.handleCommand(t),
 *     onSpeak: (t) => <Piper TTS on 127.0.0.1:8766>,
 *     sttEndpoint: "http://127.0.0.1:8766/stt",
 *     ttsEndpoint: "http://127.0.0.1:8766/tts",
 *   });
 *   loop.enable(); loop.start(); // only after Kevin taps the toggle
 *   loop.feedTranscript("Agent 1, do outreach for plumbers");
 *
 * In a browser UI without a local STT server, the same toggle feeds typed
 * commands or Web Speech API transcripts into /api/voice/command, and
 * speechSynthesis speaks replies back locally. See
 * site/src/VoiceControlPanel.tsx.
 */
const { isLoopbackHost } = require("./voice-server.cjs");

function endpointHost(url) {
  try { return new URL(String(url)).hostname; } catch { return ""; }
}

function createMicLoop(options) {
  const opts = options || {};
  const sttEndpoint = opts.sttEndpoint || "http://127.0.0.1:8766/stt";
  const ttsEndpoint = opts.ttsEndpoint || "http://127.0.0.1:8766/tts";
  if (!isLoopbackHost(endpointHost(sttEndpoint))) throw new Error("STT endpoint must be loopback only.");
  if (!isLoopbackHost(endpointHost(ttsEndpoint))) throw new Error("TTS endpoint must be loopback only.");
  let enabled = false;
  let listening = false;
  let lastTranscript = null;
  let lastSpoken = null;
  let spokenCount = 0;
  // Jarvis-parity (2026-11-29): hands-free loop + barge-in + level feed.
  // handsFree: after an utterance finishes, the loop returns to
  // listening on its own — no tap, no push-to-talk. bargeIn(): the
  // user starts talking while Roboto is speaking -> playback stops
  // immediately and the loop drops back to listening (mirrors
  // jarvis/loop.py VoiceLoop.barge_in). Levels are the head's
  // audio-reactive feed: mic level while listening, TTS level while
  // speaking (mirrors jarvis/presence.py OrbFrame level sources).
  const handsFree = opts.handsFree === true;
  let speaking = false;
  let currentUtterance = null; // handle returned by onSpeak: { stop(), done() } | null
  let micLevel = 0;
  let ttsLevel = 0;

  function enable() { enabled = true; return enabled; }
  function disable() { enabled = false; listening = false; speaking = false; currentUtterance = null; return enabled; }
  function start() {
    if (!enabled) return { ok: false, error: "Voice is not enabled. Enable it first — mic never auto-starts." };
    listening = true;
    return { ok: true, listening: true };
  }
  function stop() { listening = false; return { listening: false }; }
  function feedTranscript(transcript) {
    const text = String(transcript || "").trim();
    if (!text) return { ok: false, error: "Empty transcript." };
    if (!listening) return { ok: false, error: "Mic loop is not listening. Start it after enabling voice." };
    lastTranscript = text;
    let result = null;
    if (typeof opts.onTranscript === "function") result = opts.onTranscript(text);
    return { ok: true, transcript: text, result };
  }
  function speak(text) {
    const msg = String(text || "").trim();
    if (!msg) return { ok: false, error: "Nothing to speak." };
    lastSpoken = msg;
    spokenCount += 1;
    let spoken = false;
    currentUtterance = null;
    if (typeof opts.onSpeak === "function") {
      try {
        const handle = opts.onSpeak(msg);
        spoken = true;
        // A handle ({ stop(), done() }) means async playback the loop
        // can barge in on; a plain return means playback already ran.
        if (handle && typeof handle.stop === "function") {
          currentUtterance = handle;
          speaking = true;
        }
      } catch { spoken = false; }
    }
    // Best-effort: text is always returned, so the UI can show it even
    // when TTS is down. Never claim it was spoken when it was not.
    return { ok: true, text: msg, spoken, spokenCount };
  }

  function finishSpeaking() {
    // Playback ended on its own. Hands-free: drop straight back to
    // listening — the conversation continues without a tap.
    speaking = false;
    currentUtterance = null;
    ttsLevel = 0;
    if (handsFree && enabled) listening = true;
    return { speaking: false, listening };
  }

  function bargeIn() {
    // The user started talking over Roboto: stop playback NOW and
    // listen. Only meaningful while an utterance is playing.
    if (!speaking || !currentUtterance) return false;
    try { currentUtterance.stop(); } catch { /* already stopped */ }
    speaking = false;
    currentUtterance = null;
    ttsLevel = 0;
    if (enabled) listening = true;
    return true;
  }

  function noteInputLevel(level) {
    micLevel = Math.max(0, Math.min(1, Number(level) || 0));
    return micLevel;
  }
  function noteOutputLevel(level) {
    ttsLevel = Math.max(0, Math.min(1, Number(level) || 0));
    return ttsLevel;
  }
  function headLevel() {
    // The head's one level feed, Jarvis presence semantics: while
    // speaking it follows the TTS output; while listening, the mic.
    if (speaking) {
      const live = currentUtterance && typeof currentUtterance.level === "function"
        ? currentUtterance.level() : ttsLevel;
      return { source: "tts", level: Math.max(0, Math.min(1, Number(live) || 0)) };
    }
    if (listening) return { source: "mic", level: micLevel };
    return { source: "none", level: 0 };
  }

  return {
    sttEndpoint, ttsEndpoint, handsFree,
    get enabled() { return enabled; },
    get listening() { return listening; },
    get speaking() { return speaking; },
    get lastTranscript() { return lastTranscript; },
    get lastSpoken() { return lastSpoken; },
    get spokenCount() { return spokenCount; },
    enable, disable, start, stop, feedTranscript, speak,
    finishSpeaking, bargeIn, noteInputLevel, noteOutputLevel, headLevel,
  };
}

module.exports = { createMicLoop };
