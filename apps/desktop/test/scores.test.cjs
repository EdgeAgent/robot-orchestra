"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { composePlan } = require("../composer.cjs");
const { createScoreStore, slugFor } = require("../scores.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-scores-"));
const listJob = (n) => "Research each:\n" + Array.from({ length: n }, (_, i) => `- Item ${i + 1}`).join("\n");

test("slug: names become safe file names", () => {
  assert.equal(slugFor("Monday Leads Sweep!"), "monday-leads-sweep");
});
test("save / list / load roundtrip keeps plan + schedule", () => {
  const store = createScoreStore({ baseDir: tmp() });
  const plan = composePlan(listJob(12));
  const saved = store.save(plan, { name: "Monday Sweep", schedule: "Mondays 08:00" });
  assert.equal(saved.items.length, 12);
  assert.equal(saved.needsGate, false);
  const listed = store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].schedule, "Mondays 08:00");
  const loaded = store.load("Monday Sweep");
  assert.equal(loaded.instruction, plan.instruction);
  assert.equal(store.remove("Monday Sweep"), true);
  assert.equal(store.list().length, 0);
});
test("a gated plan stays gated inside its Score", () => {
  const store = createScoreStore({ baseDir: tmp() });
  const saved = store.save(composePlan(listJob(25)), { name: "Big One" });
  assert.equal(saved.needsGate, true);
});

test("jobTextForScore rebuilds a runnable job that composes to the same items", () => {
  const { jobTextForScore } = require("../scores.cjs");
  const { composePlan } = require("../composer.cjs");
  const text = jobTextForScore({
    instruction: "Write a one-line tagline for each fruit",
    items: ["apples", "bananas", "cherries", "dates", "elderberries"],
  });
  const plan = composePlan(text);
  assert.equal(plan.route, "FAN-OUT");
  assert.deepEqual(plan.items.map((i) => i.item), ["apples", "bananas", "cherries", "dates", "elderberries"]);
  assert.equal(jobTextForScore(null), null);
  assert.equal(jobTextForScore({ instruction: "x", items: [] }), null);
});
