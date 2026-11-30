"use strict";
/**
 * Robot Orchestra 0.7.1 — the fan-out runner.
 *
 * Executes a Composer plan (composer.cjs) with one agent per item, in
 * parallel, each item isolated in its own sandbox directory. This is
 * the enforcement layer: budgets, gates, journals, and the sandbox
 * boundary live HERE, in code — not in prompts.
 *
 * Rules (from the 0.7.1 outline):
 *  - Effective budget = the plan's cap on agent calls. Exhaustion
 *    PAUSES the run; it never kills it and never fails it.
 *  - Resume replays the journal: finished items are never re-run.
 *  - Failure policy COLLECT: one item fails, the run continues, the
 *    failure is banked in the results.
 *  - Plans whose effective budget > 20 calls do not start without an
 *    explicit approval for that exact plan id.
 *  - Sandbox boundary is enforced by construction: item directories
 *    are index-based (item-001, item-002...) inside the run directory,
 *    and every path is containment-checked. Item text can contain
 *    "../" all it wants — it is data, never a path.
 *  - An agent may only claim an artifact that actually exists inside
 *    its own sandbox directory (verified on disk before it is banked).
 *  - The per-agent timeout ABORTS the item's work: executors receive
 *    an AbortSignal in their argument object and must pass it to any
 *    request they make, so a timed-out item's request is torn down
 *    instead of running on orphaned.
 */
const fs = require("fs");
const path = require("path");
const { validateResult, makeResult } = require("./composer.cjs");

function assertInside(base, target) {
  const b = path.resolve(base);
  const t = path.resolve(target);
  if (t !== b && !t.startsWith(b + path.sep)) {
    throw new Error(`Path escapes its sandbox: ${target}`);
  }
  return t;
}

