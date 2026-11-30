"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { composePlan } = require("../composer.cjs");
const { createFanoutRunner } = require("../fanout-runner.cjs");
const { createBatchRunner } = require("../batch-runner.cjs");
const { createScoreStore, parseSchedule } = require("../scores.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-gaps-"));
const listJob = (n) => "Research each:\n" + Array.from({ length: n }, (_, i) => `- Item ${i + 1}`).join("\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("fresh re-run executes again; resume (fresh:false) replays instead", async () => {
  let calls = 0;
  const runner = createFanoutRunner({ baseDir: tmp(), executor: async () => { calls += 1; return { ok: true, summary: "x" }; } });
  const plan = composePlan(listJob(6));
  await runner.run(plan, { fresh: true });
  assert.equal(calls, 6);
  await runner.run(plan, { fresh: false });
  assert.equal(calls, 6, "resume must not re-run finished items");
  await runner.run(plan, { fresh: true });
  assert.equal(calls, 12, "a fresh submission of the same job must execute for real");
});

test("wall-clock: no new item starts after the start deadline", async () => {
  const runner = createFanoutRunner({ baseDir: tmp(), wallClockMs: 0, executor: async () => { await sleep(10); return { ok: true, summary: "x" }; } });
  const res = await runner.run(composePlan(listJob(6)));
  assert.equal(res.status, "PAUSED-TIME");
  assert.ok(res.results.length < 6);
});

test("batch: copy lands in batch-output inside the work dir", async () => {
  const base = tmp(); const work = path.join(base, "work"); fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, "a.txt"), "hello");
  fs.writeFileSync(path.join(work, "b.txt"), "world");
  const runner = createBatchRunner({ baseDir: base, workDir: work });
  const plan = composePlan("Copy:\n- a.txt\n- b.txt");
  assert.equal(plan.route, "BATCH");
  const res = await runner.run(plan);
  assert.equal(res.status, "COMPLETED");
  assert.equal(fs.readFileSync(path.join(work, "batch-output", "a.txt"), "utf8"), "hello");
});

test("batch: rename applies the prefix; an escaping path fails as ESCAPE, batch survives", async () => {
  const base = tmp(); const work = path.join(base, "work"); fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, "keep.txt"), "x");
  const runner = createBatchRunner({ baseDir: base, workDir: work });
  const res = await runner.run(composePlan("Rename:\n- keep.txt\n- ../outside.txt"));
  assert.equal(fs.existsSync(path.join(work, "renamed-keep.txt")), true);
  assert.equal(res.results[1].error.code, "ESCAPE");
  assert.equal(res.status, "COMPLETED");
});

test("batch: an unsupported operation BLOCKS with a question instead of improvising", async () => {
  const base = tmp(); const work = path.join(base, "work"); fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(work, "a.txt"), "x");
  const runner = createBatchRunner({ baseDir: base, workDir: work });
  const res = await runner.run(composePlan("Convert:\n- a.txt"));
  assert.equal(res.status, "NEEDS-INPUT");
  assert.equal(res.results[0].status, "BLOCKED");
});

test("schedule parsing: weekly, daily, weekdays, garbage", () => {
  assert.deepEqual(parseSchedule("Mondays 08:00"), { kind: "weekly", weekday: 1, hour: 8, minute: 0 });
  assert.deepEqual(parseSchedule("daily 09:30"), { kind: "daily", hour: 9, minute: 30 });
  assert.deepEqual(parseSchedule("weekdays 07:15"), { kind: "weekdays", hour: 7, minute: 15 });
  assert.equal(parseSchedule("whenever lol"), null);
  assert.equal(parseSchedule(null), null);
});

test("dueScores fires on the right day and time only", () => {
  const store = createScoreStore({ baseDir: tmp() });
  store.save(composePlan(listJob(6)), { name: "Monday Sweep", schedule: "Mondays 08:00" });
  const monday8 = new Date(2026, 10, 9, 8, 0);   // Mon Nov 9, 2026, 08:00 local
  const tuesday8 = new Date(2026, 10, 10, 8, 0); // Tue Nov 10, 2026
  assert.equal(store.dueScores(monday8).length, 1);
  assert.equal(store.dueScores(tuesday8).length, 0);
});
