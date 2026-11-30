"use strict";
// V2 (P2): the price table and the tracer's real-usage path. Prices
// are list prices captured in eval/pricing.cjs; anything unpriced or
// unmeasured stays null — never an estimate dressed as a measurement.
const assert = require("node:assert/strict");
const test = require("node:test");
const { costForUsage, priceFor, PRICE_TABLE } = require("../eval/pricing.cjs");
const { buildTrace } = require("../eval/tracer.cjs");

test("priced cloud model computes cost from usage", () => {
  // claude-sonnet-4-5 list: $3 in / $15 out per 1M tokens.
  const cost = costForUsage("anthropic", "claude-sonnet-4-5", { input: 1000, output: 2000 });
  assert.equal(cost, (1000 * 3 + 2000 * 15) / 1e6);
});

test("unknown model or missing usage yields null, never a guess", () => {
  assert.equal(costForUsage("anthropic", "claude-not-a-model", { input: 1, output: 1 }), null);
  assert.equal(costForUsage("anthropic", "claude-sonnet-4-5", null), null);
  assert.equal(costForUsage("nope", "gpt-5", { input: 1, output: 1 }), null);
  assert.equal(priceFor("ollama", "qwen2.5:0.5b"), null);
  assert.ok(Object.keys(PRICE_TABLE).length >= 8);
});

test("the free OpenRouter route prices at exactly 0", () => {
  assert.equal(costForUsage("openrouter", "openrouter/free", { input: 5000, output: 5000 }), 0);
});

test("tracer emits real tokens and computed cost when usage exists", () => {
  const trace = buildTrace({
    plan: { planId: "p1", route: "FAN-OUT", instruction: "i", items: [{ item: "a" }] },
    summary: { status: "COMPLETED", results: [{ status: "OK", item: "a" }] },
    model: "anthropic:claude-sonnet-4-5",
    usage: { input: 500, output: 1500 },
    startedAt: 1000,
    endedAt: 3000,
  });
  assert.equal(trace.tokens.input, 500);
  assert.equal(trace.tokens.output, 1500);
  assert.match(trace.tokens.source, /provider-reported/);
  assert.equal(trace.cost_usd.value_usd, (500 * 3 + 1500 * 15) / 1e6);
  assert.match(trace.cost_usd.source, /price table/);
  assert.equal(trace.duration_ms, 2000);
  assert.deepEqual(trace.model, { raw: "anthropic:claude-sonnet-4-5", provider: "anthropic", name: "claude-sonnet-4-5" });
});

test("tracer keeps ollama cost at a real 0 with real tokens", () => {
  const trace = buildTrace({
    plan: { planId: "p2", route: "FAN-OUT", instruction: "i", items: [{ item: "a" }] },
    summary: { status: "COMPLETED", results: [] },
    model: "ollama:qwen2.5:0.5b",
    usage: { input: 42, output: 7 },
    startedAt: 0,
    endedAt: 10,
  });
  assert.equal(trace.tokens.input, 42);
  assert.equal(trace.tokens.output, 7);
  assert.equal(trace.cost_usd.value_usd, 0);
  assert.match(trace.cost_usd.source, /no metered per-token charge/);
});

test("tracer records parent_run_id when supplied (P3)", () => {
  const trace = buildTrace({
    plan: { planId: "p3", route: "FAN-OUT", instruction: "i", items: [] },
    summary: { status: "COMPLETED", results: [] },
    parentRunId: "session-abc",
    startedAt: 0,
    endedAt: 1,
  });
  assert.equal(trace.parent_run_id, "session-abc");
});
