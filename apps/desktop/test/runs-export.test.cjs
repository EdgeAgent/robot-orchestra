"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { buildExport, resultsCsv, resolveArtifactPath } = require("../runs-export.cjs");

const PLAN = { planId: "plan-x", route: "FAN-OUT", instruction: "Research each:", effectiveBudget: 7, needsGate: false };
const BOARD = {
  state: "COMPLETED", budgetUsed: 2, budgetCap: 7,
  items: [
    { index: 0, brief: "Alpha", agentId: "agent-1", status: "OK", summary: 'Found "quoted", comma', error: null, artifacts: ["report.txt"] },
    { index: 1, brief: "Beta", agentId: "agent-2", status: "FAILED", summary: "", error: { message: "boom" }, artifacts: [] },
  ],
};

test("export JSON carries plan, state, results with artifacts", () => {
  const out = buildExport({ plan: PLAN, board: BOARD, journal: [{ type: "run-status", status: "COMPLETED" }], exportedAt: "2026-11-11T00:00:00Z" });
  assert.equal(out.kind, "run-export");
  assert.equal(out.results.length, 2);
  assert.deepEqual(out.results[0].artifacts, ["report.txt"]);
  assert.equal(out.results[1].error, "boom");
  assert.equal(out.journal.length, 1);
});

test("CSV has a header, one row per result, and escapes quotes/commas", () => {
  const csv = resultsCsv(BOARD);
  const lines = csv.trim().split("\n");
  assert.equal(lines[0], "index,item,agentId,status,summary,artifacts,error");
  assert.equal(lines.length, 3);
  assert.match(lines[1], /"Found ""quoted"", comma"/);
  assert.match(lines[2], /FAILED/);
});

test("artifact resolution stays inside the item dir; escapes and misses fail", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ro-export-"));
  const runsRoot = path.join(root, "runs");
  const itemDir = path.join(runsRoot, "plan-x", "item-001");
  fs.mkdirSync(itemDir, { recursive: true });
  fs.writeFileSync(path.join(itemDir, "report.txt"), "real");
  assert.equal(resolveArtifactPath(runsRoot, "plan-x", 0, "report.txt"), path.join(itemDir, "report.txt"));
  assert.throws(() => resolveArtifactPath(runsRoot, "plan-x", 0, "../../secret.txt"), /escapes|outside|containment/i);
  assert.throws(() => resolveArtifactPath(runsRoot, "plan-x", 0, "ghost.txt"), /not found/i);
  assert.throws(() => resolveArtifactPath(runsRoot, "../plan-x", 0, "report.txt"));
});
