"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createPlan, validatePlan } = require("../planner.cjs");
const { composePlan } = require("../composer.cjs");

const listJob = (n) => "Research each company:\n" + Array.from({ length: n }, (_, i) => `- Company ${i + 1}`).join("\n");

test("plan: a 12-item job becomes 12 ordered steps with owners", () => {
  const plan = createPlan(listJob(12), { jobBudget: 20 });
  assert.equal(plan.steps.length, 12);
  plan.steps.forEach((s, i) => {
    assert.equal(s.index, i);
    assert.equal(s.owner, `agent-${i + 1}`);
    assert.equal(s.tool, "agent-task");
    assert.equal(s.estimatedCalls, 1);
  });
});

test("plan: per-step estimates sum to the total, at or under the job budget", () => {
  const plan = createPlan(listJob(12), { jobBudget: 20 });
  const sum = plan.steps.reduce((a, s) => a + s.estimatedCalls, 0);
  assert.equal(sum, plan.estimatedCalls);
  assert.equal(plan.estimatedCalls, 12);
  assert.equal(plan.effectiveBudget, 14);
  assert.ok(plan.effectiveBudget <= 20, "total checked against the job budget before anything runs");
  assert.equal(plan.withinBudget, true);
  assert.equal(plan.status, "READY");
});

test("plan: budget math stays consistent with the Composer (no drift)", () => {
  const p = createPlan(listJob(12));
  const c = composePlan(listJob(12));
  assert.equal(p.estimatedCalls, c.estimatedCalls);
  assert.equal(p.effectiveBudget, c.effectiveBudget);
  assert.equal(p.needsGate, c.needsGate);
});

test("plan: open-ended job with supplied steps keeps order, owners and estimates", () => {
  const plan = createPlan("Find leads and contact the best one", {
    jobBudget: 10,
    steps: [
      { title: "Research the market", tool: "scout-research", owner: "scout" },
      { title: "Draft the outreach email", tool: "draft-message", owner: "writer" },
      { title: "Send the email", tool: "send-message", owner: "writer", estimatedCalls: 1 },
    ],
  });
  assert.deepEqual(plan.steps.map((s) => s.title), ["Research the market", "Draft the outreach email", "Send the email"]);
  assert.deepEqual(plan.steps.map((s) => s.owner), ["scout", "writer", "writer"]);
  assert.equal(plan.steps[0].estimatedCalls, 2, "estimate defaults to the tool's registry budget cost");
  assert.equal(plan.estimatedCalls, 2 + 1 + 1);
});

test("plan: every step carries its approval tier from the start (Part 6.3)", () => {
  const plan = createPlan("job", {
    steps: [
      { title: "Read the inbox", tool: "file-read" },
      { title: "Draft a reply", tool: "draft-message" },
      { title: "Send the reply", tool: "send-message" },
      { title: "Run a cleanup script", tool: "shell-run" },
    ],
  });
  assert.deepEqual(plan.steps.map((s) => s.tier), [1, 1, 2, 2]);
});

test("plan: a step with no declared tool, or an unknown tool, fails closed at Tier 2", () => {
  const plan = createPlan("job", {
    steps: [
      { title: "Mystery step" },
      { title: "Alien tool step", tool: "teleport" },
    ],
  });
  assert.deepEqual(plan.steps.map((s) => s.tier), [2, 2]);
});

test("plan: a Tier 3 (Never) step blocks the whole plan — no approval can cure it", () => {
  const plan = createPlan("job", {
    steps: [
      { title: "Read a file", tool: "file-read" },
      { title: "Show me the API key", tool: "reveal-credential" },
    ],
  });
  assert.equal(plan.steps[1].tier, 3);
  assert.equal(plan.hasNeverSteps, true);
  assert.equal(plan.status, "BLOCKED-NEVER");
});

test("plan: over the standing 20-call line, the plan needs gate approval", () => {
  const big = createPlan(listJob(25));
  assert.equal(big.needsGate, true);
  assert.equal(big.status, "AWAITING-APPROVAL");
  const oneBigStep = createPlan("job", { steps: [{ title: "Huge job", tool: "agent-task", estimatedCalls: 25 }] });
  assert.equal(oneBigStep.estimatedCalls, 25);
  assert.equal(oneBigStep.effectiveBudget, 28);
  assert.equal(oneBigStep.needsGate, true);
});

test("plan: a plan over the job budget is flagged before anything runs", () => {
  const plan = createPlan(listJob(12), { jobBudget: 10 });
  assert.equal(plan.withinBudget, false);
  assert.equal(plan.status, "OVER-BUDGET");
});

test("plan: deterministic — same job and steps, same plan id; different steps, different id", () => {
  const a = createPlan(listJob(3));
  const b = createPlan(listJob(3));
  assert.equal(a.planId, b.planId);
  const c = createPlan("job", { steps: [{ title: "One", tool: "file-read" }] });
  const d = createPlan("job", { steps: [{ title: "Two", tool: "file-read" }] });
  assert.notEqual(c.planId, d.planId);
});

test("plan: dependencies must point backwards (order is executable as written)", () => {
  const ok = createPlan("job", {
    steps: [
      { title: "First", tool: "file-read" },
      { title: "Second", tool: "file-write", after: [0] },
    ],
  });
  assert.deepEqual(ok.steps[1].after, [0]);
  assert.throws(() => createPlan("job", {
    steps: [
      { title: "First", tool: "file-read", after: [1] },
      { title: "Second", tool: "file-write" },
    ],
  }), /after/);
  assert.throws(() => createPlan("job", {
    steps: [{ title: "Self", tool: "file-read", after: [0] }],
  }), /after/);
});

test("plan: invalid step input is refused, not planned around", () => {
  assert.throws(() => createPlan("job", { steps: [{ tool: "file-read" }] }), /title/);
  assert.throws(() => createPlan("job", { steps: [{ title: "X", tool: "file-read", estimatedCalls: 0 }] }), /estimatedCalls/);
  assert.throws(() => createPlan("job", { steps: [] }), /steps/);
  assert.throws(() => createPlan(""), /job/);
});

test("validatePlan: a created plan validates; a corrupted one fails closed with errors", () => {
  const plan = createPlan(listJob(4), { jobBudget: 9 });
  assert.deepEqual(validatePlan(plan), { ok: true, errors: [] });
  const corrupt = JSON.parse(JSON.stringify(plan));
  corrupt.steps[0].estimatedCalls = -5;
  corrupt.steps[1].owner = "";
  corrupt.estimatedCalls = 999;
  const v = validatePlan(corrupt);
  assert.equal(v.ok, false);
  assert.ok(v.errors.length >= 3);
});
