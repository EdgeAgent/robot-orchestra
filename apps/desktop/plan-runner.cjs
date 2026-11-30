"use strict";
/**
 * Robot Orchestra 0.8 — the plan runner (Master Blueprint Part 2.2,
 * Part 6.3, Part 7).
 *
 * Executes a Planner plan (planner.cjs) step by step, in plan order,
 * with the same enforcement contracts the fan-out runner proved in
 * 0.7.1 — budgets, gates and journals live HERE, in code:
 *
 *  - The plan is persisted with the job (plan.json + journal.jsonl
 *    under runs/<planId>/). On any later run, the SAVED plan wins:
 *    a caller whose plan disagrees with the saved one is refused
 *    (PLAN-INVALID) — killing and resuming follows the saved plan.
 *  - A plan over the 20-call gate line executes NOTHING until an
 *    approval is recorded (decide() or run(..., {approved:true})).
 *  - A decline is recorded in the journal and is final: the job is
 *    declined, zero steps run, and no later approval resurrects it.
 *  - Tier 2 steps are never executed on plan approval alone
 *    (Part 6.3): a Tier 2 step waits for its own recorded step
 *    approval; until then it banks a BLOCKED result with code GATE
 *    and the run reports NEEDS-INPUT.
 *  - Tier 3 steps make the whole plan BLOCKED-NEVER. Approval
 *    cannot cure a Never step.
 *  - Budgets are physics: a step whose estimate would push spend
 *    past the cap does not start; the run PAUSES (never killed,
 *    never failed). Raising the cap past the plan's effective
 *    budget re-gates, exactly like the fan-out runner.
 *  - Resume replays the journal: finished steps never re-run. A
 *    GATE-blocked step re-runs only after its step approval lands.
 *  - Failure policy COLLECT: one step fails, the run continues,
 *    the failure is banked.
 *
 * Execution is sequential in plan order (dependencies only point
 * backwards, so the written order is always executable). Parallel
 * execution of list jobs remains the fan-out runner's domain.
 */
const fs = require("fs");
const path = require("path");
const { validateResult } = require("./composer.cjs");
const { validatePlan } = require("./planner.cjs");
const { assertInside } = require("./fanout-runner.cjs");

