"use strict";

// Run export + artifact resolution (0.7.1 production pass, 2026-11-11).
// The user must be able to get a run OUT of the app: results and journal
// as a downloadable file, and every artifact a result names must open
// from the result row — never just display a path. Pure helpers here;
// main.cjs wires them to HTTP + the OS shell.

const fs = require("fs");
const path = require("path");
const { assertInside } = require("./fanout-runner.cjs");

function buildExport({ plan, board, journal, exportedAt }) {
  return {
    product: "Robot Orchestra",
    kind: "run-export",
    version: 1,
    exportedAt: exportedAt || new Date().toISOString(),
    plan: {
      planId: plan.planId,
      route: plan.route,
      instruction: plan.instruction,
      effectiveBudget: plan.effectiveBudget,
      needsGate: Boolean(plan.needsGate),
    },
    state: board.state,
    budget: { used: board.budgetUsed, cap: board.budgetCap },
    results: board.items.map((i) => ({
      index: i.index,
      item: i.brief,
      agentId: i.agentId,
      status: i.status,
      summary: i.summary || "",
      error: i.error ? String(i.error.message || i.error) : "",
      artifacts: i.artifacts || [],
    })),
    journal: Array.isArray(journal) ? journal : [],
  };
}

function csvCell(value) {
  const s = String(value == null ? "" : value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function resultsCsv(board) {
  const lines = ["index,item,agentId,status,summary,artifacts,error"];
  for (const i of board.items) {
    lines.push([
      i.index,
      csvCell(i.brief),
      csvCell(i.agentId),
      csvCell(i.status),
      csvCell(i.summary || ""),
      csvCell((i.artifacts || []).join("; ")),
      csvCell(i.error ? String(i.error.message || i.error) : ""),
    ].join(","));
  }
  return lines.join("\n") + "\n";
}

/**
 * The mechanical source list of a Scout brief, extracted verbatim.
 * composeBrief (scout.cjs) ends every brief with a "Sources read by
 * Scout:" block — every page read AND every page that failed, always
 * cited. Returns the cited lines (without the "- " marker), or [].
 */
function extractBriefSources(brief) {
  if (!brief || typeof brief.text !== "string") return [];
  const lines = brief.text.split("\n");
  const start = lines.findIndex((l) => /^Sources read by Scout:/.test(l));
  if (start < 0) return [];
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("- ")) break;
    out.push(line.slice(2));
  }
  return out;
}

/**
 * Build a one-click Pack for a finished run (V2 value-layer spec §3):
 * a pack/ folder inside the run directory containing pack.md (the
 * hand-over document), results.csv (byte-identical to the export
 * endpoint's CSV for the same plan), and the run's item artifacts
 * copied in under their real names — per-item subfolders, so two
 * items' output.txt never overwrite each other.
 *
 * Everything in pack.md comes from the board/journal: failed and
 * blocked items are stated as failed and blocked — a pack never
 * rounds a partial run up into a success story. When the caller
 * passes the run's Scout brief from the Brain, the brief is included
 * and its source list is cited in the pack's Sources section,
 * failures included. Artifact names that escape their item dir or
 * are missing on disk are NOT copied and are named in the pack as
 * not included — never silently dropped. A rebuild replaces the
 * previous pack wholesale (a pack is a rendering, not a record; the
 * journal stays the record). Local file work only: no network, no
 * model required.
 */
