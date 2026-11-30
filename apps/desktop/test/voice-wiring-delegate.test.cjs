"use strict";
// V2 (P1): the wiring's onDelegate hook — gate-passed jobs execute
// for real; gated jobs do NOT fire the hook until the user approves,
// and a "no" never fires it. Mirrors the existing wiring tests'
// construction (no sandbox host: screens are logical unless a host
// is injected).
const assert = require("node:assert/strict");
const test = require("node:test");
const { createVoiceWiring } = require("../voice-wiring.cjs");

function makeWiring(calls) {
  return createVoiceWiring({
    config: { wakeWord: "robot" },
    onDelegate: (d) => { calls.push(d); return Promise.resolve(); },
  });
}

test("a routed job fires onDelegate with the agent and job", async () => {
  const calls = [];
  const wiring = makeWiring(calls);
  const result = wiring.handleCommand("robot, scout, research plumbers in London Ontario");
  assert.equal(result.ok, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agentId, "agent-2");
  assert.match(calls[0].job, /research plumbers/i);
});

test("a gated job does not fire onDelegate until approved with yes", async () => {
  const calls = [];
  const wiring = makeWiring(calls);
  const gated = wiring.handleCommand("robot, send the email to the client");
  assert.equal(gated.needsApproval, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 0);
  const yes = wiring.handleCommand("yes");
  assert.equal(yes.approved, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 1);
  assert.match(calls[0].job, /send the email/i);
});

test("a gated job answered no never fires onDelegate", async () => {
  const calls = [];
  const wiring = makeWiring(calls);
  wiring.handleCommand("robot, delete the old reports");
  const no = wiring.handleCommand("no");
  assert.equal(no.cancelled, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 0);
});

test("without onDelegate the wiring behaves exactly as before", () => {
  const wiring = createVoiceWiring({ config: { wakeWord: "robot" } });
  const result = wiring.handleCommand("robot, scout, research plumbers in London Ontario");
  assert.equal(result.ok, true);
  assert.equal(wiring.listScreens().find((s) => s.id === "agent-2").status, "running");
});
