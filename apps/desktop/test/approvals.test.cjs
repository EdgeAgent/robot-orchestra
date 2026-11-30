"use strict";
// V2 (P1.6): the approval registry behind the approval pop-up.
// Registering executes nothing; deciding is once-only; an unanswered
// approval expires into "declined" (fail-closed).
const assert = require("node:assert/strict");
const test = require("node:test");
const { createApprovalRegistry } = require("../approvals.cjs");

function freshRegistry(extra = {}) {
  let now = 1000000;
  const registry = createApprovalRegistry({ now: () => now, ...extra });
  return { registry, advance: (ms) => { now += ms; } };
}

test("register stores the plan context and starts pending", () => {
  const { registry } = freshRegistry();
  const record = registry.register({ job: "copy a, b", instruction: "copy", items: 2, effectiveBudget: 26, model: "ollama:qwen" });
  assert.equal(record.status, "pending");
  assert.equal(record.job, "copy a, b");
  assert.equal(record.items, 2);
  assert.equal(record.effectiveBudget, 26);
  assert.ok(record.expiresAt > record.createdAt);
  assert.equal(registry.pending().length, 1);
});

test("registering executes nothing and ids are unique", () => {
  const { registry } = freshRegistry();
  const a = registry.register({ job: "one" });
  const b = registry.register({ job: "two" });
  assert.notEqual(a.id, b.id);
  assert.equal(registry.list().length, 2);
});

test("accept then complete records the outcome", () => {
  const { registry } = freshRegistry();
  const record = registry.register({ job: "big plan" });
  const decided = registry.decide(record.id, "accept");
  assert.equal(decided.status, "accepted");
  const done = registry.complete(record.id, { status: "COMPLETED", planId: "plan-x" });
  assert.equal(done.resultSummary.status, "COMPLETED");
  assert.equal(registry.pending().length, 0);
});

test("decline is terminal and a second decide is refused", () => {
  const { registry } = freshRegistry();
  const record = registry.register({ job: "risky" });
  assert.equal(registry.decide(record.id, "decline").status, "declined");
  assert.equal(registry.decide(record.id, "accept"), null);
  assert.equal(registry.get(record.id).status, "declined");
});

test("an unanswered approval expires into declined (fail-closed)", () => {
  const { registry, advance } = freshRegistry();
  const record = registry.register({ job: "slow" });
  advance(120001);
  assert.equal(registry.pending().length, 0);
  assert.equal(registry.get(record.id).status, "declined");
  assert.equal(registry.decide(record.id, "accept"), null);
});

test("unknown ids decide to null", () => {
  const { registry } = freshRegistry();
  assert.equal(registry.decide("nope", "accept"), null);
  assert.equal(registry.get("nope"), null);
});
