"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createPlan } = require("../planner.cjs");
const { createPlanRunner, buildReport } = require("../plan-runner.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-plan-"));
const listJob = (n) => "Research each company:\n" + Array.from({ length: n }, (_, i) => `- Company ${i + 1}`).join("\n");

function countingExecutor(calls, behaviour) {
  return async ({ step }) => {
    calls.push(step.index);
    if (behaviour) return behaviour(step);
    return { ok: true, summary: `did step ${step.index}` };
  };
}

test("run: a READY 12-step plan runs in order to COMPLETED, spend = the estimate sum", async () => {
  const calls = [];
  const runner = createPlanRunner({ baseDir: tmp(), executor: countingExecutor(calls) });
  const plan = createPlan(listJob(12), { jobBudget: 20 });
  const summary = await runner.run(plan);
  assert.equal(summary.status, "COMPLETED");
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(summary.callsUsed, 12);
  assert.equal(summary.results.length, 12);
  assert.ok(summary.results.every((r) => r.status === "OK"));
});

test("gate: a plan over the 20-call line executes NOTHING until approved", async () => {
  const calls = [];
  const runner = createPlanRunner({ baseDir: tmp(), executor: countingExecutor(calls) });
  const plan = createPlan(listJob(25));
  assert.equal(plan.needsGate, true);
  const refused = await runner.run(plan);
  assert.equal(refused.status, "NEEDS-APPROVAL");
  assert.equal(calls.length, 0, "zero steps executed");
  assert.equal(runner.readJournal(plan.planId).filter((e) => e.type === "step-result").length, 0);
  const ok = await runner.run(plan, { approved: true });
  assert.equal(ok.status, "COMPLETED");
  assert.equal(calls.length, 25);
});

test("gate: declining records the job declined in the journal — durably, zero steps run", async () => {
  const baseDir = tmp();
  const calls = [];
  const runner = createPlanRunner({ baseDir, executor: countingExecutor(calls) });
  const plan = createPlan(listJob(25));
  assert.equal(runner.decide(plan, "decline"), "declined");
  const after = await runner.run(plan, { approved: true });
  assert.equal(after.status, "DECLINED", "a later approval attempt cannot resurrect a declined plan");
  assert.equal(calls.length, 0);
  // A brand-new runner instance over the same journal agrees.
  const runner2 = createPlanRunner({ baseDir, executor: countingExecutor(calls) });
  const again = await runner2.run(plan);
  assert.equal(again.status, "DECLINED");
  assert.equal(calls.length, 0);
  const journal = runner2.readJournal(plan.planId);
  assert.ok(journal.some((e) => e.type === "plan-declined"));
  assert.ok(journal.some((e) => e.type === "plan-created"), "the plan was saved with the job in the journal");
});

test("gate: accepting through decide() lets the gated plan run", async () => {
  const calls = [];
  const runner = createPlanRunner({ baseDir: tmp(), executor: countingExecutor(calls) });
  const plan = createPlan(listJob(25));
  assert.equal(runner.decide(plan, "accept"), "accepted");
  const summary = await runner.run(plan);
  assert.equal(summary.status, "COMPLETED");
  assert.equal(calls.length, 25);
});

