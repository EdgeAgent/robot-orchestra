"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createPlan } = require("../planner.cjs");
const { createPlanRunner } = require("../plan-runner.cjs");
const { CREW, teamForOwner, buildStageState } = require("../stage.cjs");
const { listTools } = require("../tools.cjs");

function tempRunner(executor) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-stage-"));
  return createPlanRunner({ baseDir, executor: executor || (async ({ step }) => ({ ok: true, summary: `done: ${step.title}` })) });
}

const JOB = "Research the market, draft the outreach, and send it";
const STEPS = [
  { title: "Research the market", tool: "scout-research", owner: "scout" },
  { title: "Draft the outreach email", tool: "draft-message", owner: "writer" },
  { title: "Send the email", tool: "send-message", owner: "closer" },
];

test("crew: the six starter teams from Addendum E §5, two columns of three", () => {
  assert.equal(CREW.length, 6);
  assert.deepEqual(CREW.filter((t) => t.column === "left").map((t) => t.id), ["research", "leads", "inbox"]);
  assert.deepEqual(CREW.filter((t) => t.column === "right").map((t) => t.id), ["content", "sales", "books"]);
  for (const team of CREW) {
    assert.equal(team.specialists.length, 3, `${team.id} has three specialists`);
    assert.ok(team.name && team.jobLine && team.lead && team.routine, `${team.id} carries the full job card`);
    assert.ok(Array.isArray(team.stack) && team.stack.length >= 1, `${team.id} names its stack`);
  }
  const byId = Object.fromEntries(CREW.map((t) => [t.id, t]));
  assert.deepEqual(byId.research.specialists, ["Scout", "Reader", "Analyst"]);
  assert.deepEqual(byId.sales.specialists, ["Prospector", "Outreach", "Closer"]);
  assert.equal(byId.books.jobLine, "runs the books");
  // 6 leads + 18 specialists = the 24 agents of the header stat tile.
  assert.equal(CREW.reduce((a, t) => a + 1 + t.specialists.length, 0), 24);
});

test("teamForOwner: specialists and team names map to their box; Roboto and fan-out agents map to the head (null)", () => {
  assert.equal(teamForOwner("scout").id, "research");
  assert.equal(teamForOwner("Closer").id, "sales");
  assert.equal(teamForOwner("enricher").id, "leads");
  assert.equal(teamForOwner("Replier").id, "inbox");
  assert.equal(teamForOwner("books").id, "books");
  assert.equal(teamForOwner("research").id, "research");
  assert.equal(teamForOwner("roboto"), null);
  assert.equal(teamForOwner("agent-1"), null);
  assert.equal(teamForOwner("batch-runner"), null);
  assert.equal(teamForOwner(""), null);
  assert.equal(teamForOwner(undefined), null);
});

test("empty stage: no plan — crew stands idle, stats honest, head idle", () => {
  const stage = buildStageState(null, []);
  assert.equal(stage.planStatus, "NO-PLAN");
  assert.ok(stage.boxes.every((b) => b.state === "idle"));
  assert.equal(stage.stats.agentsHired.value, 24);
  assert.equal(stage.stats.agentsHired.total, 24);
  assert.equal(stage.stats.teamsLive.value, 0);
  assert.equal(stage.stats.teamsLive.total, 6);
  assert.equal(stage.stats.tasksDone, 0);
  assert.equal(stage.stats.verified.value, 0);
  assert.equal(stage.head.state, "idle");
  assert.deepEqual(stage.log, []);
  assert.equal(stage.memory.noteCount, 0);
  assert.equal(stage.verify.passed, 0);
});

test("stage feed: boxes follow the journal — done, done, flagged on the gated send", async () => {
  const runner = tempRunner();
  const plan = createPlan(JOB, { steps: STEPS });
  const summary = await runner.run(plan);
  assert.equal(summary.status, "NEEDS-INPUT");
  const stage = buildStageState(plan, runner.readJournal(plan.planId));
  const box = Object.fromEntries(stage.boxes.map((b) => [b.id, b]));
  assert.equal(box.research.state, "done");
  assert.equal(box.content.state, "done");
  assert.equal(box.sales.state, "flagged");
  assert.equal(box.sales.flaggedStepIndex, 2);
  assert.equal(box.leads.state, "idle");
  assert.equal(stage.stats.tasksDone, 2);
  assert.equal(stage.stats.teamsLive.value, 3);
  assert.equal(stage.verify.passed, 2);
  assert.equal(stage.verify.sentBack, 0);
  assert.equal(stage.verify.blocked, 1);
  // Shared memory: one note per banked result, gate dots per team.
  assert.equal(stage.memory.noteCount, 3);
  const dots = Object.fromEntries(stage.memory.gate.dots.map((d) => [d.team, d.state]));
  assert.equal(dots.research, "passed");
  assert.equal(dots.content, "passed");
  assert.equal(dots.sales, "blocked");
  assert.equal(dots.leads, "pending");
  assert.equal(stage.memory.gate.passed, 2);
  // Head waits on the human while a step is flagged.
  assert.equal(stage.head.state, "thinking");
  // Company log is journal-fed, newest first, and starts with the plan.
  assert.ok(stage.log.length >= 4);
  assert.equal(stage.log[stage.log.length - 1].tag, "plan");
  assert.ok(stage.log.some((l) => l.tag === "gate"));
  assert.ok(stage.log.every((l) => /^\d{2}:\d{2}$/.test(l.time)));
});

