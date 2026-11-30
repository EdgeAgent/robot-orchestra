"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { checkVoiceDeps } = require("../voice-deps-check.cjs");

test("all up -> ready, no missing, no fallback", () => {
  const r = checkVoiceDeps({ voiceServerUp: true, wslUp: true, micAvailable: true });
  assert.equal(r.ready, true);
  assert.deepEqual(r.missing, []);
  assert.equal(r.fallback, null);
});

test("voice server down -> voice OFF, HF fallback when available, never faked ready", () => {
  const r = checkVoiceDeps({ voiceServerUp: false, wslUp: true, micAvailable: true, hfFallbackAvailable: true });
  assert.equal(r.voiceReady, false);
  assert.equal(r.ready, false);
  assert.equal(r.fallback, "hf-talk-button");
  assert.ok(r.missing.some((m) => m.id === "voice-server"));
});

test("voice server down, no HF fallback -> no fallback, voice OFF", () => {
  const r = checkVoiceDeps({ voiceServerUp: false, wslUp: true, micAvailable: true, hfFallbackAvailable: false });
  assert.equal(r.fallback, null);
  assert.equal(r.voiceReady, false);
});

test("WSL down -> sandbox not ready, voice itself still reported separately", () => {
  const r = checkVoiceDeps({ voiceServerUp: true, wslUp: false, micAvailable: true });
  assert.equal(r.voiceReady, true);
  assert.equal(r.sandboxReady, false);
  assert.equal(r.ready, false);
  assert.ok(r.missing.some((m) => m.id === "wsl2-sandbox"));
});

test("mic denied -> voice OFF with mic fix, not a silent failure", () => {
  const r = checkVoiceDeps({ voiceServerUp: true, wslUp: true, micAvailable: false });
  assert.equal(r.voiceReady, false);
  assert.ok(r.missing.some((m) => m.id === "mic"));
});
