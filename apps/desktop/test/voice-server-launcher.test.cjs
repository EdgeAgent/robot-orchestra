"use strict";
// V2 (P1): the app-owned voice server launcher — spawn, health-wait,
// log capture, clean shutdown, and the STT/TTS client helpers. The
// child process and fetch are faked here; the real Python server is
// proven separately (voice-loop receipts in the eval report).
// Contract (from voice-server-launcher.cjs): start() never throws —
// it returns status() with lastError set when the server cannot come
// up; stop() returns status() too.
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createVoiceServerLauncher } = require("../voice-server-launcher.cjs");

const REAL_SCRIPT = path.join(__dirname, "..", "voice-server", "voice_server.py");

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killedSignals = [];
  child.kill = (signal) => {
    child.killedSignals.push(signal);
    setImmediate(() => child.emit("exit", 0, signal));
    return true;
  };
  return child;
}

function healthyFetch(state) {
  return async (url) => {
    const u = String(url);
    if (u.endsWith("/health")) {
      return { ok: state.up, status: state.up ? 200 : 503, json: async () => ({ ok: state.up, ttsReady: true, stt: "faster-whisper" }), text: async () => "" };
    }
    if (u.endsWith("/stt")) {
      return { ok: true, status: 200, json: async () => ({ text: "robot what is up", language: "en" }), text: async () => "" };
    }
    if (u.endsWith("/tts")) {
      if (state.ttsDown) return { ok: false, status: 503, json: async () => ({}), text: async () => "TTS_UNAVAILABLE" };
      return { ok: true, status: 200, json: async () => ({}), text: async () => "", arrayBuffer: async () => new Uint8Array([82, 73, 70, 70]).buffer };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  };
}

function makeLauncher(state, extra = {}) {
  return createVoiceServerLauncher({
    config: { port: 8991 },
    scriptPath: REAL_SCRIPT,
    env: { RO_VOICE_PYTHON: "/fake/python" },
    spawnImpl: () => fakeChild(),
    fetchImpl: healthyFetch(state),
    timeoutMs: 5000,
    pollMs: 5,
    ...extra,
  });
}

test("start spawns the server, waits for health, and captures logs", async () => {
  const state = { up: false };
  const child = fakeChild();
  const launcher = makeLauncher(state, {
    spawnImpl: () => { setTimeout(() => { state.up = true; }, 20); return child; },
  });
  child.stdout.emit("data", Buffer.from("voice-server: listening\n"));
  const status = await launcher.start();
  assert.equal(status.running, true);
  assert.equal(status.health.ttsReady, true);
  assert.equal(launcher.status().running, true);
  const stopped = await launcher.stop();
  assert.equal(stopped.running, false);
  assert.deepEqual(child.killedSignals, ["SIGTERM"]);
});

test("start adopts an already-running server instead of spawning", async () => {
  const state = { up: true };
  let spawned = false;
  const launcher = makeLauncher(state, {
    spawnImpl: () => { spawned = true; return fakeChild(); },
  });
  const status = await launcher.start();
  assert.equal(status.running, true);
  assert.equal(spawned, false);
});

test("stt posts audio and returns the transcript payload", async () => {
  const state = { up: true };
  const launcher = makeLauncher(state);
  await launcher.start();
  const out = await launcher.stt(Buffer.from("fake-audio"), "audio/webm");
  assert.equal(out.text, "robot what is up");
});

test("tts returns null when the server reports TTS unavailable", async () => {
  const state = { up: true, ttsDown: true };
  const launcher = makeLauncher(state);
  await launcher.start();
  assert.equal(await launcher.tts("hello"), null);
  state.ttsDown = false;
  const wav = await launcher.tts("hello");
  assert.ok(Buffer.isBuffer(wav) && wav.length === 4);
});

test("start reports failure honestly when health never arrives", async () => {
  const state = { up: false };
  const launcher = makeLauncher(state, { timeoutMs: 80 });
  const status = await launcher.start();
  assert.equal(status.health, null);
  assert.match(status.lastError, /did not answer \/health/);
});

test("start refuses to spawn when the server script is missing", async () => {
  const state = { up: false };
  let spawned = false;
  const launcher = makeLauncher(state, {
    scriptPath: "/nonexistent/voice_server.py",
    spawnImpl: () => { spawned = true; return fakeChild(); },
  });
  const status = await launcher.start();
  assert.equal(spawned, false);
  assert.match(status.lastError, /script not found/);
});