function createPlanRunner(options) {
  const opts = options || {};
  if (!opts.baseDir) throw new Error("plan-runner needs a baseDir");
  if (typeof opts.executor !== "function") throw new Error("plan-runner needs an executor function");
  const baseDir = path.resolve(opts.baseDir);
  const executor = opts.executor;
  const perStepTimeoutMs = opts.perStepTimeoutMs === undefined ? 120000 : opts.perStepTimeoutMs;

  function runDir(planId) {
    return assertInside(path.join(baseDir, "runs"), path.join(baseDir, "runs", String(planId)));
  }
  function stepDir(planId, index) {
    const name = "step-" + String(index + 1).padStart(3, "0");
    return assertInside(runDir(planId), path.join(runDir(planId), name));
  }
  function journalPath(planId) { return path.join(runDir(planId), "journal.jsonl"); }
  function planPath(planId) { return path.join(runDir(planId), "plan.json"); }

  function readJournal(planId) {
    try {
      return fs.readFileSync(journalPath(planId), "utf8")
        .split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch { return []; }
  }
  function appendJournal(planId, entry) {
    fs.mkdirSync(runDir(planId), { recursive: true });
    fs.appendFileSync(journalPath(planId), JSON.stringify({ t: new Date().toISOString(), ...entry }) + "\n");
  }

  /** Persist the plan with the job, once. Returns the saved plan. */
  function ensurePersisted(plan) {
    if (fs.existsSync(planPath(plan.planId))) {
      return JSON.parse(fs.readFileSync(planPath(plan.planId), "utf8"));
    }
    fs.mkdirSync(runDir(plan.planId), { recursive: true });
    fs.writeFileSync(planPath(plan.planId), JSON.stringify(plan, null, 2));
    appendJournal(plan.planId, { type: "plan-created", planId: plan.planId, steps: plan.steps.length, estimatedCalls: plan.estimatedCalls, effectiveBudget: plan.effectiveBudget });
    return plan;
  }

  function summary(plan, status, extra) {
    return {
      planId: plan.planId, status, route: plan.route,
      callsUsed: 0, results: [], failed: 0, blocked: 0, total: plan.steps.length,
      ...(extra || {}),
    };
  }

  /**
   * Record the user's decision on a gated plan. Decided exactly
   * once; a decline is final. Returns "accepted" | "declined".
   * Recording a decision executes NOTHING by itself.
   */
  function decide(plan, decision) {
    if (decision !== "accept" && decision !== "decline") {
      throw new Error(`decision must be "accept" or "decline" (got ${decision})`);
    }
    const v = validatePlan(plan);
    if (!v.ok) throw new Error(`cannot decide an invalid plan: ${v.errors.join("; ")}`);
    ensurePersisted(plan);
    const journal = readJournal(plan.planId);
    if (journal.some((e) => e.type === "plan-declined")) return "declined";
    if (journal.some((e) => e.type === "plan-approved")) return "accepted";
    if (decision === "accept") {
      appendJournal(plan.planId, { type: "plan-approved" });
      return "accepted";
    }
    appendJournal(plan.planId, { type: "plan-declined" });
    return "declined";
  }

  /** Record the user's approval of one Tier 2 step (the exact step). */
  function approveStep(plan, index) {
    ensurePersisted(plan);
    const journal = readJournal(plan.planId);
    if (!journal.some((e) => e.type === "step-approved" && e.index === index)) {
      appendJournal(plan.planId, { type: "step-approved", index });
    }
    return readJournal(plan.planId).filter((e) => e.type === "step-approved").map((e) => e.index);
  }

  function finishedSteps(planId) {
    const done = new Map();
    for (const e of readJournal(planId)) {
      if (e.type === "step-result") done.set(e.index, { result: e.result, callsUsed: e.callsUsed || 0 });
    }
    return done;
  }

  async function runStep(plan, step) {
    const dir = stepDir(plan.planId, step.index);
    fs.mkdirSync(dir, { recursive: true });
    appendJournal(plan.planId, { type: "step-start", index: step.index, owner: step.owner, tool: step.tool });
    let outcome;
    let timer = null;
    const controller = new AbortController();
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(Object.assign(new Error("per-step timeout"), { code: "TIMEOUT" }));
        }, perStepTimeoutMs);
        if (typeof timer.unref === "function") timer.unref();
      });
      outcome = await Promise.race([
        executor({ plan, step, dir, agentId: step.owner, signal: controller.signal }),
        timeout,
      ]);
    } catch (err) {
      if (controller.signal.aborted) {
        outcome = { ok: false, error: { code: "TIMEOUT", message: "per-step timeout" } };
      } else {
        outcome = { ok: false, error: { code: err.code || "EXEC", message: String(err.message || err) } };
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
    const callsUsed = outcome && Number.isInteger(outcome.callsUsed) && outcome.callsUsed >= 0
      ? outcome.callsUsed
      : step.estimatedCalls;
    let result;
    if (outcome && outcome.ok) {
      result = { item: step.title, status: "OK", summary: String(outcome.summary || "done"), evidence: Array.isArray(outcome.evidence) ? outcome.evidence : [], artifacts: Array.isArray(outcome.artifacts) ? outcome.artifacts : [], error: null };
    } else {
      const err = (outcome && outcome.error) || {};
      result = { item: step.title, status: "FAILED", summary: "", evidence: [], artifacts: [], error: { code: String(err.code || "EXEC"), message: String(err.message || "executor failed") } };
    }
    result = { index: step.index, ...result, callsUsed };
    const check = validateResult(result);
    if (!check.ok) {
      result = { index: step.index, item: step.title, status: "FAILED", summary: "", evidence: [], artifacts: [], error: { code: "SCHEMA", message: check.message }, callsUsed };
    }
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2));
    appendJournal(plan.planId, { type: "step-result", index: step.index, callsUsed: result.callsUsed, result });
    return result;
  }

  function gateBlockedResult(step) {
    return {
      index: step.index, item: step.title, status: "BLOCKED", summary: "", evidence: [], artifacts: [],
      error: { code: "GATE", message: `Tier 2 step needs its own approval before it runs: "${step.title}" (${step.tool || "undeclared tool"})` },
      callsUsed: 0,
    };
  }

  /**
   * Run (or resume) a plan. opts: { approved?: boolean, budgetCap?: number }
   * Status: COMPLETED, NEEDS-INPUT, PAUSED-BUDGET, NEEDS-APPROVAL,
   * DECLINED, BLOCKED-NEVER, OVER-BUDGET, PLAN-INVALID.
   */
  async function run(planArg, runOpts) {
    const o = runOpts || {};
    // The saved plan wins. A caller whose plan disagrees with the
    // journal's plan fails closed — resume follows the saved plan.
    let plan = planArg;
    if (fs.existsSync(planPath(planArg.planId))) {
      let saved;
      try { saved = JSON.parse(fs.readFileSync(planPath(planArg.planId), "utf8")); } catch { saved = null; }
      if (!saved || !validatePlan(saved).ok) return summary(planArg, "PLAN-INVALID");
      if (JSON.stringify(saved.steps) !== JSON.stringify(planArg.steps)) return summary(planArg, "PLAN-INVALID");
      plan = saved;
    } else {
      const v = validatePlan(plan);
      if (!v.ok) return summary(plan, "PLAN-INVALID");
      ensurePersisted(plan);
    }

    if (plan.hasNeverSteps) return summary(plan, "BLOCKED-NEVER");
    const journal = readJournal(plan.planId);
    if (journal.some((e) => e.type === "plan-declined")) return summary(plan, "DECLINED");

    const cap = o.budgetCap !== undefined ? o.budgetCap : plan.effectiveBudget;
    const approvedFlag = o.approved === true || journal.some((e) => e.type === "plan-approved");
    if (!plan.withinBudget) {
      // The plan does not fit the job's budget: it does not start.
      // The only way forward is an explicitly requested, APPROVED
      // raised cap (a money decision — it re-gates, like the
      // fan-out runner's cap raise). The default cap is the plan's
      // own effective budget, which is NOT a raise request.
      const raised = o.budgetCap !== undefined && o.budgetCap > plan.jobBudget;
      if (!raised) {
        return summary(plan, "OVER-BUDGET", { effectiveBudget: plan.effectiveBudget, jobBudget: plan.jobBudget });
      }
      if (!approvedFlag) {
        return summary(plan, "NEEDS-APPROVAL", { needsGate: true, effectiveBudget: plan.effectiveBudget, requestedCap: cap });
      }
    } else if ((plan.needsGate || cap > plan.effectiveBudget) && !approvedFlag) {
      return summary(plan, "NEEDS-APPROVAL", { needsGate: true, effectiveBudget: plan.effectiveBudget, requestedCap: cap });
    }

    const approvedSteps = new Set(journal.filter((e) => e.type === "step-approved").map((e) => e.index));
    const done = finishedSteps(plan.planId);
    let callsUsed = [...done.values()].reduce((a, d) => a + d.callsUsed, 0);
    const results = [];
    let paused = null;

    for (const step of plan.steps) {
      const prior = done.get(step.index);
      if (prior) {
        const gateBlocked = prior.result.status === "BLOCKED" && prior.result.error && prior.result.error.code === "GATE";
        if (!gateBlocked || !approvedSteps.has(step.index)) {
          results.push(prior.result);
          continue;
        }
        // GATE-blocked and now approved: fall through and execute.
      }
      if (step.tier === 2 && !approvedSteps.has(step.index)) {
        const blocked = gateBlockedResult(step);
        if (!prior) appendJournal(plan.planId, { type: "step-result", index: step.index, callsUsed: 0, result: blocked });
        results.push(blocked);
        continue;
      }
      if (callsUsed + step.estimatedCalls > cap) { paused = "PAUSED-BUDGET"; break; }
      const result = await runStep(plan, step);
      callsUsed += result.callsUsed;
      results.push(result);
    }

    const failed = results.filter((r) => r.status === "FAILED").length;
    const blocked = results.filter((r) => r.status === "BLOCKED").length;
    const allDone = results.length === plan.steps.length;
    const status = !allDone ? (paused || "PAUSED-BUDGET") : blocked > 0 ? "NEEDS-INPUT" : "COMPLETED";
    appendJournal(plan.planId, { type: "run-status", status, callsUsed, failed, blocked });
    return { planId: plan.planId, status, route: plan.route, callsUsed, budgetCap: cap, results, failed, blocked, total: plan.steps.length };
  }

  return { run, decide, approveStep, readJournal, runDir, stepDir, finishedSteps };
}

