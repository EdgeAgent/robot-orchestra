import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_SUMMON_WINDOWS,
  approvalMsRemaining,
  computeSummonWindows,
  headStateForAgentState,
  normalizeApproval,
  screenAgentState,
} from "../../../site/src/summon-helpers.mjs";

const NOW = 1700000000000;

test("screen statuses map onto the run-board taxonomy", () => {
  assert.equal(screenAgentState("running"), "WORKING");
  assert.equal(screenAgentState("paused"), "BLOCKED");
  assert.equal(screenAgentState("done"), "DONE");
  assert.equal(screenAgentState("whatever"), "IDLE");
  assert.equal(headStateForAgentState("WORKING"), "working");
  assert.equal(headStateForAgentState("BLOCKED"), "thinking");
});

test("a running screen with a job becomes a window; a stopped empty one does not", () => {
  const { windows } = computeSummonWindows({
    screens: [
      { id: "agent-2", job: "research plumbers", status: "running", lastLog: "working" },
      { id: "agent-1", job: "", status: "stopped" },
      { id: "boss", job: "orchestrating", status: "running" },
    ],
    now: NOW,
  });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].agentId, "agent-2");
  assert.equal(windows[0].agentState, "WORKING");
});

test("the named summon goes front and center", () => {
  const { windows } = computeSummonWindows({
    screens: [
      { id: "agent-1", job: "emails", status: "running" },
      { id: "agent-3", job: "build the thing", status: "running" },
    ],
    lastSummon: { agentId: "agent-3", at: NOW - 1000 },
    now: NOW,
  });
  assert.equal(windows[0].agentId, "agent-3");
  assert.equal(windows[0].frontCenter, true);
  assert.equal(windows[1].frontCenter, false);
});

test("a stale summon no longer forces front and center", () => {
  const { windows } = computeSummonWindows({
    screens: [{ id: "agent-3", job: "build", status: "running" }],
    lastSummon: { agentId: "agent-3", at: NOW - 120000 },
    now: NOW,
  });
  assert.equal(windows[0].frontCenter, false);
});

test("dismissed windows stay down until their signature changes", () => {
  const screens = [{ id: "agent-2", job: "research", status: "running" }];
  const first = computeSummonWindows({ screens, now: NOW });
  const dismissed = { [first.windows[0].key]: first.windows[0].signature };
  assert.equal(computeSummonWindows({ screens, dismissed, now: NOW }).windows.length, 0);
  const changed = [{ id: "agent-2", job: "research", status: "done" }];
  assert.equal(computeSummonWindows({ screens: changed, dismissed, now: NOW }).windows.length, 1);
});

test("run board items surface while the run is live; blocked items persist after", () => {
  const boards = [{ planId: "p1", state: "RUNNING", items: [{ agentId: "agent-2", brief: "item one", status: "OK", agentState: "DONE" }] }];
  assert.equal(computeSummonWindows({ boards, now: NOW }).windows.length, 1);
  const doneBoards = [{ planId: "p1", state: "COMPLETED", items: [{ agentId: "agent-2", brief: "item one", status: "OK", agentState: "DONE" }] }];
  assert.equal(computeSummonWindows({ boards: doneBoards, now: NOW }).windows.length, 0);
  const blockedBoards = [{ planId: "p1", state: "COMPLETED", items: [{ agentId: "agent-2", brief: "item one", status: "BLOCKED", agentState: "BLOCKED" }] }];
  assert.equal(computeSummonWindows({ boards: blockedBoards, now: NOW }).windows.length, 1);
});

test("windows cap with an overflow count", () => {
  const screens = Array.from({ length: 9 }, (_, i) => ({ id: `agent-${i + 1}`, job: "j", status: "running" }));
  const { windows, overflow } = computeSummonWindows({ screens, now: NOW });
  assert.equal(windows.length, MAX_SUMMON_WINDOWS);
  assert.equal(overflow, 3);
});

test("approval countdown: expired means fail-closed decline", () => {
  assert.ok(approvalMsRemaining({ expiresAt: NOW + 5000 }, NOW) > 0);
  assert.ok(approvalMsRemaining({ expiresAt: NOW - 1 }, NOW) <= 0);
});

test("normalizeApproval shapes both gate sources", () => {
  const plan = normalizeApproval({ kind: "plan", id: "a1", job: "copy x", instruction: "copy", items: 26, effectiveBudget: 29, model: "ollama:q", expiresAt: NOW + 1000 });
  assert.equal(plan.kind, "plan");
  assert.match(plan.detail, /26 items/);
  const voice = normalizeApproval({ kind: "voice-intent", pending: { job: "send the email", agentId: "agent-1" }, expiresAt: NOW + 1000 });
  assert.equal(voice.kind, "voice-intent");
  assert.equal(voice.title, "send the email");
  assert.equal(normalizeApproval(null), null);
  assert.equal(normalizeApproval({ kind: "voice-intent", pending: null }), null);
});
