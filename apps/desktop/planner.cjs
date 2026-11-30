"use strict";
/**
 * Robot Orchestra 0.8 — the Planner (Master Blueprint Part 2.2).
 *
 * The Composer grown up. The Composer (composer.cjs) decides HOW a
 * list job runs; the Planner takes any job — a list, or an open-ended
 * job decomposed into steps by the brain — and produces the visible
 * plan the whole product hangs off:
 *
 *   steps[]: { index, title, brief, tool, owner, estimatedCalls,
 *              tier, after[] }   — order, owner, cost and approval
 *              tier are on every step FROM THE START (Part 6.3).
 *   totals:  estimatedCalls = the sum of the step estimates;
 *            effectiveBudget = ceil(estimate * 1.1) — the Composer's
 *            math, unchanged, so the two planners can never drift.
 *   gates:   needsGate when effectiveBudget > 20 (the standing line);
 *            withinBudget checked against the job's own budget;
 *            a Tier 3 (Never) step blocks the whole plan — no
 *            approval can cure it (Part 6.3).
 *
 * Step sources, in order: caller-supplied steps (the brain's
 * decomposition — its word is final) → a list job decomposes to one
 * step per item, owner agent-N, exactly like a fan-out plan → a BATCH
 * job is one deterministic step owned by the batch runner → a bare
 * open-ended job is one step owned by Roboto.
 *
 * Tier classification is the tool registry's (tools.cjs): Read/Draft
 * -> Tier 1, Act -> Tier 2, Never -> Tier 3, and a step with no
 * declared tool — or an unknown one — fails closed at Tier 2.
 *
 * Dependencies: a step's `after` may only point BACKWARDS (to lower
 * indexes). Plan order is therefore executable exactly as written;
 * forward references and cycles are refused at plan time.
 *
 * This module is pure: no I/O, no execution. Persistence and
 * execution live in plan-runner.cjs.
 */
const crypto = require("crypto");
const { parseJob, routeJob, GATE_THRESHOLD, BRIEF_MAX } = require("./composer.cjs");
const { getTool, tierForTool } = require("./tools.cjs");

function planIdFor(jobText, steps) {
  const h = crypto.createHash("sha256")
    .update(String(jobText) + "\n" + steps.map((s) => `${s.title}|${s.tool || ""}`).join("\n"))
    .digest("hex");
  return "plan-" + h.slice(0, 10);
}

function normaliseStep(raw, index, fallbackOwner) {
  if (!raw || typeof raw !== "object") throw new Error(`step ${index}: not an object`);
  const title = String(raw.title || "").trim();
  if (!title) throw new Error(`step ${index}: title is required`);
  const tool = raw.tool === undefined || raw.tool === null ? null : String(raw.tool);
  let estimatedCalls;
  if (raw.estimatedCalls !== undefined) {
    if (!Number.isInteger(raw.estimatedCalls) || raw.estimatedCalls < 1) {
      throw new Error(`step ${index}: estimatedCalls must be a positive integer`);
    }
    estimatedCalls = raw.estimatedCalls;
  } else {
    const t = tool ? getTool(tool) : null;
    estimatedCalls = t ? t.budgetCost : 1;
  }
  const after = raw.after === undefined ? [] : raw.after;
  if (!Array.isArray(after)) throw new Error(`step ${index}: after must be an array of step indexes`);
  for (const a of after) {
    if (!Number.isInteger(a) || a < 0 || a >= index) {
      throw new Error(`step ${index}: after entries must point backwards to earlier steps (got ${a})`);
    }
  }
  return {
    index,
    title,
    brief: title.slice(0, BRIEF_MAX),
    tool,
    owner: raw.owner ? String(raw.owner) : fallbackOwner,
    estimatedCalls,
    tier: tierForTool(tool),
    after: [...after],
  };
}

function deriveSteps(jobText, opts) {
  if (opts.steps !== undefined) {
    if (!Array.isArray(opts.steps) || opts.steps.length === 0) {
      throw new Error("steps must be a non-empty array when supplied");
    }
    return opts.steps.map((s, i) => normaliseStep(s, i, "roboto"));
  }
  const { route, instruction, items } = routeJob(jobText);
  if (route === "BATCH") {
    return [normaliseStep({ title: instruction, tool: "agent-task", owner: "batch-runner", estimatedCalls: 1 }, 0, "batch-runner")];
  }
  if (items.length > 1) {
    return items.map((item, i) => normaliseStep({ title: String(item), tool: "agent-task" }, i, `agent-${i + 1}`));
  }
  return [normaliseStep({ title: instruction, tool: "agent-task" }, 0, "roboto")];
}