/**
 * The job report, built from the journal alone (Part 2.8: reports
 * come from traces, not from say-so). No journal -> no claimed
 * results: every step reports PENDING and the status is NOT-RUN.
 */
function buildReport(plan, journalEntries) {
  const entries = Array.isArray(journalEntries) ? journalEntries : [];
  const results = new Map();
  let callsUsed = 0;
  let status = "NOT-RUN";
  const approvals = { plan: null, steps: [] };
  for (const e of entries) {
    if (e.type === "step-result") { results.set(e.index, e.result); callsUsed += e.callsUsed || 0; }
    if (e.type === "run-status") status = e.status;
    if (e.type === "plan-approved") approvals.plan = "accepted";
    if (e.type === "plan-declined") approvals.plan = "declined";
    if (e.type === "step-approved") approvals.steps.push(e.index);
  }
  const steps = plan.steps.map((s) => {
    const r = results.get(s.index);
    return {
      index: s.index, title: s.title, owner: s.owner, tier: s.tier,
      status: r ? r.status : "PENDING",
      summary: r ? r.summary : "",
    };
  });
  return {
    planId: plan.planId,
    job: plan.job,
    status,
    steps,
    blockers: steps.filter((s) => s.status === "BLOCKED").map((s) => ({ index: s.index, title: s.title })),
    callsUsed,
    estimatedCalls: plan.estimatedCalls,
    effectiveBudget: plan.effectiveBudget,
    jobBudget: plan.jobBudget,
    approvals,
  };
}

module.exports = { createPlanRunner, buildReport };