function createFanoutRunner(options) {
  const opts = options || {};
  if (!opts.baseDir) throw new Error("fanout-runner needs a baseDir");
  if (typeof opts.executor !== "function") throw new Error("fanout-runner needs an executor function");
  const baseDir = path.resolve(opts.baseDir);
  const executor = opts.executor;
  const perAgentTimeoutMs = opts.perAgentTimeoutMs === undefined ? 120000 : opts.perAgentTimeoutMs;
  const wallClockMs = opts.wallClockMs === undefined ? 1800000 : opts.wallClockMs;

  function runDir(planId) {
    return assertInside(path.join(baseDir, "runs"), path.join(baseDir, "runs", String(planId)));
  }
  function itemDir(planId, index) {
    const name = "item-" + String(index + 1).padStart(3, "0");
    return assertInside(runDir(planId), path.join(runDir(planId), name));
  }
  function journalPath(planId) { return path.join(runDir(planId), "journal.jsonl"); }

  function readJournal(planId) {
    try {
      return fs.readFileSync(journalPath(planId), "utf8")
        .split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch { return []; }
  }
  function appendJournal(planId, entry) {
    fs.appendFileSync(journalPath(planId), JSON.stringify({ t: new Date().toISOString(), ...entry }) + "\n");
  }
  function finishedItems(planId) {
    const done = new Map();
    for (const e of readJournal(planId)) {
      if (e.type === "item-result") done.set(e.index, e.result);
    }
    return done;
  }

  async function runItem(plan, planItem, ctx) {
    const dir = itemDir(plan.planId, planItem.index);
    fs.mkdirSync(dir, { recursive: true });
    appendJournal(plan.planId, { type: "item-start", index: planItem.index, agentId: planItem.agentId });
    let outcome;
    let timer = null;
    // Per-item abort (V2 fix, 2026-11-15): the timeout must ABORT the
    // in-flight work, not merely win a race against it. The old code
    // raced a timer against the executor and never signalled it, so
    // when the timer won, the executor's model request kept running
    // orphaned — against a local Ollama those abandoned requests hold
    // the single model runner and starve every later item, which is
    // how a filmed 19-item fan-out banked 19 timeouts while work from
    // long-dead items was still executing minutes later. The runner
    // now hands each executor an AbortSignal and fires it at the
    // deadline; executors pass it into their fetch calls so the
    // underlying request is torn down, not orphaned.
    const controller = new AbortController();
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(Object.assign(new Error("per-agent timeout"), { code: "TIMEOUT" }));
        }, perAgentTimeoutMs);
        if (typeof timer.unref === "function") timer.unref();
      });
      outcome = await Promise.race([
        executor({ plan, planItem, dir, agentId: planItem.agentId, signal: controller.signal }),
        timeout,
      ]);
    } catch (err) {
      // If our deadline fired, the banked failure is the TIMEOUT even
      // when the executor's own abort rejection settled the race.
      if (controller.signal.aborted) {
        outcome = { ok: false, error: { code: "TIMEOUT", message: "per-agent timeout" } };
      } else {
        outcome = { ok: false, error: { code: err.code || "EXEC", message: String(err.message || err) } };
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
    const result = makeResult(planItem.item, outcome);
    // Artifact claims are only banked after the file is verified to
    // exist inside this item's own sandbox directory.
    if (result.status === "OK") {
      for (const name of result.artifacts) {
        let ok = false;
        try {
          const p = assertInside(dir, path.join(dir, String(name)));
          ok = fs.existsSync(p) && fs.statSync(p).isFile();
        } catch { ok = false; }
        if (!ok) {
          const bad = makeResult(planItem.item, { ok: false, error: { code: "ARTIFACT", message: `claimed artifact not found in sandbox: ${name}` } });
          appendJournal(plan.planId, { type: "item-result", index: planItem.index, result: bad });
          return bad;
        }
      }
    }
    const check = validateResult(result);
    const finalResult = check.ok ? result : makeResult(planItem.item, { ok: false, error: { code: "SCHEMA", message: check.message } });
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(finalResult, null, 2));
    appendJournal(plan.planId, { type: "item-result", index: planItem.index, result: finalResult });
    return finalResult;
  }

  /**
   * Run (or resume) a plan. opts: { approved?: boolean, budgetCap?: number }
   * Returns a run summary; status is one of COMPLETED, PAUSED-BUDGET,
   * PAUSED-TIME, NEEDS-APPROVAL.
   */
  async function run(plan, runOpts) {
    const o = runOpts || {};
    if (plan.route !== "FAN-OUT") {
      throw new Error(`fanout-runner only executes FAN-OUT plans (got ${plan.route})`);
    }
    if (plan.needsGate && o.approved !== true) {
      return { planId: plan.planId, status: "NEEDS-APPROVAL", needsGate: true, effectiveBudget: plan.effectiveBudget, results: [], callsUsed: 0, failed: 0, blocked: 0, total: plan.items.length, note: "Plan exceeds the gate threshold; a fresh approval for this exact plan id is required before it runs." };
    }
    fs.mkdirSync(runDir(plan.planId), { recursive: true });
    fs.writeFileSync(path.join(runDir(plan.planId), "plan.json"), JSON.stringify(plan, null, 2));
    // Fresh-run semantics: a plan id is derived from the job text, so
    // the same job submitted again would otherwise replay its old
    // journal and return cached results. A fresh run archives the old
    // journal (never deletes it — it is a receipt) and executes for
    // real. Resumes pass fresh:false explicitly.
    if (o.fresh === true && fs.existsSync(journalPath(plan.planId))) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      fs.renameSync(journalPath(plan.planId), path.join(runDir(plan.planId), `journal-archived-${stamp}.jsonl`));
    }
    // Raising the cap past the plan's effective budget mid-run re-gates:
    // it needs the same fresh approval as an over-threshold plan.
    const cap = o.budgetCap || plan.effectiveBudget;
    if (cap > plan.effectiveBudget && o.approved !== true) {
      return { planId: plan.planId, status: "NEEDS-APPROVAL", needsGate: true, effectiveBudget: plan.effectiveBudget, requestedCap: cap, results: [], callsUsed: 0, failed: 0, blocked: 0, total: plan.items.length, note: "Raising the budget past the plan's effective cap requires a fresh approval at the new total." };
    }
    const done = finishedItems(plan.planId);
    const startedAt = Date.now();
    let callsUsed = done.size;
    let paused = null;

    const tasks = plan.items.map((planItem) => async () => {
      // Journal replay: finished items never re-run. A BLOCKED item is
      // the one exception — it was waiting on the human, so a resume
      // after the human answers runs it again.
      if (done.has(planItem.index) && done.get(planItem.index).status !== "BLOCKED") return done.get(planItem.index);
      // Start-gate checks run synchronously per task start (single
      // thread): budget first, then wall clock.
      if (callsUsed >= cap) { paused = "PAUSED-BUDGET"; return null; }
      if (Date.now() - startedAt >= wallClockMs) { paused = "PAUSED-TIME"; return null; }
      callsUsed += 1;
      return runItem(plan, planItem, {});
    });
    const settled = await Promise.all(tasks.map((t) => t()));
    const results = settled.filter(Boolean);
    const allDone = results.length === plan.items.length;
    const failed = results.filter((r) => r.status === "FAILED").length;
    const blocked = results.filter((r) => r.status === "BLOCKED").length;
    const status = !allDone ? (paused || "PAUSED-BUDGET") : blocked > 0 ? "NEEDS-INPUT" : "COMPLETED";
    appendJournal(plan.planId, { type: "run-status", status, callsUsed, failed, blocked });
    return { planId: plan.planId, status, route: plan.route, callsUsed, budgetCap: cap, results, failed, blocked, total: plan.items.length };
  }

  return { run, readJournal, itemDir, runDir, finishedItems };
}

module.exports = { createFanoutRunner, assertInside };
