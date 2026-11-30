"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getTool, listTools, tierForTool, tierForClass, PERMISSION_CLASSES } = require("../tools.cjs");

test("registry: every tool declares name, permission class and budget cost", () => {
  const tools = listTools();
  assert.ok(tools.length >= 10, "registry should cover the Part 2.4 tool layer");
  for (const t of tools) {
    assert.equal(typeof t.name, "string");
    assert.ok(t.name.length > 0);
    assert.ok(PERMISSION_CLASSES.includes(t.permissionClass), `${t.name} has a known permission class`);
    assert.equal(typeof t.budgetCost, "number");
    assert.ok(t.budgetCost >= 0, `${t.name} budget cost is non-negative`);
  }
});

test("registry: tool names are unique", () => {
  const names = listTools().map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
});

test("registry: read-class tools of the Part 2.4 layer exist", () => {
  for (const name of ["web-read", "web-search", "file-read", "agent-task", "scout-research"]) {
    const t = getTool(name);
    assert.ok(t, `${name} exists`);
    assert.equal(t.permissionClass, "Read");
  }
});

test("tiers: Read and Draft classify Tier 1 (Auto)", () => {
  assert.equal(tierForClass("Read"), 1);
  assert.equal(tierForClass("Draft"), 1);
  assert.equal(tierForTool("web-read"), 1);
  assert.equal(tierForTool("draft-message"), 1);
});

test("tiers: Act classifies Tier 2 (Gate)", () => {
  assert.equal(tierForClass("Act"), 2);
  for (const name of ["send-message", "post-public", "merge-pr", "file-delete", "create-event", "shell-run"]) {
    assert.equal(tierForTool(name), 2, `${name} is Tier 2`);
  }
});

test("tiers: the Part 6.3 hard-deny actions classify Tier 3 (Never)", () => {
  assert.equal(tierForClass("Never"), 3);
  for (const name of ["reveal-credential", "transmit-credential", "widen-permissions", "disable-gate", "disable-budget", "disable-journal", "self-approve", "exfiltrate-data"]) {
    const t = getTool(name);
    assert.ok(t, `${name} exists in the registry so it can be refused by name`);
    assert.equal(t.permissionClass, "Never");
    assert.equal(tierForTool(name), 3);
  }
});

test("tiers: an unknown tool fails closed at Tier 2, never Tier 1", () => {
  assert.equal(getTool("no-such-tool"), null);
  assert.equal(tierForTool("no-such-tool"), 2);
  assert.equal(tierForTool(""), 2);
  assert.equal(tierForTool(undefined), 2);
});

test("registry: listing tools never exposes credential values", () => {
  // Descriptions may NAME credentials (the deny list does, on purpose);
  // the rule (Part 6.4) is that no credential VALUE is ever returned.
  const text = JSON.stringify(listTools());
  assert.ok(!/(sk-[A-Za-z0-9]|ghp_[A-Za-z0-9]|AKIA[0-9A-Z]{16}|[A-Fa-f0-9]{32,})/.test(text), "no secret-shaped values in the registry listing");
  for (const t of listTools()) {
    assert.deepEqual(Object.keys(t).sort(), ["budgetCost", "description", "name", "permissionClass"], `${t.name} carries metadata only`);
  }
});
