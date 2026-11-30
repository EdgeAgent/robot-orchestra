"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createVoiceWiring } = require("../voice-wiring.cjs");
const { createSandboxHost } = require("../sandbox-host.cjs");
const { createMicLoop } = require("../voice-mic-loop.cjs");

function fakeHost() {
  // Mimics a running sandbox host: start returns a live URL.
  return {
    start: (agentId) => ({ agentId, status: "running", liveViewUrl: `http://127.0.0.1:6081/vnc.html` }),
    stop: () => {},
    stopAll: () => {},
  };
}
function failingHost() {
  return {
    start: () => ({ status: "waiting-for-host", liveViewUrl: null }),
    stop: () => {},
    stopAll: () => {},
  };
}

test("wiring + sandbox: voice job starts a sandbox and sets liveViewUrl", () => {
  const w = createVoiceWiring({ sandboxHost: fakeHost(), onMessage: () => {}, onHeadState: () => {} });
  const r = w.handleCommand("Agent 1, do outreach for plumbers");
  assert.equal(r.ok, true);
  assert.equal(r.screen.liveViewUrl, "http://127.0.0.1:6081/vnc.html");
  assert.equal(r.screen.status, "running");
});

test("wiring + sandbox: stream not ready pauses the agent, never runs blind", () => {
  const w = createVoiceWiring({ sandboxHost: failingHost(), onMessage: () => {}, onHeadState: () => {} });
  const r = w.handleCommand("Agent 1, do outreach for plumbers");
  assert.equal(r.ok, false);
  assert.match(r.error, /not ready/);
  assert.equal(w.listScreens()[0].status, "paused");
});

test("wiring: take over a screen, stop one leaves the other live", () => {
  const w = createVoiceWiring({ sandboxHost: fakeHost(), onMessage: () => {}, onHeadState: () => {} });
  w.handleCommand("Agent 1, do outreach");
  w.handleCommand("Agent 2, research competitors");
  const taken = w.handleCommand("Take over Agent 1");
  assert.equal(taken.ok, true);
  assert.equal(taken.action, "takeover");
  assert.equal(w.listScreens().find((s) => s.id === "agent-1").status, "takeover");
  assert.equal(w.listScreens().find((s) => s.id === "agent-2").status, "running");
});

test("wiring: risky job still pauses for approval even with a sandbox host", () => {
  const w = createVoiceWiring({ sandboxHost: fakeHost(), onMessage: () => {}, onHeadState: () => {} });
  const blocked = w.handleCommand("Agent 1, send the batch");
  assert.equal(blocked.needsApproval, true);
  assert.equal(w.listScreens().length, 0);
  const approved = w.handleCommand("yes");
  assert.equal(approved.approved, true);
  assert.equal(approved.screen.liveViewUrl, "http://127.0.0.1:6081/vnc.html");
});

test("mic loop: never auto-starts, feeds transcripts only after enable + start, speaks back", () => {
  const heard = [];
  const loop = createMicLoop({ onTranscript: (t) => heard.push(t), onSpeak: () => {} });
  assert.equal(loop.feedTranscript("hello").ok, false);
  assert.equal(loop.start().ok, false);
  loop.enable();
  assert.equal(loop.start().ok, true);
  assert.equal(loop.feedTranscript("Agent 1, do outreach").ok, true);
  assert.deepEqual(heard, ["Agent 1, do outreach"]);
  const spoken = loop.speak("Agent 1 is working on outreach.");
  assert.equal(spoken.ok, true);
  assert.equal(spoken.spoken, true);
  assert.equal(loop.lastSpoken, "Agent 1 is working on outreach.");
});

test("mic loop: non-loopback STT/TTS endpoints are rejected", () => {
  assert.throws(() => createMicLoop({ sttEndpoint: "https://example.com/stt" }), /loopback only/);
  assert.throws(() => createMicLoop({ ttsEndpoint: "https://example.com/tts" }), /loopback only/);
});

test("ports: Moonshine/Piper voice server and HF realtime do not share a port", () => {
  const { voiceServerUrl } = require("../voice-server.cjs");
  assert.equal(voiceServerUrl({}), "http://127.0.0.1:8766");
  assert.notEqual(voiceServerUrl({}), "http://127.0.0.1:8765");
  const { DEFAULT_CONFIG } = require("../voice-control.cjs");
  assert.equal(DEFAULT_CONFIG.sttEndpoint, "http://127.0.0.1:8766/stt");
  assert.equal(DEFAULT_CONFIG.ttsEndpoint, "http://127.0.0.1:8766/tts");
});
