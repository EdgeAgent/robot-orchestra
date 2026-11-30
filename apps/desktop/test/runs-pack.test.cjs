"use strict";
/**
 * V2 value layer §3 (2026-11-15): one-click Packs. A finished run
 * becomes a hand-over folder — pack.md + results.csv + the run's
 * artifacts — built purely from plan + journal. These tests prove a
 * pack is produced from a real completed run, that every status and
 * count in pack.md matches the Run Board for the same journal
 * (programmatic comparison, not eyeballing), that a Scout brief from
 * the Brain is included with its sources cited, and that hostile or
 * missing artifact claims fail closed and are named, never dropped
 * silently.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { composePlan } = require("../composer.cjs");
const { createFanoutRunner } = require("../fanout-runner.cjs");
const { boardFromRun } = require("../run-board.cjs");
const { buildPack, resultsCsv, extractBriefSources } = require("../runs-export.cjs");
const { composeBrief } = require("../scout.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-pack-"));
const listJob = (n) => "Research each:\n" + Array.from({ length: n }, (_, i) => `- Item ${i + 1}`).join("\n");

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

test("a completed fan-out run becomes a pack: csv byte-identical, artifacts copied, statuses match the board", async () => {
  const base = tmp();
  const runner = createFanoutRunner({
    baseDir: base,
    executor: async ({ planItem, dir }) => {
      if (planItem.index === 2) throw new Error("model exploded");
      fs.writeFileSync(path.join(dir, "output.txt"), `answer for item ${planItem.index + 1}`);
      return { ok: true, summary: `summary ${planItem.index + 1}`, artifacts: ["output.txt"] };
    },
  });
  const plan = composePlan(listJob(5));
  const summary = await runner.run(plan);
  assert.equal(summary.status, "COMPLETED");
  assert.equal(summary.failed, 1);

  const journal = runner.readJournal(plan.planId);
  const board = boardFromRun(plan, journal);
  const runsRoot = path.join(base, "runs");
  const pack = buildPack({ plan, board, journal, runsRoot, builtAt: "2026-11-15T00:00:00.000Z" });

  // The folder lives inside the run directory and holds the three parts.
  assert.equal(pack.packDir, path.join(runsRoot, plan.planId, "pack"));
  assert.ok(fs.existsSync(path.join(pack.packDir, "pack.md")));
  assert.ok(fs.existsSync(path.join(pack.packDir, "results.csv")));
  // results.csv is byte-identical to the export endpoint's CSV.
  assert.equal(fs.readFileSync(path.join(pack.packDir, "results.csv"), "utf8"), resultsCsv(board));
  // Artifacts copied under their real names, bytes intact.
  const copiedPath = path.join(pack.packDir, "artifacts", "item-001", "output.txt");
  assert.equal(fs.readFileSync(copiedPath, "utf8"), "answer for item 1");
  assert.equal(pack.copied.length, 4);
  assert.equal(pack.notIncluded.length, 0);

  // Programmatic comparison: every number, status, and summary in
  // pack.md matches boardFromRun output for the same journal.
  const md = pack.markdown;
  assert.ok(md.includes(plan.instruction), "pack names the job");
  assert.ok(md.includes(`**State:** ${board.state}`), "pack states the board state");
  assert.ok(md.includes(`**Budget:** ${board.budgetUsed} of ${board.budgetCap} agent calls`), "pack budget matches the board");
  assert.ok(md.includes(`${board.items.length} items — 4 OK, 1 failed, 0 blocked`), "pack counts match the board");
  for (const item of board.items) {
    assert.ok(md.includes(`### ${item.index + 1}. ${item.brief} — ${item.status} (${item.agentId})`), `pack row for item ${item.index + 1} matches the board`);
    if (item.summary) assert.ok(md.includes(item.summary), `pack carries item ${item.index + 1}'s summary`);
    if (item.error) assert.ok(md.includes(String(item.error.message || item.error)), `pack carries item ${item.index + 1}'s error`);
  }
  // The failure is stated as a failure — never rounded up.
  assert.ok(md.includes("model exploded"));
});

test("a Scout brief from the Brain is included and its sources are cited, failures alike", () => {
  const briefText = composeBrief({
    topic: "weekend in Toronto",
    summary: "A short brief body.",
    pages: [
      { ok: true, url: "https://example.com/a", title: "Page A", text: "…" },
      { ok: false, url: "https://example.com/b", error: "HTTP 404" },
    ],
  });
  assert.deepEqual(extractBriefSources({ text: briefText }), [
    "Page A — https://example.com/a",
    "FAILED to read https://example.com/b (HTTP 404)",
  ]);

  const base = tmp();
  const plan = { planId: "plan-brief", route: "FAN-OUT", instruction: "Research each:", effectiveBudget: 6, needsGate: false, items: [{ index: 0, brief: "Toronto", agentId: "agent-2" }] };
  const board = { state: "COMPLETED", budgetUsed: 1, budgetCap: 6, items: [{ index: 0, brief: "Toronto", agentId: "agent-2", status: "OK", summary: "done", error: null, artifacts: [] }] };
  const journal = [{ t: "2026-11-15T10:00:00.000Z", type: "run-status", status: "COMPLETED", callsUsed: 1 }];
  const runDir = path.join(base, "runs", "plan-brief");
  fs.mkdirSync(runDir, { recursive: true });
  const pack = buildPack({ plan, board, journal, runsRoot: path.join(base, "runs"), brief: { name: "Scout brief: weekend in Toronto", text: briefText } });
  assert.ok(pack.markdown.includes("## Brief (from the Brain)"), "the brief is in the pack");
  assert.ok(pack.markdown.includes("A short brief body."));
  assert.ok(pack.markdown.includes("## Sources"), "the pack has a Sources section");
  assert.ok(pack.markdown.includes("- Page A — https://example.com/a"), "the read source is cited");
  assert.ok(pack.markdown.includes("- FAILED to read https://example.com/b (HTTP 404)"), "the failed source is cited as failed");
});

test("hostile and missing artifact claims fail closed and are named in the pack", () => {
  const base = tmp();
  const runsRoot = path.join(base, "runs");
  const runDir = path.join(runsRoot, "plan-evil");
  const itemDir = path.join(runDir, "item-001");
  fs.mkdirSync(itemDir, { recursive: true });
  fs.writeFileSync(path.join(itemDir, "real.txt"), "real evidence");
  // A secret OUTSIDE the item sandbox that the traversal claim wants.
  fs.writeFileSync(path.join(runDir, "secret.txt"), "TOP-SECRET-CONTENTS");
  const plan = { planId: "plan-evil", route: "FAN-OUT", instruction: "Research each:", effectiveBudget: 6, needsGate: false, items: [{ index: 0, brief: "X", agentId: "agent-1" }] };
  const board = {
    state: "COMPLETED", budgetUsed: 1, budgetCap: 6,
    items: [{ index: 0, brief: "X", agentId: "agent-1", status: "OK", summary: "s", error: null, artifacts: ["real.txt", "../secret.txt", "ghost.txt"] }],
  };
  const pack = buildPack({ plan, board, journal: [], runsRoot });
  assert.deepEqual(pack.copied.map((c) => c.name), ["real.txt"], "only the real in-sandbox artifact was copied");
  assert.equal(pack.notIncluded.length, 2, "both bad claims are reported");
  const reasons = Object.fromEntries(pack.notIncluded.map((m) => [m.name, m.reason]));
  assert.match(reasons["../secret.txt"], /escapes/);
  assert.match(reasons["ghost.txt"], /not found/);
  assert.ok(pack.markdown.includes("## Not included"), "the pack names what it could not include");
  // The secret's contents appear nowhere in the pack.
  for (const file of walkFiles(pack.packDir)) {
    assert.ok(!fs.readFileSync(file, "utf8").includes("TOP-SECRET-CONTENTS"), `${file} must not contain the secret`);
  }
});

test("rebuilding a pack replaces it wholesale — no stale files survive", async () => {
  const base = tmp();
  const runner = createFanoutRunner({
    baseDir: base,
    executor: async ({ dir }) => {
      fs.writeFileSync(path.join(dir, "output.txt"), "v1");
      return { ok: true, summary: "s", artifacts: ["output.txt"] };
    },
  });
  const plan = composePlan(listJob(5));
  await runner.run(plan);
  const journal = runner.readJournal(plan.planId);
  const board = boardFromRun(plan, journal);
  const runsRoot = path.join(base, "runs");
  const first = buildPack({ plan, board, journal, runsRoot });
  const stray = path.join(first.packDir, "stray.txt");
  fs.writeFileSync(stray, "leftover from an older pack");
  const second = buildPack({ plan, board, journal, runsRoot });
  assert.equal(fs.existsSync(stray), false, "the stray file is gone after a rebuild");
  assert.equal(fs.readFileSync(path.join(second.packDir, "pack.md"), "utf8"), second.markdown);
});
