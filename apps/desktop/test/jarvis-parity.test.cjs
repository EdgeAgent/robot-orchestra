"use strict";
/**
 * Jarvis-parity build (2026-11-29): barge-in + hands-free mic loop,
 * phone bridge contract, and the real auto-updater's pure logic.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMicLoop } = require("../voice-mic-loop.cjs");
const { createPhoneBridge, PHONE_BRIDGE_EXPLAINER } = require("../phone-bridge.cjs");
const { compareVersions, checkFeed, createUpdater, FEED } = require("../updater.cjs");
const { DEFAULT_VOICE_SERVER, healthResponse } = require("../voice-server.cjs");

// ---- voice server defaults: Jarvis engines ----
test("voice server defaults are the Jarvis stack (parakeet + kokoro/am_michael)", () => {
  assert.equal(DEFAULT_VOICE_SERVER.sttEngine, "parakeet");
  assert.equal(DEFAULT_VOICE_SERVER.sttFallback, "faster-whisper");
  assert.equal(DEFAULT_VOICE_SERVER.ttsEngine, "kokoro");
  assert.equal(DEFAULT_VOICE_SERVER.ttsFallback, "piper");
  assert.equal(DEFAULT_VOICE_SERVER.ttsVoice, "am_michael");
  const health = healthResponse();
  assert.equal(health.stt, "parakeet");
  assert.equal(health.tts, "kokoro");
  assert.equal(health.handsFree, true);
});

// ---- mic loop: barge-in + hands-free + levels ----
test("barge-in stops playback and drops back to listening", () => {
  let stopped = false;
  const loop = createMicLoop({
    handsFree: true,
    onTranscript: () => {},
    onSpeak: () => ({ stop: () => { stopped = true; }, done: () => false, level: () => 0.7 }),
  });
  loop.enable();
  loop.start();
  const said = loop.speak("a long reply the user talks over");
  assert.equal(said.spoken, true);
  assert.equal(loop.speaking, true);
  assert.deepEqual(loop.headLevel(), { source: "tts", level: 0.7 });
  assert.equal(loop.bargeIn(), true);
  assert.equal(stopped, true);
  assert.equal(loop.speaking, false);
  assert.equal(loop.listening, true);
  assert.equal(loop.headLevel().source, "mic");
  // Second barge-in with nothing playing is a no-op.
  assert.equal(loop.bargeIn(), false);
});

test("hands-free loop returns to listening when speech finishes", () => {
  const loop = createMicLoop({ handsFree: true, onTranscript: () => {}, onSpeak: () => ({ stop: () => {}, done: () => true }) });
  loop.enable();
  loop.start();
  loop.speak("done talking");
  loop.finishSpeaking();
  assert.equal(loop.speaking, false);
  assert.equal(loop.listening, true);
  loop.noteInputLevel(0.42);
  assert.deepEqual(loop.headLevel(), { source: "mic", level: 0.42 });
});

test("non-hands-free loop keeps the old behaviour (no auto-listen)", () => {
  const loop = createMicLoop({ onTranscript: () => {}, onSpeak: () => ({ stop: () => {}, done: () => true }) });
  loop.enable();
  loop.start();
  loop.speak("hi");
  loop.stop();
  loop.finishSpeaking();
  assert.equal(loop.listening, false);
});

// ---- phone bridge ----
function fakeBridge() {
  const gate = [{ id: "a1", title: "Send the email" }];
  return createPhoneBridge({
    pairingCode: "123456",
    say: async (text) => ({ speech: `You said: ${text}`, awaitingConfirmation: false, gateActionId: null, panel: null }),
    listPending: () => gate,
    approve: async (id) => ({ id, title: "Send the email" }),
    reject: async (id) => ({ id }),
  });
}

test("phone bridge: pairing gates everything beyond health", async () => {
  const bridge = fakeBridge();
  const health = await bridge.handle("GET", "/health", {}, {});
  assert.equal(health.status, 200);
  assert.equal(health.json.pendingGate, 1);
  const denied = await bridge.handle("POST", "/say", { text: "hi" }, {});
  assert.equal(denied.status, 401);
  const badPair = await bridge.handle("POST", "/pair", { code: "000000" }, {});
  assert.equal(badPair.status, 401);
  const paired = await bridge.handle("POST", "/pair", { code: "123456" }, {});
  assert.equal(paired.status, 200);
  assert.ok(paired.json.token.length >= 32);
  // The used code rotates — it cannot pair a second phone.
  const again = await bridge.handle("POST", "/pair", { code: "123456" }, {});
  assert.equal(again.status, 401);
  const headers = { "x-ro-pairing": paired.json.token };
  const said = await bridge.handle("POST", "/say", { text: "what is on today" }, headers);
  assert.equal(said.status, 200);
  assert.equal(said.json.reply, "You said: what is on today");
  const pending = await bridge.handle("GET", "/gate", {}, headers);
  assert.equal(pending.json.pending.length, 1);
  const approved = await bridge.handle("POST", "/gate/approve", { id: "a1" }, headers);
  assert.equal(approved.json.executed, "a1");
  const rejected = await bridge.handle("POST", "/gate/reject", { id: "a1" }, headers);
  assert.equal(rejected.json.rejected, "a1");
  assert.match(PHONE_BRIDGE_EXPLAINER, /just ears and a mouth/);
});

// ---- updater ----
test("updater version compare", () => {
  assert.equal(compareVersions("2.1.0", "2.0.0"), 1);
  assert.equal(compareVersions("0.7.2", "2.0.0"), -1);
  assert.equal(compareVersions("v2.0.0", "2.0.0"), 0);
  assert.equal(compareVersions("2.0.1", "2.0.0"), 1);
});

test("updater feed check names availability + feed readiness honestly", async () => {
  const withFeed = await checkFeed({
    currentVersion: "2.0.0",
    fetchJson: async () => ({ tag_name: "v2.1.0", html_url: "https://example.invalid/r", assets: [{ name: "latest.yml" }, { name: "Robot-Orchestra-Setup-2.1.0-x64.exe" }] }),
  });
  assert.equal(withFeed.updateAvailable, true);
  assert.equal(withFeed.feedReady, true);
  const noFeed = await checkFeed({
    currentVersion: "2.1.0",
    fetchJson: async () => ({ tag_name: "v2.0.0", html_url: "https://example.invalid/r", assets: [] }),
  });
  assert.equal(noFeed.updateAvailable, false);
  assert.equal(noFeed.feedReady, false);
  assert.equal(FEED.owner, "EdgeAgent");
  assert.equal(FEED.repo, "robot-orchestra");
});

test("updater reports unavailable (never fakes a check) when unpackaged", async () => {
  const updater = createUpdater({ isPackaged: false, currentVersion: "2.1.0" });
  const status = await updater.check();
  assert.equal(status.state, "unavailable");
});