function buildPack({ plan, board, journal, runsRoot, brief, builtAt }) {
  const root = path.resolve(runsRoot);
  const runDir = assertInside(root, path.join(root, String(plan.planId)));
  const packDir = path.join(runDir, "pack");
  fs.rmSync(packDir, { recursive: true, force: true });
  fs.mkdirSync(packDir, { recursive: true });

  // results.csv — the existing export output, unchanged.
  fs.writeFileSync(path.join(packDir, "results.csv"), resultsCsv(board));

  // Copy the artifacts in under their real names.
  const copied = [];
  const notIncluded = [];
  for (const item of board.items) {
    for (const name of item.artifacts || []) {
      let src;
      try {
        src = resolveArtifactPath(root, plan.planId, item.index, name);
      } catch (err) {
        notIncluded.push({
          index: item.index,
          name: String(name),
          reason: err && err.code === "NOT_FOUND" ? "not found on disk" : "refused: the path escapes the item sandbox",
        });
        continue;
      }
      const itemName = "item-" + String(Number(item.index) + 1).padStart(3, "0");
      const dest = path.join(packDir, "artifacts", itemName, String(name));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      copied.push({ index: item.index, name: String(name), packPath: `artifacts/${itemName}/${String(name).split(path.sep).join("/")}` });
    }
  }
  const copiedByIndex = new Map();
  for (const c of copied) {
    if (!copiedByIndex.has(c.index)) copiedByIndex.set(c.index, []);
    copiedByIndex.get(c.index).push(c.packPath);
  }

  const entries = Array.isArray(journal) ? journal : [];
  const stamps = entries.map((e) => e && e.t).filter(Boolean);
  const ran = stamps.length ? `${stamps[0]} → ${stamps[stamps.length - 1]}` : "(no journal timestamps)";
  const count = (s) => board.items.filter((i) => i.status === s).length;
  const lines = [
    `# Run Pack — ${plan.instruction || plan.planId}`,
    "",
    `- **Job:** ${plan.instruction || ""}`,
    `- **Route:** ${plan.route} · **State:** ${board.state}`,
    `- **Ran:** ${ran}`,
    `- **Budget:** ${board.budgetUsed} of ${board.budgetCap} agent calls used`,
    `- **Results:** ${board.items.length} items — ${count("OK")} OK, ${count("FAILED")} failed, ${count("BLOCKED")} blocked`,
    `- **Built:** ${builtAt || new Date().toISOString()}`,
    `- **Contents:** pack.md (this document), results.csv (the results table), plus the run's artifact files under artifacts/`,
    "",
  ];
  if (brief && typeof brief.text === "string" && brief.text.trim()) {
    lines.push("## Brief (from the Brain)", "", String(brief.text).trim(), "");
  }
  lines.push("## Items", "");
  for (const item of board.items) {
    lines.push(`### ${item.index + 1}. ${item.brief} — ${item.status} (${item.agentId})`, "");
    if (item.summary) lines.push(String(item.summary), "");
    if (item.error) lines.push(`Error: ${String(item.error.message || item.error)}`, "");
    const paths = copiedByIndex.get(item.index) || [];
    if (paths.length) lines.push(`Artifacts: ${paths.map((p) => `\`${p}\``).join(", ")}`, "");
  }
  lines.push("## Sources", "");
  const briefSources = extractBriefSources(brief);
  if (briefSources.length) {
    lines.push("The Scout brief in the Brain cites these sources — pages read and pages that failed, alike:", "");
    for (const s of briefSources) lines.push(`- ${s}`);
    lines.push("");
  }
  if (copied.length) {
    lines.push("Evidence files produced by this run, included in this pack:", "");
    for (const c of copied) lines.push(`- \`${c.packPath}\` (item ${c.index + 1})`);
    lines.push("");
  }
  if (!briefSources.length && !copied.length) {
    lines.push("- (none — this run produced no source documents or artifacts)", "");
  }
  if (notIncluded.length) {
    lines.push("## Not included", "", "These artifacts were claimed by the run but could not be included:", "");
    for (const m of notIncluded) lines.push(`- item ${m.index + 1}: \`${m.name}\` — ${m.reason}`);
    lines.push("");
  }
  lines.push("---", "", "Generated locally by Robot Orchestra from the run's own journal. Failed and blocked items are shown exactly as they finished — nothing here is rounded up.", "");
  const markdown = lines.join("\n");
  fs.writeFileSync(path.join(packDir, "pack.md"), markdown);
  return {
    packDir,
    files: ["pack.md", "results.csv", ...copied.map((c) => c.packPath)],
    copied,
    notIncluded,
    markdown,
  };
}

/**
 * Resolve a result's artifact to an absolute path inside that item's own
 * sandbox directory. Anything escaping the item dir (../, absolute paths)
 * throws — the reveal/open endpoints must fail closed, exactly like the
 * runner's artifact banking does.
 */
function resolveArtifactPath(runsRoot, planId, index, artifactName) {
  const runDir = assertInside(path.resolve(runsRoot), path.join(path.resolve(runsRoot), String(planId)));
  const itemDir = assertInside(runDir, path.join(runDir, "item-" + String(Number(index) + 1).padStart(3, "0")));
  const target = assertInside(itemDir, path.join(itemDir, String(artifactName)));
  if (!fs.existsSync(target)) {
    const err = new Error(`Artifact not found on disk: ${artifactName}`);
    err.code = "NOT_FOUND";
    throw err;
  }
  return target;
}

module.exports = { buildExport, resultsCsv, resolveArtifactPath, csvCell, buildPack, extractBriefSources };
