"use strict";
/**
 * Jarvis core integration (2026-11-30): the actual Jarvis build
 * (vendored `jarvis` Python package) running inside Robot Orchestra
 * as an app-owned sidecar.
 *
 * The live tests spawn the REAL host (jarvis-core/jarvis_host.py)
 * through the real launcher and run real Brain turns against it —
 * memory store/recall on the real memory stack, scheduling from
 * speech with repeat-back, and a state-changing work order carried
 * to the real Gate and executed through a stub RO executor bridge.
 * Nothing here mocks the Brain.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  createJarvisCoreLauncher,
  jarvisCoreConfig,
  jarvisCoreUrl,
  isJarvisGateId,
  toJarvisGateId,
  fromJarvisGateId,
  mapSayResponse,
  mapGateAction,
} = require("../jarvis-core.cjs");

// ---- pure logic ------------------------------------------------------

test("jarvis core config: loopback, port 8771 (never the voice/HF ports)", () => {
  const cfg = jarvisCoreConfig({});
  assert.equal(cfg.host, "127.0.0.1");
  assert.equal(cfg.port, 8771);
  assert.notEqual(cfg.port, 8766); // voice server
  assert.notEqual(cfg.port, 8765); // HF realtime panel
  assert.equal(jarvisCoreUrl(cfg), "http://127.0.0.1:8771");
  assert.equal(jarvisCoreConfig({ port: 8791 }).port, 8791);
});

test("gate id prefixing round-trips and rejects foreign ids", () => {
  assert.equal(toJarvisGateId("j9a30388d98"), "jarvis:j9a30388d98");
  assert.equal(fromJarvisGateId("jarvis:j9a30388d98"), "j9a30388d98");
  assert.equal(fromJarvisGateId("approval-xyz"), "approval-xyz");
  assert.equal(isJarvisGateId("jarvis:j1"), true);
  assert.equal(isJarvisGateId("approval-1"), false);
  assert.equal(isJarvisGateId(null), false);
});

test("mapSayResponse keeps the Brain's structural fields", () => {
  const mapped = mapSayResponse({
    reply: "Booked.",
    awaiting_confirmation: false,
    gate_action_id: "j1",
    panel: { kind: "schedule", title: "Booked" },
    plan: null,
    ownedByJarvis: true,
  });
  assert.equal(mapped.speech, "Booked.");
  assert.equal(mapped.gateActionId, "j1");
  assert.equal(mapped.panel.kind, "schedule");
  assert.equal(mapped.ownedByJarvis, true);
  assert.equal(mapSayResponse(null), null);
  assert.equal(mapSayResponse({}), null);
});

test("mapGateAction shapes a core action for RO's gate surfaces", () => {
  const mapped = mapGateAction({ id: "j1", kind: "outreach", title: "Send it", detail: "steps" });
  assert.equal(mapped.id, "jarvis:j1");
  assert.equal(mapped.title, "Send it");
  assert.equal(mapped.source, "jarvis-core");
  assert.equal(mapGateAction({}), null);
});

test("vendored jarvis package is present and unmodified vs its source", () => {
  const vendored = path.join(__dirname, "..", "jarvis-core", "jarvis");
  for (const mod of ["brain.py", "gate.py", "scheduler.py", "capabilities.py",
                     "memory_adapter.py", "presence.py", "config.py", "server.py"]) {
    assert.ok(fs.existsSync(path.join(vendored, mod)), `missing vendored ${mod}`);
  }
  const source = path.join(os.homedir(), "workspace", "jarvis", "jarvis");
  if (fs.existsSync(source)) {
    for (const mod of ["brain.py", "gate.py", "scheduler.py"]) {
      assert.equal(
        fs.readFileSync(path.join(vendored, mod), "utf8"),
        fs.readFileSync(path.join(source, mod), "utf8"),
        `vendored ${mod} drifted from ~/workspace/jarvis — re-run scripts/sync-jarvis-core.cjs`);
    }
  }
});

// ---- live: the real Brain, driven through the real launcher ---------

const pythonOk = spawnSync("python3", ["--version"], { encoding: "utf8" }).status === 0;

test("live core: memory, scheduling, gate, executor bridge", { skip: !pythonOk, timeout: 180000 }, async (t) => {
  // Stub RO executor bridge: records the plan + token it receives.
  const bridgeCalls = [];
  const bridge = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      bridgeCalls.push({ token: req.headers["x-ro-jarvis-token"], plan: JSON.parse(raw || "{}") });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ result: "stub bridge executed the plan" }));
    });
  });
  await new Promise((r) => bridge.listen(0, "127.0.0.1", r));
  const bridgePort = bridge.address().port;

  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-jarvis-test-"));
  const core = createJarvisCoreLauncher({
    port: 8791,
    stateDir,
    wakeWord: "hey robot",
    execUrl: `http://127.0.0.1:${bridgePort}/api/jarvis/execute`,
    execToken: "test-token",
  });
  t.after(async () => { await core.stop(); bridge.close(); });

  const started = await core.start();
  assert.equal(started.ready, true, `core should be ready (lastError: ${started.lastError})`);
  assert.equal(started.health.service, "jarvis-core");
  assert.equal(started.health.wake_word, "hey robot");

  // Memory store is a Jarvis turn.
  const stored = await core.say("remember that the shop closes at six");
  assert.equal(stored.ownedByJarvis, true);
  assert.match(stored.speech, /^Remembered:/);

  // Grounded recall is a Jarvis turn and cites the stored fact.
  const recalled = await core.say("what do you know about the shop?");
  assert.equal(recalled.ownedByJarvis, true);
  assert.match(recalled.speech, /shop closes at six/);

  // Scheduling: repeat-back first, booking only after the yes.
  const ask = await core.say("remind me tomorrow at 9 am to call Nolan");
  assert.equal(ask.awaitingConfirmation, true);
  const booked = await core.say("yes");
  assert.match(booked.speech, /^Booked:/);

  // State-changing work: repeat-back, then a real gate action.
  const pitch = await core.say("send an email to Nolan about the quote");
  assert.equal(pitch.awaitingConfirmation, true);
  const confirmed = await core.say("yes");
  assert.ok(confirmed.gateActionId, "expected a gate action id");
  assert.equal(confirmed.plan.capability, "outreach");

  const pending = await core.gatePending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, toJarvisGateId(confirmed.gateActionId));
  assert.equal(pending[0].source, "jarvis-core");

  // Kevin's tap executes through the bridge — the plan reaches RO's
  // side with the token, and the bridge's result comes back.
  const done = await core.approveGate(pending[0].id);
  assert.equal(done.result, "stub bridge executed the plan");
  assert.equal(bridgeCalls.length, 1);
  assert.equal(bridgeCalls[0].token, "test-token");
  assert.equal(bridgeCalls[0].plan.capability, "outreach");
  assert.equal(bridgeCalls[0].plan.stateChanging, true);

  assert.deepEqual(await core.gatePending(), []);

  const stopped = await core.stop();
  assert.equal(stopped.ready, false);
});

test("live core: reject drops the action and nothing executes", { skip: !pythonOk, timeout: 180000 }, async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-jarvis-test-"));
  const core = createJarvisCoreLauncher({ port: 8792, stateDir });
  t.after(async () => { await core.stop(); });
  const started = await core.start();
  assert.equal(started.ready, true, `core should be ready (lastError: ${started.lastError})`);
  await core.say("send an email to Nolan about the quote");
  const confirmed = await core.say("yes");
  assert.ok(confirmed.gateActionId);
  const dropped = await core.rejectGate(toJarvisGateId(confirmed.gateActionId));
  assert.equal(dropped.id, toJarvisGateId(confirmed.gateActionId));
  assert.deepEqual(await core.gatePending(), []);
  // A rejected action can never execute — the Gate itself refuses.
  await assert.rejects(() => core.approveGate(toJarvisGateId(confirmed.gateActionId)), /not pending/);
});

test("say() returns null (never a fake reply) when the core is down", async () => {
  const core = createJarvisCoreLauncher({ port: 8793 });
  assert.equal(core.status().ready, false);
  assert.equal(await core.say("hello"), null);
  assert.deepEqual(await core.gatePending(), []);
});
