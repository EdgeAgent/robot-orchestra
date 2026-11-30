"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { runBench, loadBenchJobs } = require("../eval/bench/bench-runner.cjs");

const JOBS_PATH = path.join(__dirname, "..", "eval", "bench", "bench-jobs.json");

test("bench data: well-formed and data-driven (growing to 10+ is adding entries)", () => {
  const data = loadBenchJobs(JOBS_PATH);
  assert.ok(Array.isArray(data.jobs));
  assert.ok(data.jobs.length >= 6, "at least 6 seed jobs after Slice A");
  const ids = data.jobs.map((j) => j.id);
  assert.equal(new Set(ids).size, ids.length, "job ids unique");
  for (const j of data.jobs) {
    assert.equal(typeof j.job, "string");
    assert.ok(j.job.length > 0);
    assert.ok(Number.isInteger(j.jobBudget) && j.jobBudget > 0);
    assert.ok(Array.isArray(j.flows) && j.flows.length > 0, `${j.id} has flows`);
    for (const f of j.flows) {
      assert.ok(Array.isArray(f.ops) && f.ops.length > 0, `${j.id}/${f.name} has ops`);
    }
  }
});

test("bench: every seed job passes every flow", async () => {
  const results = await runBench({ jobsPath: JOBS_PATH, quiet: true });
  const failures = results.filter((r) => !r.pass);
  assert.deepEqual(failures.map((f) => `${f.id}/${f.flow}: ${f.failures.join("; ")}`), []);
  assert.ok(results.length >= 7, "6 jobs, 7 flows after Slice A");
});

test("bench: results are recorded in the harness's machine-readable shape", async () => {
  const out = path.join(fs.mkdtempSync(path.join(require("os").tmpdir(), "ro-bench-")), "bench-results.json");
  const results = await runBench({ jobsPath: JOBS_PATH, quiet: true, outPath: out });
  const written = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(written.bench, "robot-orchestra-0.8-acceptance-bench");
  assert.equal(written.results.length, results.length);
  assert.ok(written.results.every((r) => typeof r.pass === "boolean" && Array.isArray(r.failures)));
});
