"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHeadClick, createHeadClickForMicLoop } = require("../head-click.cjs");
const { createMicLoop } = require("../voice-mic-loop.cjs");

function tracker() {
  const calls = { listenStart: 0, listenStop: 0, spoken: [], headStates: [], jobs: 0 };
  const head = createHeadClick({
    onListenStart: () => { calls.listenStart += 1; },
    onListenStop: () => { calls.listenStop += 1; },
    onSpeak: (t) => { calls.spoken.push(t); },
    onHeadState: (s) => { calls.headStates.push(s); },
    // A job runner, if anyone ever wired one here by mistake, would count.
    onTranscript: () => { calls.jobs += 1; },
  });
  return { head, calls };
}

test("head click: does NOT auto-start on launch — voice off, idle, mic silent", () => {
  const { head } = tracker();
  assert.equal(head.enabled, false);
  assert.equal(head.listening, false);
  assert.equal(head.headState, "idle");
  assert.equal(head.hearPending, false);
});

test("head click: first click starts listening, head shows listening", () => {
  const { head, calls } = tracker();
  const r = head.click();
  assert.equal(r.action, "started-listening");
  assert.equal(head.enabled, true);
  assert.equal(head.listening, true);
  assert.equal(head.headState, "listening");
  assert.equal(calls.listenStart, 1);
  assert.deepEqual(calls.headStates, ["listening"]);
});

test("head click: second click stops listening, head back to idle", () => {
  const { head, calls } = tracker();
  head.click(); // start
  const r = head.click(); // stop
  assert.equal(r.action, "stopped-listening");
  assert.equal(head.listening, false);
  assert.equal(head.headState, "idle");
  assert.equal(calls.listenStop, 1);
  // Third click starts again without a second enable step.
  const r3 = head.click();
  assert.equal(r3.action, "started-listening");
  assert.equal(head.listening, true);
});

test("head click: click-to-hear replays a spoken reply without re-running a job", () => {
  const { head, calls } = tracker();
  head.setSpokenReply("Agent 1 is working on outreach for plumbers.");
  assert.equal(head.hearPending, true);
  const r = head.click();
  assert.equal(r.action, "replayed-reply");
  assert.equal(r.text, "Agent 1 is working on outreach for plumbers.");
  assert.equal(head.listening, false);
  assert.equal(head.headState, "speaking");
  assert.deepEqual(calls.spoken, ["Agent 1 is working on outreach for plumbers."]);
  assert.equal(calls.jobs, 0);
  assert.equal(head.replayCount, 1);
  // Pending cleared: the next click now starts listening, not replaying again.
  const next = head.click();
  assert.equal(next.action, "started-listening");
  assert.equal(head.listening, true);
});

test("head click: hear() replays without a job, and is a no-op with no reply", () => {
  const { head, calls } = tracker();
  assert.equal(head.hear().ok, false);
  assert.equal(calls.spoken.length, 0);
  head.setSpokenReply("Done — nothing was sent without your yes.");
  const r = head.hear();
  assert.equal(r.ok, true);
  assert.equal(r.text, "Done — nothing was sent without your yes.");
  assert.equal(calls.jobs, 0);
  assert.equal(head.replayCount, 1);
});

test("head click: listening click always stops first, never replays mid-listen", () => {
  const { head, calls } = tracker();
  head.click(); // listening
  head.setSpokenReply("A reply arrived while listening.");
  const r = head.click();
  assert.equal(r.action, "stopped-listening");
  assert.equal(calls.spoken.length, 0);
});

test("head click: wired onto the existing mic loop — click drives enable/start/stop, hear drives speak", () => {
  const spoken = [];
  const loop = createMicLoop({ onTranscript: () => {}, onSpeak: (t) => { spoken.push(t); } });
  const head = createHeadClickForMicLoop(loop);
  assert.equal(loop.enabled, false);
  assert.equal(loop.listening, false);
  head.click();
  assert.equal(loop.enabled, true);
  assert.equal(loop.listening, true);
  head.click();
  assert.equal(loop.listening, false);
  head.setSpokenReply("Hear this again.");
  head.click();
  assert.deepEqual(spoken, ["Hear this again."]);
  assert.equal(loop.lastSpoken, "Hear this again.");
});