/**
 * Build a plan. opts: { steps?, jobBudget? }
 * jobBudget is the job's own call budget from intake; when omitted,
 * the job's budget is the plan's effective budget (withinBudget).
 */
function createPlan(jobText, opts) {
  const o = opts || {};
  const job = String(jobText || "").trim();
  if (!job) throw new Error("job text is required");
  if (o.jobBudget !== undefined && (!Number.isInteger(o.jobBudget) || o.jobBudget < 1)) {
    throw new Error("jobBudget must be a positive integer");
  }
  const { route, instruction } = routeJob(job);
  const steps = deriveSteps(job, o);
  const estimatedCalls = steps.reduce((a, s) => a + s.estimatedCalls, 0);
  const effectiveBudget = Math.ceil(estimatedCalls * 1.1);
  const jobBudget = o.jobBudget !== undefined ? o.jobBudget : effectiveBudget;
  const withinBudget = effectiveBudget <= jobBudget;
  const needsGate = effectiveBudget > GATE_THRESHOLD;
  const hasNeverSteps = steps.some((s) => s.tier === 3);
  const status = hasNeverSteps ? "BLOCKED-NEVER"
    : !withinBudget ? "OVER-BUDGET"
    : needsGate ? "AWAITING-APPROVAL"
    : "READY";
  return {
    planId: planIdFor(job, steps),
    kind: "planner-plan",
    job,
    instruction,
    route,
    steps,
    estimatedCalls,
    effectiveBudget,
    jobBudget,
    withinBudget,
    needsGate,
    hasNeverSteps,
    failurePolicy: "COLLECT",
    status,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Structural re-validation of a plan (used before a SAVED plan is
 * trusted on resume — a corrupted or tampered plan fails closed).
 * Totals and tiers are recomputed, never taken on faith.
 */
function validatePlan(plan) {
  const errors = [];
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return { ok: false, errors: ["plan is not an object"] };
  }
  if (typeof plan.planId !== "string" || !plan.planId) errors.push("planId missing");
  if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
    errors.push("steps missing or empty");
    return { ok: false, errors };
  }
  let sum = 0;
  plan.steps.forEach((s, i) => {
    if (!s || typeof s !== "object") { errors.push(`step ${i}: not an object`); return; }
    if (s.index !== i) errors.push(`step ${i}: index mismatch`);
    if (typeof s.title !== "string" || !s.title) errors.push(`step ${i}: title missing`);
    if (typeof s.owner !== "string" || !s.owner) errors.push(`step ${i}: owner missing`);
    if (!Number.isInteger(s.estimatedCalls) || s.estimatedCalls < 0) errors.push(`step ${i}: estimatedCalls invalid`);
    else sum += s.estimatedCalls;
    if (![1, 2, 3].includes(s.tier)) errors.push(`step ${i}: tier invalid`);
    else if (s.tier !== tierForTool(s.tool)) errors.push(`step ${i}: tier does not match its tool (tampered?)`);
    if (!Array.isArray(s.after)) errors.push(`step ${i}: after invalid`);
    else for (const a of s.after) {
      if (!Number.isInteger(a) || a < 0 || a >= i) errors.push(`step ${i}: after must point backwards`);
    }
  });
  if (plan.estimatedCalls !== sum) errors.push(`estimatedCalls ${plan.estimatedCalls} != step sum ${sum}`);
  if (plan.effectiveBudget !== Math.ceil(sum * 1.1)) errors.push("effectiveBudget does not match the estimate math");
  if (plan.needsGate !== (Math.ceil(sum * 1.1) > GATE_THRESHOLD)) errors.push("needsGate does not match the gate threshold");
  if (plan.hasNeverSteps !== plan.steps.some((s) => s.tier === 3)) errors.push("hasNeverSteps does not match the steps");
  return { ok: errors.length === 0, errors };
}

module.exports = { createPlan, validatePlan, planIdFor };
