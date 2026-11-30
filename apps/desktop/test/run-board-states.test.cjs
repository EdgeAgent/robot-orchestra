"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { composePlan } = require("../composer.cjs");
const { createFanoutRunner } = require("../fanout-runner.cjs");
const { boardFromRun } = require("../run-board.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-board-"));
const listJob = (n) => "Research each:\n" + Array.from({ length: n }, (_, i) => `- Item ${i + 1}`).join("\n");

test("blocked agent lands in the needs-you queue with its question", async () => {
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async ({ planItem }) => {
    if (planItem.index === 2) return { blocked: true, question: "Which region should I use?" };
    return { ok: true, summary: "done" };
  } });
  const plan = composePlan(listJob(6));
  const res = await runner.run(plan);
  assert.equal(res.status, "NEEDS-INPUT");
  assert.equal(res.blocked, 1);
  const board = boardFromRun(plan, runner.readJournal(plan.planId));
  assert.equal(board.needsYou.length, 1);
  assert.equal(board.needsYou[0].question, "Which region should I use?");
  assert.equal(board.items[2].agentState, "BLOCKED");
  assert.equal(board.items[0].agentState, "DONE");
  assert.ok(board.notifications.some((n) => n.type === "blocked"));
});

test("a blocked item re-runs on resume; finished items do not", async () => {
  let calls = 0; let answerGiven = false;
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async ({ planItem }) => {
    calls += 1;
    if (planItem.index === 1 && !answerGiven) return { blocked: true, question: "Need a region" };
    return { ok: true, summary: "done" };
  } });
  const plan = composePlan(listJob(5));
  const first = await runner.run(plan);
  assert.equal(first.status, "NEEDS-INPUT");
  assert.equal(calls, 5);
  answerGiven = true;
  const resumed = await runner.run(plan);
  assert.equal(resumed.status, "COMPLETED");
  assert.equal(calls, 6, "only the blocked item should re-run");
});

test("agent states: an unstarted board reads IDLE, not blank", () => {
  const plan = composePlan(listJob(5));
  const board = boardFromRun(plan, []);
  assert.ok(board.items.every((i) => i.agentState === "IDLE"));
  assert.equal(board.state, "NOT-STARTED");
});
