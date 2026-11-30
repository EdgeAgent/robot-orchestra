"use strict";
/**
 * Robot Orchestra 0.7.1 — the Composer.
 *
 * Sits between Roboto's brain (brain-state.cjs) and execution
 * (job-runner.cjs / fanout-runner.cjs). Its one job: decide HOW a job
 * runs before anything executes.
 *
 * Routes:
 *  - SINGLE: one job, one agent (what 0.7.0 does).
 *  - FAN-OUT: one agent per item, in parallel, each in its own sandbox.
 *    Offered at 5+ items, mandatory at 10+.
 *  - BATCH: the same deterministic operation applied to many inputs
 *    (rename/convert/copy/...) = one script, never one agent per input.
 *
 * Contracts enforced here:
 *  - Decomposition: one agent per item; an item's brief (<=120 chars)
 *    becomes the agent-screen title, verbatim.
 *  - Structured results: every agent returns the same schema. A result
 *    that does not fit is a FAILURE with code SCHEMA, never a pass.
 *  - Budgets: estimated calls = item count (fan-out) or 1 (single);
 *    effective budget = ceil(estimate * 1.1). Effective budget > 20
 *    means the plan must stop for a fresh user approval (needsGate).
 */
const crypto = require("crypto");

const FANOUT_MIN = 5;
const FANOUT_MANDATORY = 10;
const GATE_THRESHOLD = 20;
const BRIEF_MAX = 120;
const BATCH_VERBS = /^(rename|convert|copy|move|resize|compress|extract|delete|sort|merge|split)\b/i;

function planIdFor(jobText, items) {
  const h = crypto.createHash("sha256").update(String(jobText) + "\n" + items.join("\n")).digest("hex");
  return "plan-" + h.slice(0, 10);
}

/** Extract list items + the instruction from raw job text. */
function parseJob(job) {
  const text = String(job || "").trim();
  const lines = text.split(/\r?\n/);
  const itemLines = [];
  const otherLines = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (m) itemLines.push(m[1].trim());
    else if (line.trim()) otherLines.push(line.trim());
  }
  let items = itemLines.filter(Boolean);
  let instruction = otherLines.join(" ").trim();
  // Inline form: "Instruction: a, b, c" on one line.
  if (items.length === 0 && instruction.includes(":")) {
    const idx = instruction.indexOf(":");
    const tail = instruction.slice(idx + 1);
    if (tail.includes(",")) {
      const parts = tail.split(",").map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        items = parts;
        instruction = instruction.slice(0, idx + 1).replace(/:$/, "").trim();
      }
    }
  }
  if (items.length === 0 && instruction) {
    return { instruction, items: [instruction] };
  }
  return { instruction: instruction || text, items };
}

function looksLikeFileList(items) {
  return items.every((i) => /[./\\]/.test(i) && !/\s{2,}/.test(i));
}

/** Decide the route for a job. Pure function — same input, same route. */
function routeJob(job) {
  const { instruction, items } = parseJob(job);
  if (items.length >= 1 && BATCH_VERBS.test(instruction) && looksLikeFileList(items)) {
    return { route: "BATCH", instruction, items, reason: "same deterministic operation on a file list = one script" };
  }
  if (items.length >= FANOUT_MANDATORY) {
    return { route: "FAN-OUT", instruction, items, reason: `${items.length} items >= ${FANOUT_MANDATORY}: fan-out is mandatory` };
  }
  if (items.length >= FANOUT_MIN) {
    return { route: "FAN-OUT", instruction, items, reason: `${items.length} items >= ${FANOUT_MIN}: fan-out` };
  }
  if (items.length > 1) {
    return { route: "SINGLE", instruction, items, reason: `${items.length} items < ${FANOUT_MIN}: the team handles it as one job` };
  }
  return { route: "SINGLE", instruction, items, reason: "single task" };
}

/** Build the executable plan: per-item briefs, budget math, gate flag. */
function composePlan(job) {
  const { route, instruction, items, reason } = routeJob(job);
  const planItems = items.map((item, i) => ({
    index: i,
    item,
    brief: String(item).slice(0, BRIEF_MAX),
    agentId: "agent-" + (i + 1),
  }));
  const estimatedCalls = route === "FAN-OUT" ? items.length : 1;
  const effectiveBudget = Math.ceil(estimatedCalls * 1.1);
  return {
    planId: planIdFor(job, items),
    route,
    reason,
    instruction,
    items: planItems,
    estimatedCalls,
    effectiveBudget,
    needsGate: effectiveBudget > GATE_THRESHOLD,
    failurePolicy: "COLLECT",
    createdAt: new Date().toISOString(),
  };
}

const RESULT_KEYS = ["item", "status", "summary", "evidence", "artifacts", "error"];

/**
 * The structured-results contract. Returns { ok:true } or
 * { ok:false, code:"SCHEMA", message }. A nonconforming result is a
 * failed item, by design — Roboto never papers over a bad shape.
 */
function validateResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { ok: false, code: "SCHEMA", message: "result is not an object" };
  }
  for (const key of RESULT_KEYS) {
    if (!(key in result)) return { ok: false, code: "SCHEMA", message: `missing key: ${key}` };
  }
  if (typeof result.item !== "string" || !result.item) {
    return { ok: false, code: "SCHEMA", message: "item must be a non-empty string" };
  }
  if (!["OK", "FAILED", "BLOCKED"].includes(result.status)) {
    return { ok: false, code: "SCHEMA", message: "status must be OK, FAILED or BLOCKED" };
  }
  if (typeof result.summary !== "string") {
    return { ok: false, code: "SCHEMA", message: "summary must be a string" };
  }
  if (!Array.isArray(result.evidence) || !Array.isArray(result.artifacts)) {
    return { ok: false, code: "SCHEMA", message: "evidence and artifacts must be arrays" };
  }
  if (result.status === "FAILED" || result.status === "BLOCKED") {
    if (!result.error || typeof result.error.code !== "string" || typeof result.error.message !== "string") {
      return { ok: false, code: "SCHEMA", message: `${result.status} results need error {code, message} — for BLOCKED, the message is the question for the human` };
    }
  }
  return { ok: true };
}

/** Wrap a raw executor outcome into the contract shape. */
function makeResult(item, outcome) {
  if (outcome && outcome.blocked) {
    return {
      item,
      status: "BLOCKED",
      summary: "",
      evidence: [],
      artifacts: [],
      error: { code: "BLOCKED", message: String(outcome.question || "The agent needs input from the human to continue.") },
    };
  }
  if (outcome && outcome.ok) {
    return {
      item,
      status: "OK",
      summary: String(outcome.summary || "done"),
      evidence: Array.isArray(outcome.evidence) ? outcome.evidence : [],
      artifacts: Array.isArray(outcome.artifacts) ? outcome.artifacts : [],
      error: null,
    };
  }
  const err = (outcome && outcome.error) || {};
  return {
    item,
    status: "FAILED",
    summary: "",
    evidence: [],
    artifacts: [],
    error: { code: String(err.code || "EXEC"), message: String(err.message || outcome && outcome.message || "executor failed") },
  };
}

module.exports = {
  FANOUT_MIN, FANOUT_MANDATORY, GATE_THRESHOLD, BRIEF_MAX,
  parseJob, routeJob, composePlan, validateResult, makeResult,
};
