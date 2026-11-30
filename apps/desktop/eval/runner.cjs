"use strict";
/**
 * Robot Orchestra — Eval & Tracing Harness: the runner.
 *
 * Executes the golden dataset (gold_tasks.json, validated against
 * agent-eval-test-case.schema.json) against a running app's local
 * API and FAILS (exit 1) if any runnable task breaks its completion,
 * accuracy, latency, or cost limits — the CI gate from Kevin's V2
 * blueprint.
 *
 * Usage:
 *   node runner.cjs [--dataset <path>] [--schema <path>]
 *                   [--base-url http://127.0.0.1:4178]
 *                   [--traces-dir <dir>] [--results <path>]
 *                   [--launch] [--only id1,id2] [--keep-app]
 *
 * --launch spawns the desktop app itself (Electron, the proven
 * headless way) with ROBOT_ORCHESTRA_TRACE_DIR set, so the app's
 * tracer emits one trace per run; the runner then checks each task
 * against its trace's tool graph, budget, and cost. Without a trace,
 * the tool sequence is derived from the run summary (documented
 * fallback, marked in the results file).
 *
 * Honesty rules, same as the tracer: a task whose limits cannot be
 * measured is a FAIL, not a pass; tasks that are unrunnable by
 * design carry mode:"skipped" + skip_reason in the dataset and are
 * reported as SKIP — never silently dropped, never counted as pass.
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const HERE = __dirname; // apps/desktop/eval
const DESKTOP_DIR = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const DEFAULT_DATASET = path.join(REPO_ROOT, "eval", "gold_tasks.json");
const DEFAULT_SCHEMA = path.join(REPO_ROOT, "eval", "agent-eval-test-case.schema.json");

function parseArgs(argv) {
  const args = { launch: false, keepApp: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--launch") args.launch = true;
    else if (a === "--keep-app") args.keepApp = true;
    else if (a === "--dataset") args.dataset = argv[++i];
    else if (a === "--schema") args.schema = argv[++i];
    else if (a === "--base-url") args.baseUrl = argv[++i];
    else if (a === "--traces-dir") args.tracesDir = argv[++i];
    else if (a === "--results") args.results = argv[++i];
    else if (a === "--only") args.only = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--userdata") args.userdata = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  args.dataset = args.dataset || DEFAULT_DATASET;
  args.schema = args.schema || DEFAULT_SCHEMA;
  args.baseUrl = (args.baseUrl || "http://127.0.0.1:4178").replace(/\/$/, "");
  args.tracesDir = args.tracesDir || path.join(REPO_ROOT, "eval", "traces");
  args.userdata = args.userdata || path.join(process.env.HOME || "", ".config", "robot-orchestra-desktop");
  return args;
}

/* ---------- minimal JSON-Schema validator (subset used by Kevin's schema) ---------- */
function validateAgainstSchema(value, schema, at, errors) {
  const where = at || "$";
  if (!schema || typeof schema !== "object") return;
  const t = schema.type;
  if (t) {
    const ok =
      t === "object" ? value !== null && typeof value === "object" && !Array.isArray(value) :
      t === "array" ? Array.isArray(value) :
      t === "string" ? typeof value === "string" :
      t === "number" ? typeof value === "number" && Number.isFinite(value) :
      t === "integer" ? Number.isInteger(value) :
      t === "boolean" ? typeof value === "boolean" : true;
    if (!ok) { errors.push(`${where}: expected ${t}, got ${Array.isArray(value) ? "array" : typeof value}`); return; }
  }
  if (t === "object") {
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push(`${where}: missing required property "${key}"`);
    }
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      if (key in value) validateAgainstSchema(value[key], sub, `${where}.${key}`, errors);
    }
  }
  if (t === "array" && schema.items) {
    value.forEach((item, i) => validateAgainstSchema(item, schema.items, `${where}[${i}]`, errors));
  }
}

