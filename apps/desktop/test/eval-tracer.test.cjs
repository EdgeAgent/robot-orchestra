"use strict";
/** Tracer unit tests: shape, honesty of null fields, tool graph. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createTracer, buildTrace } = require("../eval/tracer.cjs");

const plan = {
  planId: "plan-test0001",
  route: "FAN-OUT",
  instruction: "Write a one-line tagline for each product:",
  items: [{ index: 0, item: "Mug", brief: "Mug", agentId: "agent-1" }],
  estimatedCalls: 1,
  effectiveBudget: 2,
  needsGate: false,
};

test("trace carries the blueprint fields and never fabricates tokens", () => {
  const trace = buildTrace({
    plan,
    summary: { status: "COMPLETED", callsUsed: 1, total: 1, failed: 0, blocked: 0, results: [{ item: "Mug", status: "OK", summary: "A mug.", evidence: [], artifacts: ["output.txt"], error: null }] },
    journal: [
      { t: "2026-11-15T00:00:00.000Z", type: "item-start", index: 0 },
      { t: "2026-11-15T00:00:01.000Z", type: "item-result", index: 0 },
    ],
    model: "ollama:qwen2.5:0.5b",
    startedAt: 1000,
    endedAt: 2500,
  });
  assert.equal(trace.run_id, "plan-test0001");
  assert.equal(trace.parent_run_id, null);
  assert.deepEqual(trace.model, { raw: "ollama:qwen2.5:0.5b", provider: "ollama", name: "qwen2.5:0.5b" });
  assert.equal(trace.tokens.input, null);
  assert.equal(trace.tokens.output, null);
  assert.match(trace.tokens.source, /unavailable/);
  assert.equal(trace.cost_usd.value_usd, 0);
  assert.equal(trace.duration_ms, 1500);
  assert.deepEqual(trace.tool_graph.nodes.map((n) => n.tool), ["composer.compose", "fanout.agent-call"]);
  assert.deepEqual(trace.artifacts, ["runs/plan-test0001/item-001/output.txt"]);
});

test("gated run traces the gate node and no item calls", () => {
  const trace = buildTrace({
    plan: { ...plan, needsGate: true, effectiveBudget: 21 },
    summary: { status: "NEEDS-APPROVAL", results: [] },
    model: "ollama:qwen2.5:0.5b",
    startedAt: 0,
    endedAt: 5,
  });
  assert.deepEqual(trace.tool_graph.nodes.map((n) => n.tool), ["composer.compose", "gate.needs-approval"]);
  assert.equal(trace.budget.needs_gate, true);
});

test("cloud model cost is null, never invented", () => {
  const trace = buildTrace({
    plan,
    summary: { status: "COMPLETED", results: [] },
    model: "anthropic:claude-sonnet-4-5",
    startedAt: 0,
    endedAt: 5,
  });
  assert.equal(trace.cost_usd.value_usd, null);
  assert.match(trace.cost_usd.source, /cannot be measured/);
});

test("recordRun writes one JSON file per run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-tracer-"));
  const tracer = createTracer({ dir });
  tracer.recordRun({ plan, summary: { status: "COMPLETED", results: [] }, startedAt: 0, endedAt: 1 });
  const file = path.join(dir, "trace-plan-test0001.json");
  assert.ok(fs.existsSync(file));
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).run_id, "plan-test0001");
  fs.rmSync(dir, { recursive: true, force: true });
});
