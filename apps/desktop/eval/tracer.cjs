"use strict";
/**
 * Robot Orchestra — Eval & Tracing Harness: the tracer.
 *
 * Emits one structured JSON trace per agent run, in the shape Kevin's
 * V2 blueprint requires: run_id, parent_run_id, exact model name,
 * input/output token counts, execution duration, and the full tool
 * execution graph.
 *
 * Design rules (non-negotiable):
 *  - ADDITIVE ONLY. The tracer observes a finished run; it never
 *    changes engine behavior. main.cjs calls it inside try/catch and
 *    only when ROBOT_ORCHESTRA_TRACE_DIR is set — with the env var
 *    unset, this module is never even instantiated.
 *  - NEVER FABRICATE. Where the engine cannot supply a field, the
 *    trace carries null plus a "source" note saying exactly why.
 *    Since the V2 token-accounting change, the provider clients DO
 *    return usage (Ollama prompt_eval_count/eval_count via
 *    chatOllamaDetailed(), provider usage via models.cjs chat());
 *    main.cjs accumulates it per run and passes it in as input.usage.
 *    A run whose calls returned no usage still traces tokens as null
 *    with the unavailable note — the tracer never invents a count.
 *  - Cost follows the same rule: local Ollama inference and the
 *    deterministic batch runner have no metered per-run charge, so
 *    cost is a measured 0 with a source note. A cloud-provider run is
 *    priced from its real token counts × eval/pricing.cjs; without
 *    usage or a table price it reports null, never a guess.
 */
const fs = require("fs");
const path = require("path");
const { costForUsage } = require("./pricing.cjs");

const TOKEN_SOURCE =
  "unavailable: this run's model calls returned no provider usage (a client that reports no usage yields null, per the V2 token-accounting contract)";
const TOKEN_SOURCE_MEASURED =
  "provider-reported token usage, accumulated by main.cjs from chatOllamaDetailed() / models.cjs chat() (V2 token accounting)";

function splitModel(rawModel) {
  if (!rawModel) return null;
  const raw = String(rawModel);
  const sep = raw.indexOf(":");
  if (sep <= 0) return { raw, provider: null, name: raw };
  return { raw, provider: raw.slice(0, sep), name: raw.slice(sep + 1) };
}

