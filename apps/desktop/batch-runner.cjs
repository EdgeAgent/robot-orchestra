"use strict";
/**
 * Robot Orchestra 0.7.1 — the batch runner.
 *
 * The Composer's BATCH route means: the same deterministic operation
 * applied to a list of files = ONE script, never one agent per input.
 * This runner is that script. It is deliberately small and safe:
 *
 *  - Supported operations: copy, rename (prefix). Everything else
 *    (convert, delete, merge...) returns BLOCKED per item with the
 *    question for the human — it never improvises a file operation.
 *  - Containment both ways: sources must live inside the work dir,
 *    outputs land inside the work dir. A path that escapes is a
 *    FAILED item with code ESCAPE, never an exception that kills
 *    the batch.
 *  - Same receipts as fan-out: a journal + one schema result per
 *    item, written under runs/<planId>/ in the base dir.
 */
const fs = require("fs");
const path = require("path");
const { makeResult } = require("./composer.cjs");
const { assertInside } = require("./fanout-runner.cjs");

function createBatchRunner(options) {
  const opts = options || {};
  if (!opts.baseDir) throw new Error("batch-runner needs a baseDir");
  if (!opts.workDir) throw new Error("batch-runner needs a workDir");
  const baseDir = path.resolve(opts.baseDir);
  const workDir = path.resolve(opts.workDir);

  async function run(plan) {
    if (plan.route !== "BATCH") throw new Error(`batch-runner only executes BATCH plans (got ${plan.route})`);
    const verb = (String(plan.instruction).trim().split(/\s+/)[0] || "").toLowerCase().replace(/[^a-z]/g, "");
    const dir = path.join(baseDir, "runs", String(plan.planId));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan, null, 2));
    const journal = [];
    const log = (e) => { journal.push(e); fs.appendFileSync(path.join(dir, "journal.jsonl"), JSON.stringify({ t: new Date().toISOString(), ...e }) + "\n"); };
    const prefixMatch = String(plan.instruction).match(/prefix\s+([A-Za-z0-9._-]+)/i);
    const prefix = prefixMatch ? prefixMatch[1] : "renamed-";
    const results = [];

    for (const planItem of plan.items) {
      log({ type: "item-start", index: planItem.index });
      let result;
      if (!["copy", "rename"].includes(verb)) {
        result = makeResult(planItem.item, { blocked: true, question: `Operation "${verb}" is not automated in 0.7.1. Run it as a fan-out or a single job, or approve a script for it.` });
      } else {
        try {
          const src = assertInside(workDir, path.resolve(workDir, planItem.item));
          if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw Object.assign(new Error("source file not found in the work dir"), { code: "MISSING" });
          let dest;
          if (verb === "copy") {
            const outDir = assertInside(workDir, path.join(workDir, "batch-output"));
            fs.mkdirSync(outDir, { recursive: true });
            dest = assertInside(outDir, path.join(outDir, path.basename(src)));
            fs.copyFileSync(src, dest);
          } else {
            dest = assertInside(workDir, path.join(path.dirname(src), prefix + path.basename(src)));
            fs.renameSync(src, dest);
          }
          result = makeResult(planItem.item, { ok: true, summary: `${verb} -> ${path.relative(workDir, dest)}`, artifacts: [] });
          result.evidence = [path.relative(workDir, dest)];
        } catch (err) {
          const code = /escapes its sandbox/.test(String(err.message)) ? "ESCAPE" : (err.code || "EXEC");
          result = makeResult(planItem.item, { ok: false, error: { code, message: String(err.message || err) } });
        }
      }
      log({ type: "item-result", index: planItem.index, result });
      results.push(result);
    }
    const failed = results.filter((r) => r.status === "FAILED").length;
    const blocked = results.filter((r) => r.status === "BLOCKED").length;
    const status = blocked > 0 ? "NEEDS-INPUT" : "COMPLETED";
    log({ type: "run-status", status, failed, blocked });
    return { planId: plan.planId, status, route: plan.route, results, failed, blocked, total: results.length };
  }

  return { run };
}

module.exports = { createBatchRunner };
