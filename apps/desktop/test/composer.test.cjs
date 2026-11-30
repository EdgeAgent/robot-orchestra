"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseJob, routeJob, composePlan, validateResult, makeResult } = require("../composer.cjs");

const listJob = (n) => "Research each company:\n" + Array.from({ length: n }, (_, i) => `- Company ${i + 1}`).join("\n");

test("routing: 12 items fan out (mandatory at 10+)", () => {
  assert.equal(routeJob(listJob(12)).route, "FAN-OUT");
});
test("routing: 5 items fan out", () => {
  assert.equal(routeJob(listJob(5)).route, "FAN-OUT");
});
test("routing: 3 items stay single", () => {
  assert.equal(routeJob(listJob(3)).route, "SINGLE");
});
test("routing: one task is single", () => {
  assert.equal(routeJob("Write a haiku about rain").route, "SINGLE");
});
test("routing: deterministic op on a file list is a batch", () => {
  const job = "Rename:\n- a.txt\n- b.txt\n- c.txt\n- d.txt\n- e.txt\n- f.txt";
  assert.equal(routeJob(job).route, "BATCH");
});
test("routing: inline comma list parses", () => {
  const { items } = parseJob("Summarize: Alpha, Beta, Gamma, Delta, Epsilon, Zeta");
  assert.equal(items.length, 6);
});
test("plan: briefs capped at 120 chars, agent ids assigned", () => {
  const plan = composePlan("Do:\n- " + "x".repeat(200) + "\n- b\n- c\n- d\n- e");
  assert.equal(plan.items[0].brief.length, 120);
  assert.equal(plan.items[4].agentId, "agent-5");
});
test("plan: budget math — effective = ceil(estimate * 1.1)", () => {
  assert.equal(composePlan(listJob(12)).effectiveBudget, 14);
  assert.equal(composePlan(listJob(10)).effectiveBudget, 11);
});
test("plan: gate flag over 20 effective calls", () => {
  assert.equal(composePlan(listJob(25)).needsGate, true);
  assert.equal(composePlan(listJob(12)).needsGate, false);
});
test("schema: a conforming result passes", () => {
  assert.equal(validateResult(makeResult("x", { ok: true, summary: "done" })).ok, true);
});
test("schema: missing keys fail with SCHEMA", () => {
  const v = validateResult({ item: "x", status: "OK" });
  assert.equal(v.ok, false); assert.equal(v.code, "SCHEMA");
});
test("schema: FAILED without error detail fails", () => {
  const v = validateResult({ item: "x", status: "FAILED", summary: "", evidence: [], artifacts: [], error: null });
  assert.equal(v.ok, false);
});