function batchVerb(plan) {
  return (String(plan.instruction || "").trim().split(/\s+/)[0] || "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

/** Tool name for one executed item, by route. */
function toolForItem(plan, result) {
  if (plan.route === "BATCH") {
    if (result && result.status === "BLOCKED") return "batch.blocked";
    return "batch." + (batchVerb(plan) || "op");
  }
  return "fanout.agent-call";
}

/**
 * Build the trace object for one finished (or refused) run.
 * input: { plan, summary, journal?, model?, parentRunId?, usage?,
 *          startedAt, endedAt }
 * journal entries (when supplied) provide per-item timestamps.
 * usage is the run's accumulated provider-reported token counts
 * ({ input, output }) or null when no call reported usage.
 */
function buildTrace(input) {
  const plan = input.plan || {};
  const summary = input.summary || {};
  const journal = Array.isArray(input.journal) ? input.journal : [];
  const model = splitModel(input.model);
  const startedAt = input.startedAt || null;
  const endedAt = input.endedAt || null;
  const durationMs =
    typeof startedAt === "number" && typeof endedAt === "number"
      ? Math.max(0, endedAt - startedAt)
      : null;

  // Per-item timing from the journal, when the runner wrote one.
  const itemStart = new Map();
  const itemEnd = new Map();
  for (const e of journal) {
    if (e.type === "item-start") itemStart.set(e.index, e.t || null);
    if (e.type === "item-result") itemEnd.set(e.index, e.t || null);
  }

  const results = Array.isArray(summary.results) ? summary.results : [];
  const nodes = [
    {
      id: "compose",
      tool: "composer.compose",
      status: "OK",
      route: plan.route || null,
      started_at: startedAt ? new Date(startedAt).toISOString() : null,
      ended_at: null,
    },
  ];
  const edges = [];
  if (summary.status === "NEEDS-APPROVAL") {
    nodes.push({
      id: "gate",
      tool: "gate.needs-approval",
      status: "BLOCKED",
      started_at: null,
      ended_at: endedAt ? new Date(endedAt).toISOString() : null,
    });
    edges.push(["compose", "gate"]);
  }
  results.forEach((result, i) => {
    const planItem = (plan.items || [])[i] || {};
    const id = "item-" + i;
    nodes.push({
      id,
      tool: toolForItem(plan, result),
      agent_id: planItem.agentId || null,
      item_index: typeof planItem.index === "number" ? planItem.index : i,
      item: result ? result.item : planItem.item || null,
      status: result ? result.status : null,
      summary: result ? result.summary || "" : "",
      error_code: result && result.error ? result.error.code : null,
      started_at: itemStart.get(i) || null,
      ended_at: itemEnd.get(i) || null,
    });
    edges.push(["compose", id]);
  });
  if (summary.status === "PAUSED-BUDGET") {
    nodes.push({
      id: "pause",
      tool: "run.pause-budget",
      status: "PAUSED",
      started_at: null,
      ended_at: endedAt ? new Date(endedAt).toISOString() : null,
    });
    edges.push(["compose", "pause"]);
  }

  const artifacts = [];
  results.forEach((result, i) => {
    for (const name of (result && result.artifacts) || []) {
      artifacts.push(
        plan.route === "BATCH"
          ? String(name)
          : `runs/${plan.planId}/item-${String(i + 1).padStart(3, "0")}/${name}`,
      );
    }
    for (const ev of (result && result.evidence) || []) artifacts.push(String(ev));
  });

  // Token accounting (V2): input.usage is the run's accumulated
  // provider-reported usage, or null when no call reported any.
  const usage =
    input.usage &&
    typeof input.usage.input === "number" &&
    typeof input.usage.output === "number"
      ? { input: input.usage.input, output: input.usage.output }
      : null;
  const tokens = usage
    ? { input: usage.input, output: usage.output, source: TOKEN_SOURCE_MEASURED }
    : { input: null, output: null, source: TOKEN_SOURCE };

  let cost;
  if (!model) {
    cost = {
      value_usd: 0,
      source:
        "no model calls: deterministic local execution (batch runner) or a plan that never dispatched",
    };
  } else if (model.provider === "ollama") {
    cost = {
      value_usd: 0,
      source: "local Ollama inference: no metered per-token charge",
    };
  } else if (usage) {
    const priced = costForUsage(model.provider, model.name, usage);
    cost = priced !== null
      ? {
          value_usd: priced,
          source: `computed from provider-reported tokens × the list-price table in eval/pricing.cjs (${model.provider}:${model.name})`,
        }
      : {
          value_usd: null,
          source: `cloud provider run: tokens were measured but eval/pricing.cjs has no price for ${model.provider}:${model.name}, so cost cannot be measured`,
        };
  } else {
    cost = {
      value_usd: null,
      source:
        "cloud provider run: this run's model calls returned no usage, so cost cannot be measured",
    };
  }

  return {
    trace_version: 1,
    emitted_by: "robot-orchestra-tracer",
    run_id: plan.planId || null,
    parent_run_id: input.parentRunId || null,
    route: plan.route || null,
    status: summary.status || (summary.ran === false ? "NOT-RUN" : null),
    model,
    tokens,
    cost_usd: cost,
    started_at: startedAt ? new Date(startedAt).toISOString() : null,
    ended_at: endedAt ? new Date(endedAt).toISOString() : null,
    duration_ms: durationMs,
    budget: {
      estimated_calls: typeof plan.estimatedCalls === "number" ? plan.estimatedCalls : null,
      effective_budget: typeof plan.effectiveBudget === "number" ? plan.effectiveBudget : null,
      calls_used: typeof summary.callsUsed === "number" ? summary.callsUsed : null,
      needs_gate: !!plan.needsGate,
    },
    tool_graph: { nodes, edges },
    artifacts,
    results_summary: {
      total: typeof summary.total === "number" ? summary.total : results.length,
      failed: typeof summary.failed === "number" ? summary.failed : null,
      blocked: typeof summary.blocked === "number" ? summary.blocked : null,
    },
  };
}

function createTracer(options) {
  const opts = options || {};
  if (!opts.dir) throw new Error("tracer needs a dir");
  const dir = path.resolve(opts.dir);
  fs.mkdirSync(dir, { recursive: true });

  function recordRun(input) {
    const trace = buildTrace(input);
    if (!trace.run_id) return trace;
    const file = path.join(dir, `trace-${trace.run_id}.json`);
    fs.writeFileSync(file, JSON.stringify(trace, null, 2));
    return trace;
  }

  return { recordRun, buildTrace, dir };
}

module.exports = { createTracer, buildTrace, TOKEN_SOURCE };