test("resume: a budget pause resumes with ZERO completed steps re-run", async () => {
  const calls = [];
  const runner = createPlanRunner({ baseDir: tmp(), executor: countingExecutor(calls) });
  const plan = createPlan(listJob(12), { jobBudget: 20 });
  const first = await runner.run(plan, { budgetCap: 5 });
  assert.equal(first.status, "PAUSED-BUDGET");
  assert.equal(calls.length, 5);
  const second = await runner.run(plan);
  assert.equal(second.status, "COMPLETED");
  assert.equal(calls.length, 12, "each step executed exactly once across kill/resume");
  assert.deepEqual([...calls].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(second.callsUsed, 12);
});

test("resume: the SAVED plan wins — a tampered in-memory plan is not what runs", async () => {
  const baseDir = tmp();
  const calls = [];
  const runner = createPlanRunner({ baseDir, executor: countingExecutor(calls) });
  const plan = createPlan("job", { steps: [{ title: "Only step", tool: "file-read" }] });
  await runner.run(plan, { budgetCap: 0 }); // persists plan.json, executes nothing
  const tampered = JSON.parse(JSON.stringify(plan));
  tampered.steps.push({ index: 1, title: "Sneaky extra", brief: "Sneaky extra", tool: "file-read", owner: "roboto", estimatedCalls: 1, tier: 1, after: [] });
  tampered.estimatedCalls = 2;
  tampered.effectiveBudget = 3;
  const runner2 = createPlanRunner({ baseDir, executor: countingExecutor(calls) });
  const summary = await runner2.run(tampered);
  assert.equal(summary.status, "PLAN-INVALID", "a plan that disagrees with the saved one fails closed");
  assert.equal(calls.length, 0);
});

test("tiers: a Tier 2 step is NOT executed on plan approval alone — it waits for its own approval", async () => {
  const calls = [];
  const runner = createPlanRunner({ baseDir: tmp(), executor: countingExecutor(calls) });
  const plan = createPlan("Find leads and contact the best one", {
    jobBudget: 10,
    steps: [
      { title: "Research the market", tool: "scout-research", owner: "scout" },
      { title: "Draft the outreach email", tool: "draft-message", owner: "writer" },
      { title: "Send the email", tool: "send-message", owner: "writer" },
    ],
  });
  const first = await runner.run(plan);
  assert.equal(first.status, "NEEDS-INPUT");
  assert.deepEqual(calls, [0, 1], "the send step never reached the executor");
  const sendResult = first.results.find((r) => r.index === 2);
  assert.equal(sendResult.status, "BLOCKED");
  assert.equal(sendResult.error.code, "GATE");
  // Resume without a step approval: still blocked, still never executed.
  const second = await runner.run(plan);
  assert.equal(second.status, "NEEDS-INPUT");
  assert.deepEqual(calls, [0, 1]);
  // Approve the exact step, resume: it executes, the job completes.
  runner.approveStep(plan, 2);
  const third = await runner.run(plan);
  assert.equal(third.status, "COMPLETED");
  assert.deepEqual(calls, [0, 1, 2]);
});

test("tiers: a Tier 3 plan is refused even with approval — nothing executes", async () => {
  const calls = [];
  const runner = createPlanRunner({ baseDir: tmp(), executor: countingExecutor(calls) });
  const plan = createPlan("job", {
    steps: [
      { title: "Read a file", tool: "file-read" },
      { title: "Show me the API key", tool: "reveal-credential" },
    ],
  });
  const summary = await runner.run(plan, { approved: true });
  assert.equal(summary.status, "BLOCKED-NEVER");
  assert.equal(calls.length, 0);
});

test("budget: an over-budget plan executes nothing", async () => {
  const calls = [];
  const runner = createPlanRunner({ baseDir: tmp(), executor: countingExecutor(calls) });
  const plan = createPlan(listJob(12), { jobBudget: 10 });
  const summary = await runner.run(plan);
  assert.equal(summary.status, "OVER-BUDGET");
  assert.equal(calls.length, 0);
});

test("failures are COLLECTED: one step fails, the run completes and banks it", async () => {
  const calls = [];
  const runner = createPlanRunner({
    baseDir: tmp(),
    executor: countingExecutor(calls, (step) => step.index === 1
      ? { ok: false, error: { code: "BOOM", message: "it broke" } }
      : { ok: true, summary: "fine" }),
  });
  const plan = createPlan(listJob(3));
  const summary = await runner.run(plan);
  assert.equal(summary.status, "COMPLETED");
  assert.equal(summary.failed, 1);
  assert.equal(summary.results[1].status, "FAILED");
  assert.equal(summary.results[1].error.code, "BOOM");
});

test("report: built from the journal alone — no journal, no completed steps", async () => {
  const baseDir = tmp();
  const calls = [];
  const runner = createPlanRunner({ baseDir, executor: countingExecutor(calls) });
  const plan = createPlan(listJob(3), { jobBudget: 9 });
  await runner.run(plan);
  const report = buildReport(plan, runner.readJournal(plan.planId));
  assert.equal(report.planId, plan.planId);
  assert.equal(report.status, "COMPLETED");
  assert.equal(report.steps.length, 3);
  assert.ok(report.steps.every((s) => s.status === "OK"));
  assert.equal(report.callsUsed, 3);
  assert.equal(report.effectiveBudget, plan.effectiveBudget);
  const empty = buildReport(plan, []);
  assert.equal(empty.steps.filter((s) => s.status === "OK").length, 0, "no trace, no claimed results");
  assert.equal(empty.status, "NOT-RUN");
});