test("stage feed: approving the gated step settles the sales box to done", async () => {
  const runner = tempRunner();
  const plan = createPlan(JOB, { steps: STEPS });
  await runner.run(plan);
  runner.approveStep(plan, 2);
  const summary = await runner.run(plan);
  assert.equal(summary.status, "COMPLETED");
  const stage = buildStageState(plan, runner.readJournal(plan.planId));
  const box = Object.fromEntries(stage.boxes.map((b) => [b.id, b]));
  assert.equal(box.sales.state, "done");
  assert.equal(stage.stats.tasksDone, 3);
  assert.equal(stage.head.state, "happy");
  assert.equal(stage.memory.gate.passed, 3);
});

test("stage feed: a box is WORKING only while its step is actually executing", async () => {
  let during = null;
  let runner;
  runner = tempRunner(async ({ step }) => {
    if (step.index === 0) during = buildStageState(currentPlan, runner.readJournal(currentPlan.planId));
    return { ok: true, summary: `done: ${step.title}` };
  });
  const currentPlan = createPlan(JOB, { steps: STEPS });
  await runner.run(currentPlan);
  assert.ok(during, "stage was sampled mid-step");
  const box = Object.fromEntries(during.boxes.map((b) => [b.id, b]));
  assert.equal(box.research.state, "working");
  assert.equal(box.research.currentStep, "Research the market");
  assert.equal(box.content.state, "idle");
  assert.equal(during.head.state, "working");
});

test("stage feed: a failed step settles its box to failed and counts as sent back by /verify", async () => {
  const runner = tempRunner(async ({ step }) => {
    if (step.index === 0) return { ok: false, error: { code: "BOOM", message: "source unreachable" } };
    return { ok: true, summary: `done: ${step.title}` };
  });
  const plan = createPlan(JOB, { steps: STEPS });
  await runner.run(plan);
  const stage = buildStageState(plan, runner.readJournal(plan.planId));
  const box = Object.fromEntries(stage.boxes.map((b) => [b.id, b]));
  assert.equal(box.research.state, "failed");
  assert.equal(stage.verify.sentBack, 1);
  assert.equal(stage.verify.passed, 1);
});

test("stage feed: a plan with a Never step reads blocked-never and the head shows error", async () => {
  const runner = tempRunner();
  const plan = createPlan("Do the forbidden thing", {
    steps: [
      { title: "Read a page", tool: "web-read", owner: "reader" },
      { title: "Disable the gate", tool: "disable-gate", owner: "roboto" },
    ],
  });
  const summary = await runner.run(plan);
  assert.equal(summary.status, "BLOCKED-NEVER");
  const stage = buildStageState(plan, runner.readJournal(plan.planId));
  assert.equal(stage.planStatus, "BLOCKED-NEVER");
  assert.equal(stage.head.state, "error");
  assert.ok(stage.boxes.every((b) => b.state === "idle"));
});

test("toolbox strip: every registered tool appears once, grouped by permission class", () => {
  const stage = buildStageState(null, []);
  const names = stage.toolbox.groups.flatMap((g) => g.tools.map((t) => t.name));
  assert.deepEqual([...names].sort(), listTools().map((t) => t.name).sort());
  const never = stage.toolbox.groups.find((g) => g.permissionClass === "Never");
  assert.ok(never.tools.some((t) => t.name === "disable-gate"));
  assert.ok(never.tools.every((t) => t.tier === 3));
});

test("architecture strip: the six steps of Addendum E §3, ending in You approve", () => {
  const stage = buildStageState(null, []);
  assert.deepEqual(stage.architecture.map((s) => s.label), [
    "Chief of Staff", "Team leads", "Specialist bots", "Shared memory", "Verification", "You approve",
  ]);
});