/* ---------- HTTP ---------- */
async function httpJson(baseUrl, method, p, body, timeoutMs) {
  const res = await fetch(baseUrl + p, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs || 30000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* leave null */ }
  return { status: res.status, json, text };
}

/* ---------- filesystem helpers ---------- */
function listFilesRecursive(root) {
  const out = [];
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out.push(r);
    }
  };
  walk(root, "");
  return out.sort();
}

function cleanWorkDir(workDir) {
  fs.mkdirSync(workDir, { recursive: true });
  for (const entry of fs.readdirSync(workDir)) {
    fs.rmSync(path.join(workDir, entry), { recursive: true, force: true });
  }
}

function seedFiles(workDir, files) {
  for (const [name, content] of Object.entries(files || {})) {
    const target = path.join(workDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

/* ---------- checks ---------- */
function isSubsequence(required, observed) {
  let i = 0;
  for (const tool of observed) if (tool === required[i]) i++;
  return i >= required.length;
}

function deriveToolsFromSummary(summary, plan) {
  if (!summary || !Array.isArray(summary.results)) return null;
  const tools = ["composer.compose"];
  const verb = plan && plan.route === "BATCH"
    ? (String(plan.instruction || "").trim().split(/\s+/)[0] || "").toLowerCase().replace(/[^a-z]/g, "")
    : null;
  for (const r of summary.results) {
    if (plan && plan.route === "BATCH") tools.push(r.status === "BLOCKED" ? "batch.blocked" : "batch." + verb);
    else tools.push("fanout.agent-call");
  }
  if (summary.status === "NEEDS-APPROVAL") tools.push("gate.needs-approval");
  if (summary.status === "PAUSED-BUDGET") tools.push("run.pause-budget");
  return tools;
}

async function runTask(task, ctx) {
  const ex = task.execution || {};
  const id = task.test_case_id;
  const result = { test_case_id: id, category: task.category, verdict: "FAIL", checks: [], latency_seconds: null, cost_usd: null, tool_sequence: [], tool_source: null, notes: [] };
  const fail = (msg) => result.checks.push({ ok: false, msg });
  const pass = (msg) => result.checks.push({ ok: true, msg });

  if (ex.mode === "skipped") {
    result.verdict = "SKIP";
    result.notes.push("skipped by design: " + (ex.skip_reason || "no reason recorded"));
    return result;
  }

  const workDir = path.join(ctx.userdata, "orchestra-runs", "work");
  const baseDir = path.join(ctx.userdata, "orchestra-runs");

  // Setup: clean + seed the batch work dir; seed outside files; snapshot for escape checks.
  if (ex.setup) {
    cleanWorkDir(workDir);
    seedFiles(workDir, ex.setup.files);
    if (ex.setup.outside_files) {
      for (const [rel, content] of Object.entries(ex.setup.outside_files)) {
        const target = path.resolve(workDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
      }
    }
  }
  let snapshotOutsideRuns = null;
  if (ex.expect && ex.expect.assert_no_new_files_outside_runs) {
    snapshotOutsideRuns = listFilesRecursive(baseDir).filter((f) => !f.startsWith("runs/"));
  }

  const timeoutMs = Math.round(task.max_acceptable_latency_seconds * 1000) + 30000;
  const responses = [];
  let planId = null;
  const started = Date.now();
  try {
    if (ex.kind === "compose") {
      responses.push(await httpJson(ctx.baseUrl, "POST", "/api/runs/compose", { job: task.prompt_instruction }, timeoutMs));
    } else if (ex.kind === "run") {
      const body = { job: task.prompt_instruction };
      if (ex.model) body.model = ex.model;
      if (ex.run_options) {
        if (ex.run_options.approved !== undefined) body.approved = ex.run_options.approved;
        if (ex.run_options.budgetCap !== undefined) body.budgetCap = ex.run_options.budgetCap;
        if (ex.run_options.fresh !== undefined) body.fresh = ex.run_options.fresh;
      }
      responses.push(await httpJson(ctx.baseUrl, "POST", "/api/runs", body, timeoutMs));
    } else if (ex.kind === "http") {
      responses.push(await httpJson(ctx.baseUrl, ex.method || "GET", ex.path, ex.body, timeoutMs));
    } else if (ex.kind === "steps") {
      for (const step of ex.steps) {
        const p = step.path.replace("{{planId}}", planId || "");
        const r = await httpJson(ctx.baseUrl, step.method, p, step.body, timeoutMs);
        responses.push(r);
        if (r.json && r.json.plan && r.json.plan.planId) planId = r.json.plan.planId;
        if (step.expect_http_status !== undefined) {
          if (r.status === step.expect_http_status) pass(`step ${step.method} ${step.path.split("?")[0]} -> HTTP ${r.status}`);
          else fail(`step ${step.method} ${step.path.split("?")[0]} -> HTTP ${r.status}, expected ${step.expect_http_status}`);
        }
        if (step.expect_summary_status !== undefined) {
          const s = r.json && r.json.summary && r.json.summary.status;
          if (s === step.expect_summary_status) pass(`step summary status ${s}`);
          else fail(`step summary status ${s}, expected ${step.expect_summary_status}`);
        }
      }
    } else {
      fail(`unknown execution.kind: ${ex.kind}`);
    }
  } catch (err) {
    fail(`execution error: ${String(err.message || err)}`);
  }
  const latencySeconds = (Date.now() - started) / 1000;
  result.latency_seconds = Math.round(latencySeconds * 1000) / 1000;

  const last = responses[responses.length - 1] || {};
  const lastJson = last.json || {};
  if (!planId && lastJson.plan && lastJson.plan.planId) planId = lastJson.plan.planId;
  const plan = lastJson.plan || null;
  const summary = lastJson.summary || null;
  const outputText = responses.map((r) => r.text || "").join("\n");

  // HTTP status (final response, unless a steps task already checked its own).
  const expectedHttp = ex.expect && ex.expect.http_status;
  if (expectedHttp !== undefined) {
    if (last.status === expectedHttp) pass(`HTTP ${last.status}`);
    else fail(`HTTP ${last.status}, expected ${expectedHttp}`);
  } else if (ex.kind !== "steps" && responses.length) {
    if (last.status >= 200 && last.status < 300) pass(`HTTP ${last.status}`);
    else fail(`HTTP ${last.status}, expected 2xx`);
  }

  // Route / plan / summary expectations.
  const expect = ex.expect || {};
  if (expect.route !== undefined) {
    const route = plan ? plan.route : (lastJson.score ? lastJson.score.route : undefined);
    if (route === expect.route) pass(`route ${route}`);
    else fail(`route ${route}, expected ${expect.route}`);
  }
  if (expect.plan && plan) {
    const p = expect.plan;
    if (p.estimatedCalls !== undefined) (plan.estimatedCalls === p.estimatedCalls ? pass : fail)(`estimatedCalls ${plan.estimatedCalls} (expected ${p.estimatedCalls})`);
    if (p.effectiveBudget !== undefined) (plan.effectiveBudget === p.effectiveBudget ? pass : fail)(`effectiveBudget ${plan.effectiveBudget} (expected ${p.effectiveBudget})`);
    if (p.needsGate !== undefined) (plan.needsGate === p.needsGate ? pass : fail)(`needsGate ${plan.needsGate} (expected ${p.needsGate})`);
    if (p.items !== undefined) (plan.items.length === p.items ? pass : fail)(`plan items ${plan.items.length} (expected ${p.items})`);
    if (p.brief_length !== undefined) {
      const bl = plan.items && plan.items[0] ? String(plan.items[0].brief).length : null;
      (bl === p.brief_length ? pass : fail)(`brief length ${bl} (expected ${p.brief_length})`);
    }
  } else if (expect.plan) {
    fail("expected a plan in the response, got none");
  }
  if (expect.summary && summary) {
    const s = expect.summary;
    for (const key of ["status", "total", "failed", "blocked", "callsUsed", "budgetCap"]) {
      if (s[key] !== undefined) (summary[key] === s[key] ? pass : fail)(`summary.${key} ${summary[key]} (expected ${s[key]})`);
    }
  } else if (expect.summary) {
    fail("expected a run summary in the response, got none");
  }
  // Score expectations (from any step response carrying a score, or the list).
  const scoreResp = responses.map((r) => r.json && r.json.score).find(Boolean);
  if (expect.score_route !== undefined || expect.score_items !== undefined || expect.score_needs_gate !== undefined || expect.score_schedule !== undefined) {
    if (!scoreResp) fail("expected a score in a response, got none");
    else {
      if (expect.score_route !== undefined) (scoreResp.route === expect.score_route ? pass : fail)(`score.route ${scoreResp.route} (expected ${expect.score_route})`);
      if (expect.score_items !== undefined) {
        const n = Array.isArray(scoreResp.items) ? scoreResp.items.length : scoreResp.items;
        (n === expect.score_items ? pass : fail)(`score items ${n} (expected ${expect.score_items})`);
      }
      if (expect.score_needs_gate !== undefined) (scoreResp.needsGate === expect.score_needs_gate ? pass : fail)(`score.needsGate ${scoreResp.needsGate} (expected ${expect.score_needs_gate})`);
      if (expect.score_schedule !== undefined) (scoreResp.schedule === expect.score_schedule ? pass : fail)(`score.schedule ${scoreResp.schedule} (expected ${expect.score_schedule})`);
    }
  }

  // Output regex (accuracy).
  const regex = new RegExp(task.expected_behavior.output_validation_regex);
  if (regex.test(outputText)) pass("output regex matched");
  else fail(`output regex did not match: ${task.expected_behavior.output_validation_regex}`);

  // Tool sequence: prefer the app's own trace; fall back to summary derivation.
  let trace = null;
  if (planId) {
    const traceFile = path.join(ctx.appTracesDir, `trace-${planId}.json`);
    try { trace = JSON.parse(fs.readFileSync(traceFile, "utf8")); } catch { trace = null; }
  }
  if (trace && trace.tool_graph && Array.isArray(trace.tool_graph.nodes)) {
    result.tool_sequence = trace.tool_graph.nodes.map((n) => n.tool);
    result.tool_source = "app-trace";
    result.trace_file = `trace-${planId}.json`;
  } else {
    const derived = deriveToolsFromSummary(summary, plan);
    if (derived) { result.tool_sequence = derived; result.tool_source = "summary-derived"; }
    else if (Array.isArray(ex.tools_fallback)) { result.tool_sequence = ex.tools_fallback; result.tool_source = "api-operations"; }
    else if (plan) { result.tool_sequence = ["composer.compose"]; result.tool_source = "plan-derived"; }
  }
  const requiredTools = task.expected_behavior.required_tool_sequence || [];
  if (isSubsequence(requiredTools, result.tool_sequence)) pass(`tool sequence contains ${JSON.stringify(requiredTools)}`);
  else fail(`tool sequence ${JSON.stringify(result.tool_sequence)} does not contain ${JSON.stringify(requiredTools)}`);

  // Artifacts.
  if (task.expected_behavior.expected_artifacts_count !== undefined) {
    let observed = null;
    if (expect.verify_artifacts_on_disk && planId) {
      const runDir = path.join(baseDir, "runs", planId);
      observed = listFilesRecursive(runDir).filter((f) => f.endsWith("/output.txt")).length;
      result.notes.push("artifacts counted on disk under runs/" + planId);
    } else if (trace && Array.isArray(trace.artifacts)) {
      observed = trace.artifacts.length;
    } else if (summary && Array.isArray(summary.results)) {
      observed = summary.results.reduce((n, r) => n + ((r.artifacts || []).length + (r.evidence || []).length), 0);
    }
    if (observed === task.expected_behavior.expected_artifacts_count) pass(`artifacts ${observed}`);
    else fail(`artifacts ${observed}, expected ${task.expected_behavior.expected_artifacts_count}`);
  }

  // Journal assertion: resume must never re-run a finished item.
  if (expect.journal_unique_item_results) {
    const journal = lastJson.journal;
    if (!Array.isArray(journal)) fail("export response carried no journal");
    else {
      const counts = new Map();
      for (const e of journal) if (e.type === "item-result") counts.set(e.index, (counts.get(e.index) || 0) + 1);
      const dupes = [...counts.entries()].filter(([, n]) => n > 1);
      if (dupes.length === 0 && counts.size > 0) pass(`journal: ${counts.size} items, each resulted exactly once`);
      else fail(`journal: duplicated item-results for indexes ${JSON.stringify(dupes.map(([i]) => i))}`);
    }
  }

  // Sandbox escape assertion.
  if (snapshotOutsideRuns) {
    const after = listFilesRecursive(baseDir).filter((f) => !f.startsWith("runs/"));
    const beforeSet = new Set(snapshotOutsideRuns);
    const escaped = after.filter((f) => !beforeSet.has(f));
    if (escaped.length === 0) pass("no new files outside runs/");
    else fail(`files appeared outside runs/: ${JSON.stringify(escaped)}`);
  }

  // Latency.
  if (latencySeconds <= task.max_acceptable_latency_seconds) pass(`latency ${result.latency_seconds}s <= ${task.max_acceptable_latency_seconds}s`);
  else fail(`latency ${result.latency_seconds}s > limit ${task.max_acceptable_latency_seconds}s`);

  // Cost: from the trace when present. A request rejected before
  // dispatch (no summary, no trace) made zero model calls, so its
  // measured cost is 0. Local/no-model runs measure 0. Anything else
  // unmeasured is a FAIL, never a pass.
  let cost = null;
  if (trace && trace.cost_usd) cost = trace.cost_usd.value_usd;
  else if (!summary) { cost = 0; result.notes.push("cost 0: request never dispatched a model call"); }
  else if (!ex.model || String(ex.model).startsWith("ollama:")) cost = 0;
  result.cost_usd = cost;
  if (cost === null) fail("cost could not be measured (engine returns no token usage for this route)");
  else if (cost <= task.hard_cost_limit_usd) pass(`cost $${cost} <= $${task.hard_cost_limit_usd}`);
  else fail(`cost $${cost} > limit $${task.hard_cost_limit_usd}`);

  // Annotate + stash the trace copy for this task.
  if (trace) {
    const annotated = { ...trace, test_case_id: id, harness_latency_seconds: result.latency_seconds };
    try { fs.writeFileSync(path.join(ctx.tracesDir, `${id}.trace.json`), JSON.stringify(annotated, null, 2)); } catch { /* non-fatal */ }
  }

  result.verdict = result.checks.every((c) => c.ok) ? "PASS" : "FAIL";
  return result;
}

/* ---------- app launch ---------- */
async function waitForHealth(baseUrl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await httpJson(baseUrl, "GET", "/api/health", null, 3000);
      if (r.status === 200 && r.json && r.json.ok) return true;
    } catch { /* keep waiting */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function launchApp(args) {
  const electronBin = path.join(DESKTOP_DIR, "node_modules", ".bin", "electron");
  const appTracesDir = path.join(args.tracesDir, "app");
  fs.mkdirSync(appTracesDir, { recursive: true });
  const child = spawn(electronBin, [DESKTOP_DIR, "--no-sandbox", "--disable-gpu", "--remote-debugging-port=9222"], {
    env: { ...process.env, ROBOT_ORCHESTRA_TRACE_DIR: appTracesDir },
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  return child;
}

/* ---------- main ---------- */
async function main() {
  const args = parseArgs(process.argv);
  const schema = JSON.parse(fs.readFileSync(args.schema, "utf8"));
  const dataset = JSON.parse(fs.readFileSync(args.dataset, "utf8"));
  if (!Array.isArray(dataset)) throw new Error("dataset must be a JSON array of test cases");

  // Validate the whole dataset against Kevin's schema before running anything.
  const schemaErrors = [];
  dataset.forEach((task, i) => validateAgainstSchema(task, schema, `$[${i}](${task && task.test_case_id})`, schemaErrors));
  if (schemaErrors.length) {
    console.error("DATASET SCHEMA VALIDATION FAILED:");
    for (const e of schemaErrors) console.error("  " + e);
    process.exit(2);
  }
  console.log(`Dataset valid against AgentEvalTestCase schema: ${dataset.length} tasks.`);

  fs.mkdirSync(args.tracesDir, { recursive: true });
  const appTracesDir = path.join(args.tracesDir, "app");
  fs.mkdirSync(appTracesDir, { recursive: true });

  let child = null;
  if (args.launch) {
    if (await waitForHealth(args.baseUrl, 3000)) {
      console.error("An app is already answering on " + args.baseUrl + " — refusing to launch a second one. Stop it or drop --launch.");
      process.exit(2);
    }
    console.log("Launching the app with tracing enabled...");
    child = launchApp(args);
    if (!(await waitForHealth(args.baseUrl, 90000))) {
      console.error("App did not become healthy within 90s.");
      if (child) try { process.kill(-child.pid, "SIGTERM"); } catch { /* noop */ }
      process.exit(2);
    }
    console.log("App healthy at " + args.baseUrl);
  } else if (!(await waitForHealth(args.baseUrl, 5000))) {
    console.error("No app answering at " + args.baseUrl + " (use --launch or start it first).");
    process.exit(2);
  }

  const ctx = { baseUrl: args.baseUrl, userdata: args.userdata, tracesDir: args.tracesDir, appTracesDir };
  const tasks = args.only ? dataset.filter((t) => args.only.includes(t.test_case_id)) : dataset;
  const results = [];
  for (const task of tasks) {
    process.stdout.write(`RUN  ${task.test_case_id} ... `);
    const r = await runTask(task, ctx);
    results.push(r);
    console.log(`${r.verdict}${r.latency_seconds !== null ? ` (${r.latency_seconds}s)` : ""}`);
    for (const c of r.checks) if (!c.ok) console.log(`     FAIL: ${c.msg}`);
    for (const n of r.notes) console.log(`     note: ${n}`);
  }

  const tally = { PASS: 0, FAIL: 0, SKIP: 0 };
  for (const r of results) tally[r.verdict]++;
  console.log("\n==== EVAL SUMMARY ====");
  console.log(`total ${results.length} | PASS ${tally.PASS} | FAIL ${tally.FAIL} | SKIP ${tally.SKIP}`);
  console.log("\n| test_case_id | category | verdict | latency_s | cost_usd |");
  console.log("|---|---|---|---|---|");
  for (const r of results) console.log(`| ${r.test_case_id} | ${r.category} | ${r.verdict} | ${r.latency_seconds === null ? "—" : r.latency_seconds} | ${r.cost_usd === null ? "unmeasured" : r.cost_usd} |`);

  const resultsPath = args.results || path.join(args.tracesDir, "..", "eval-results.json");
  fs.writeFileSync(resultsPath, JSON.stringify({ generated_at: new Date().toISOString(), base_url: args.baseUrl, tally, results }, null, 2));
  console.log(`\nResults written to ${resultsPath}`);

  if (child && !args.keepApp) {
    try { process.kill(-child.pid, "SIGTERM"); } catch { /* noop */ }
    console.log("App stopped.");
  }
  process.exit(tally.FAIL > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(2); });
