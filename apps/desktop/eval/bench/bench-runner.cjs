"use strict";
/**
 * Robot Orchestra 0.8 — the acceptance bench runner
 * (Master Blueprint Part 3 A3, Part 11).
 *
 * Drives bench seed jobs (bench-jobs.json — data-driven; growing
 * the bench to 10+ jobs means adding entries, not code) through
 * the REAL Planner (planner.cjs) and plan runner (plan-runner.cjs):
 * intake -> plan -> delegate -> report, with pass/fail assertions
 * per op and machine-readable results, in the gold harness's shape.
 *
 * The executor is a RECORDING DOUBLE: it performs no model calls
 * and no real-world actions — the bench proves the planning,
 * gating, budgeting, journal/resume and reporting mechanics of
 * the engine, plus (Slice A) the Stage state feed the app renders.
 * Live-model execution of the shipped app remains the gold
 * harness's job (eval/runner.cjs).
 *
 * CLI: node eval/bench/bench-runner.cjs [--out bench-results.json]
 * Exit 0 = every job, every flow passed.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createPlan } = require("../../planner.cjs");
const { createPlanRunner, buildReport } = require("../../plan-runner.cjs");
const { buildStageState } = require("../../stage.cjs");

function loadBenchJobs(jobsPath) {
  return JSON.parse(fs.readFileSync(jobsPath, "utf8"));
}

function check(failures, label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) failures.push(`${label}: expected ${e}, got ${a}`);
}

function applyExpect(failures, expect, actuals) {
  if (!expect) return;
  for (const [key, expected] of Object.entries(expect)) {
    if (!(key in actuals)) { failures.push(`unknown expectation: ${key}`); continue; }
    check(failures, key, actuals[key], expected);
  }
}

async function runFlow(job, flow) {
  const failures = [];
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-bench-"));
  const executed = [];
  // Stage probing (Slice A): a job with probeStage set samples the
  // Stage state feed from inside every step's execution — the only
  // moment a box may legitimately read "working" — and records the
  // transitions as evidence for the flow's stage op.
  const stageTransitions = new Set();
  const executor = async ({ step }) => {
    if (job.probeStage) {
      const snap = buildStageState(getPlan(), runner.readJournal(getPlan().planId));
      for (const b of snap.boxes) if (b.state !== "idle") stageTransitions.add(`${b.id}:${b.state}`);
    }
    executed.push(step.index);
    return { ok: true, summary: `done: ${step.title}` };
  };
  const runner = createPlanRunner({ baseDir, executor });
  let plan = null;
  const getPlan = () => {
    if (!plan) plan = createPlan(job.job, { steps: job.steps, jobBudget: job.jobBudget });
    return plan;
  };

  for (const op of flow.ops) {
    try {
      if (op.op === "plan") {
        const p = getPlan();
        applyExpect(failures, op.expect, {
          steps: p.steps.length,
          estimatedCalls: p.estimatedCalls,
          effectiveBudget: p.effectiveBudget,
          needsGate: p.needsGate,
          withinBudget: p.withinBudget,
          tiersExact: p.steps.map((s) => s.tier),
        });
      } else if (op.op === "run" || op.op === "resume") {
        const summary = await runner.run(getPlan(), op.opts || {});
        applyExpect(failures, op.expect, {
          status: summary.status,
          executedTotal: executed.length,
          callsUsed: summary.callsUsed,
        });
      } else if (op.op === "approve") {
        runner.decide(getPlan(), "accept");
      } else if (op.op === "decline") {
        runner.decide(getPlan(), "decline");
      } else if (op.op === "approveStep") {
        runner.approveStep(getPlan(), op.index);
      } else if (op.op === "stage") {
        const stage = buildStageState(getPlan(), runner.readJournal(getPlan().planId));
        const expect = { ...(op.expect || {}) };
        if (expect.boxes) {
          for (const [id, expected] of Object.entries(expect.boxes)) {
            const box = stage.boxes.find((b) => b.id === id);
            check(failures, `stage box ${id}`, box ? box.state : "missing", expected);
          }
          delete expect.boxes;
        }
        applyExpect(failures, expect, {
          tasksDone: stage.stats.tasksDone,
          verifyPassed: stage.verify.passed,
          verifySentBack: stage.verify.sentBack,
          memoryNotes: stage.memory.noteCount,
          gatePassed: stage.memory.gate.passed,
          headState: stage.head.state,
          planStatus: stage.planStatus,
          transitions: [...stageTransitions].sort(),
        });
      } else if (op.op === "report") {
        const report = buildReport(getPlan(), runner.readJournal(getPlan().planId));
        applyExpect(failures, op.expect, {
          status: report.status,
          stepsOk: report.steps.filter((s) => s.status === "OK").length,
          blockers: report.blockers.length,
          callsUsed: report.callsUsed,
          approvalsPlan: report.approvals.plan,
        });
      } else {
        failures.push(`unknown op: ${op.op}`);
      }
    } catch (err) {
      failures.push(`op ${op.op} threw: ${err.message}`);
    }
  }
  return { id: job.id, flow: flow.name, pass: failures.length === 0, failures };
}

async function runBench(options) {
  const o = options || {};
  const jobsPath = o.jobsPath || path.join(__dirname, "bench-jobs.json");
  const data = loadBenchJobs(jobsPath);
  const results = [];
  for (const job of data.jobs) {
    for (const flow of job.flows) {
      const r = await runFlow(job, flow);
      results.push(r);
      if (!o.quiet) {
        console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id} / ${r.flow}${r.pass ? "" : " — " + r.failures.join("; ")}`);
      }
    }
  }
  if (o.outPath) {
    fs.writeFileSync(o.outPath, JSON.stringify({ bench: data.bench, generatedAt: new Date().toISOString(), results }, null, 2));
  }
  return results;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outPath = outIdx >= 0 ? args[outIdx + 1] : path.join(__dirname, "bench-results.json");
  runBench({ outPath }).then((results) => {
    const failed = results.filter((r) => !r.pass);
    console.log(`\nBench: ${results.length - failed.length}/${results.length} flows passed (${new Set(results.map((r) => r.id)).size} jobs). Results: ${outPath}`);
    process.exit(failed.length ? 1 : 0);
  }).catch((err) => { console.error(err); process.exit(2); });
}

module.exports = { runBench, loadBenchJobs };
