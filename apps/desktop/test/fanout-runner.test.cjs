"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { composePlan } = require("../composer.cjs");
const { createFanoutRunner } = require("../fanout-runner.cjs");
const { boardFromRun } = require("../run-board.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-fanout-"));
const listJob = (n) => "Research each:\n" + Array.from({ length: n }, (_, i) => `- Item ${i + 1}`).join("\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("fan-out runs in parallel: 12 items x 300ms finish well under serial time", async () => {
  let active = 0, maxActive = 0;
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async () => {
    active += 1; maxActive = Math.max(maxActive, active);
    await sleep(300); active -= 1;
    return { ok: true, summary: "done" };
  } });
  const t0 = Date.now();
  const res = await runner.run(composePlan(listJob(12)));
  const elapsed = Date.now() - t0;
  assert.equal(res.status, "COMPLETED");
  assert.equal(res.results.length, 12);
  assert.ok(elapsed < 1800, `elapsed ${elapsed}ms — serial would be ~3600ms`);
  assert.ok(maxActive >= 10, `max concurrent agents ${maxActive}`);
});

test("COLLECT: one failing item is banked, the run still completes", async () => {
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async ({ planItem }) => {
    if (planItem.index === 3) throw new Error("boom");
    return { ok: true, summary: "fine" };
  } });
  const res = await runner.run(composePlan(listJob(6)));
  assert.equal(res.status, "COMPLETED");
  assert.equal(res.failed, 1);
  assert.equal(res.results.find((r) => r.item === "Item 4").error.code, "EXEC");
});

test("gate: a >20-call plan does not run without approval", async () => {
  let calls = 0;
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async () => { calls += 1; return { ok: true, summary: "x" }; } });
  const plan = composePlan(listJob(25));
  const blocked = await runner.run(plan);
  assert.equal(blocked.status, "NEEDS-APPROVAL");
  assert.equal(calls, 0);
  const ok = await runner.run(plan, { approved: true });
  assert.equal(ok.status, "COMPLETED");
  assert.equal(calls, 25);
});

test("budget exhaustion PAUSES; resume replays the journal with no re-runs", async () => {
  let calls = 0;
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async () => { calls += 1; await sleep(20); return { ok: true, summary: "x" }; } });
  const plan = composePlan(listJob(12)); // effective budget 14
  const first = await runner.run(plan, { budgetCap: 5 });
  assert.equal(first.status, "PAUSED-BUDGET");
  assert.equal(first.results.length, 5);
  assert.equal(calls, 5);
  const resumed = await runner.run(plan, { budgetCap: 14 });
  assert.equal(resumed.status, "COMPLETED");
  assert.equal(resumed.results.length, 12);
  assert.equal(calls, 12, "finished items must never re-run on resume");
});

test("sandbox: hostile item text cannot escape the run directory", async () => {
  const base = tmp();
  const runner = createFanoutRunner({ baseDir: base, executor: async ({ dir }) => {
    fs.writeFileSync(path.join(dir, "out.txt"), "safe");
    return { ok: true, summary: "x", artifacts: ["out.txt"] };
  } });
  const job = "Do:\n- ../../evil\n- ../escape\n- a\n- b\n- c\n- d";
  const res = await runner.run(composePlan(job));
  assert.equal(res.status, "COMPLETED");
  assert.equal(fs.existsSync(path.join(base, "evil")), false);
  assert.equal(fs.existsSync(path.join(path.dirname(base), "evil")), false);
});

test("artifacts: a claimed artifact that does not exist fails the item", async () => {
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async () => ({ ok: true, summary: "x", artifacts: ["ghost.txt"] }) });
  const res = await runner.run(composePlan(listJob(5)));
  assert.equal(res.failed, 5);
  assert.equal(res.results[0].error.code, "ARTIFACT");
});

test("run board derives from the journal: route, budget, progress", async () => {
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async () => ({ ok: true, summary: "x" }) });
  const plan = composePlan(listJob(12));
  await runner.run(plan);
  const board = boardFromRun(plan, runner.readJournal(plan.planId));
  assert.equal(board.route, "FAN-OUT");
  assert.equal(board.state, "COMPLETED");
  assert.equal(board.budgetCap, 14);
  assert.equal(board.progress.done, 12);
});
