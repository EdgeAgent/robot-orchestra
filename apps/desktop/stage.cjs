"use strict";
/**
 * Robot Orchestra 0.8 — the Stage state feed
 * (Addendum E §3/§4, Master Blueprint Part 1).
 *
 * The Stage is a VIEW, not a second source of truth — the same rule
 * as the Run Board (run-board.cjs). Everything on it is derived
 * from the Planner plan + the plan runner's journal on disk:
 *
 *   - the six team boxes and their state (working / flagged / done /
 *     failed / active / idle). A box is "working" only while one of
 *     its steps has a step-start in the journal with no step-result
 *     after it — motion means work, never decoration.
 *   - the head's state and current job (Roboto, Chief of Staff).
 *   - the /verify card: every step output is checked by the plan
 *     runner before it is banked (result-schema validation); OK
 *     results are "passed", FAILED results are "sent back",
 *     GATE-blocked results are waiting on the human.
 *   - the SHARED MEMORY box: one note per banked result, written by
 *     whichever team produced it, plus the verification-gate dots —
 *     one per team. (Slice C grows this into the memory layer; in
 *     Slice A the journal is the memory, and the box says so.)
 *   - the stat tiles, the architecture strip, and the company log —
 *     the journal rendered as a feed.
 *
 * The crew below is FIRST-PARTY (Addendum E §5): six job cards —
 * name, job line, lead, stack, three specialists, first routine.
 * No third-party bot content is bundled (Invariant 4); the stack
 * strip at the bottom of the Stage is our own tool registry
 * (tools.cjs), every tool with its tier on its face.
 */
const { listTools } = require("./tools.cjs");

const CREW = [
  {
    id: "research", name: "Research", column: "left",
    jobLine: "finds what matters",
    lead: "Research Lead", stack: ["Scout Research", "Web Search"],
    specialists: ["Scout", "Reader", "Analyst"],
    routine: "Morning sweep",
  },
  {
    id: "leads", name: "Leads", column: "left",
    jobLine: "fills the pipeline",
    lead: "Leads Lead", stack: ["Scout Research", "Files"],
    specialists: ["Finder", "Enricher", "Scrubber"],
    routine: "Daily lead pull",
  },
  {
    id: "inbox", name: "Inbox", column: "left",
    jobLine: "clears the noise",
    lead: "Inbox Lead", stack: ["Email Read", "Draft"],
    specialists: ["Triage", "Replier", "Escalator"],
    routine: "2-hourly reply watch",
  },
  {
    id: "content", name: "Content", column: "right",
    jobLine: "ships the posts",
    lead: "Content Lead", stack: ["Draft", "Post (gated)"],
    specialists: ["Writer", "Designer", "Poster"],
    routine: "Daily content prep",
  },
  {
    id: "sales", name: "Sales", column: "right",
    jobLine: "closes the deals",
    lead: "Sales Lead", stack: ["Draft", "Send (gated)"],
    specialists: ["Prospector", "Outreach", "Closer"],
    routine: "Weekday outreach (gated)",
  },
  {
    id: "books", name: "Books & Finance", column: "right",
    jobLine: "runs the books",
    lead: "Finance Lead", stack: ["Files", "Calendar"],
    specialists: ["Books", "Scheduler", "Reporter"],
    routine: "Weekly roll-up",
  },
];

const OWNER_INDEX = new Map();
for (const team of CREW) {
  OWNER_INDEX.set(team.id, team);
  OWNER_INDEX.set(team.name.toLowerCase(), team);
  OWNER_INDEX.set(team.lead.toLowerCase(), team);
  for (const s of team.specialists) OWNER_INDEX.set(s.toLowerCase(), team);
}

/**
 * Which team box owns a plan step, from the step's owner string.
 * Owners that name a team, a lead or a specialist map to that box;
 * "roboto", fan-out agents ("agent-1") and anything unknown belong
 * to the head (null) — the Stage never guesses a box.
 */
function teamForOwner(owner) {
  if (typeof owner !== "string") return null;
  return OWNER_INDEX.get(owner.trim().toLowerCase()) || null;
}

const ARCHITECTURE = ["Chief of Staff", "Team leads", "Specialist bots", "Shared memory", "Verification", "You approve"];

const TOOLBOX_LABELS = {
  Read: "RUNS INSIDE AN APPROVED PLAN",
  Draft: "YOU SEE IT FIRST",
  Act: "STOPS FOR YOUR APPROVAL",
  Never: "REFUSED BY NAME, ALWAYS",
};

function toolbox() {
  const groups = [];
  for (const permissionClass of ["Read", "Draft", "Act", "Never"]) {
    const tools = listTools()
      .filter((t) => t.permissionClass === permissionClass)
      .map((t) => ({ name: t.name, tier: t.permissionClass === "Read" || t.permissionClass === "Draft" ? 1 : t.permissionClass === "Act" ? 2 : 3, budgetCost: t.budgetCost }));
    groups.push({ permissionClass, label: TOOLBOX_LABELS[permissionClass], tools });
  }
  return { groups };
}

function hhmm(iso) {
  const d = new Date(iso || "");
  if (Number.isNaN(d.valueOf())) return "--:--";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function stepStateFor(index, ctx) {
  if (ctx.inFlight.has(index)) return "working";
  const r = ctx.results.get(index);
  if (!r) return ctx.started.has(index) ? "working" : "pending";
  if (r.status === "OK") return "done";
  if (r.status === "BLOCKED") return ctx.approvedSteps.has(index) ? "pending" : "flagged";
  return "failed";
}

function boxState(stepStates) {
  if (!stepStates.length) return "idle";
  if (stepStates.includes("working")) return "working";
  if (stepStates.includes("flagged")) return "flagged";
  if (stepStates.every((s) => s === "done")) return "done";
  if (stepStates.every((s) => s === "done" || s === "failed")) return "failed";
  if (stepStates.some((s) => s === "done" || s === "failed")) return "active";
  return "idle";
}

function buildStageState(plan, journalEntries) {
  const entries = Array.isArray(journalEntries) ? journalEntries : [];
  const steps = plan && Array.isArray(plan.steps) ? plan.steps : [];

  const started = new Set();
  const results = new Map();
  const approvedSteps = new Set();
  let planApproved = false;
  let planDeclined = false;
  let runStatus = null;
  for (const e of entries) {
    if (e.type === "step-start") started.add(e.index);
    if (e.type === "step-result") results.set(e.index, e.result);
    if (e.type === "step-approved") approvedSteps.add(e.index);
    if (e.type === "plan-approved") planApproved = true;
    if (e.type === "plan-declined") planDeclined = true;
    if (e.type === "run-status") runStatus = e.status;
  }
  // In-flight = started with no banked result yet. A GATE-blocked
  // step has a result, so it is never in flight.
  const inFlight = new Set([...started].filter((i) => !results.has(i)));
  const ctx = { inFlight, results, started, approvedSteps };

  const planStatus = !plan ? "NO-PLAN"
    : planDeclined ? "DECLINED"
    : runStatus || plan.status || "READY";

  // --- team boxes -------------------------------------------------
  const stepsByTeam = new Map(CREW.map((t) => [t.id, []]));
  for (const step of steps) {
    const team = teamForOwner(step.owner);
    if (team) stepsByTeam.get(team.id).push(step);
  }
  const boxes = CREW.map((team) => {
    const teamSteps = stepsByTeam.get(team.id);
    const states = teamSteps.map((s) => stepStateFor(s.index, ctx));
    const state = boxState(states);
    const workingStep = teamSteps.find((s) => stepStateFor(s.index, ctx) === "working");
    const flaggedStep = teamSteps.find((s) => stepStateFor(s.index, ctx) === "flagged");
    const specialists = team.specialists.map((name) => {
      const own = teamSteps.filter((s) => String(s.owner).toLowerCase() === name.toLowerCase());
      return { name, state: own.length ? boxState(own.map((s) => stepStateFor(s.index, ctx))) : "idle" };
    });
    return {
      id: team.id,
      name: team.name,
      column: team.column,
      jobLine: team.jobLine,
      lead: team.lead,
      stack: team.stack,
      routine: team.routine,
      specialists,
      state,
      currentStep: workingStep ? workingStep.title : flaggedStep ? flaggedStep.title : null,
      flaggedStepIndex: flaggedStep ? flaggedStep.index : null,
      metric: {
        label: "tasks done",
        value: teamSteps.filter((s) => results.get(s.index) && results.get(s.index).status === "OK").length,
        total: teamSteps.length,
        dots: teamSteps.map((s) => stepStateFor(s.index, ctx)),
      },
    };
  });

  // --- /verify ----------------------------------------------------
  const allResults = [...results.values()];
  const verify = {
    total: allResults.length,
    passed: allResults.filter((r) => r.status === "OK").length,
    sentBack: allResults.filter((r) => r.status === "FAILED").length,
    blocked: allResults.filter((r) => r.status === "BLOCKED").length,
  };

  // --- shared memory ----------------------------------------------
  const notes = [];
  for (const e of entries) {
    if (e.type !== "step-result") continue;
    const step = steps[e.index];
    const team = step ? teamForOwner(step.owner) : null;
    notes.push({
      team: team ? team.id : null,
      category: team ? team.name.toLowerCase() : String((step && step.owner) || "roboto"),
      text: e.result.summary || (e.result.error ? e.result.error.message : "") || (step ? step.title : ""),
      status: e.result.status,
    });
  }
  const gateDots = boxes.map((b) => ({
    team: b.id,
    state: b.state === "done" ? "passed" : b.state === "failed" ? "failed" : b.state === "flagged" ? "blocked" : "pending",
  }));
  const memory = {
    name: "planner journal",
    noteCount: notes.length,
    notes: notes.slice(-8).reverse(),
    gate: { dots: gateDots, passed: gateDots.filter((d) => d.state === "passed").length, total: CREW.length },
  };

  // --- head ---------------------------------------------------------
  const inFlightStep = steps.find((s) => inFlight.has(s.index));
  const flaggedBox = boxes.find((b) => b.state === "flagged");
  const anyFailed = allResults.some((r) => r.status === "FAILED");
  const headState = inFlight.size ? "working"
    : planStatus === "BLOCKED-NEVER" || planStatus === "DECLINED" ? "error"
    : planStatus === "NEEDS-APPROVAL" || flaggedBox ? "thinking"
    : anyFailed ? "error"
    : planStatus === "COMPLETED" ? "happy"
    : "idle";
  const head = {
    label: "Chief of Staff",
    state: headState,
    currentJob: inFlightStep ? inFlightStep.title
      : flaggedBox ? `waiting on you: ${flaggedBox.currentStep}`
      : plan ? String(plan.job || "").slice(0, 120)
      : "standing by",
    verifyingLine: `verifying ${memory.gate.passed}/${memory.gate.total} teams`,
  };

  // --- stats --------------------------------------------------------
  const stats = {
    agentsHired: { value: CREW.reduce((a, t) => a + 1 + t.specialists.length, 0), total: CREW.reduce((a, t) => a + 1 + t.specialists.length, 0) },
    teamsLive: { value: boxes.filter((b) => b.state !== "idle").length, total: CREW.length },
    tasksDone: verify.passed,
    verified: { value: memory.gate.passed, total: CREW.length },
  };

  // --- architecture strip -------------------------------------------
  const anyStarted = started.size > 0;
  const archStates = [
    plan ? "done" : "current",
    steps.some((s) => teamForOwner(s.owner)) ? "done" : plan ? "current" : "todo",
    anyStarted ? (inFlight.size ? "current" : "done") : "todo",
    notes.length ? "done" : "todo",
    runStatus ? "done" : verify.total ? "current" : "todo",
    planStatus === "NEEDS-APPROVAL" || flaggedBox ? "current" : planApproved || approvedSteps.size ? "done" : "todo",
  ];
  if (planStatus === "COMPLETED") archStates.fill("done");
  const architecture = ARCHITECTURE.map((label, i) => ({ n: i + 1, label, state: archStates[i] }));

  // --- company log ----------------------------------------------------
  const stepTitle = (index) => (steps[index] ? steps[index].title : `step ${index + 1}`);
  const stepOwner = (index) => (steps[index] ? steps[index].owner : "roboto");
  const log = [];
  for (const e of entries) {
    if (e.type === "plan-created") log.push({ t: e.t, time: hhmm(e.t), tag: "plan", text: `Plan created · ${e.steps} steps · budget ${e.effectiveBudget} calls` });
    else if (e.type === "plan-approved") log.push({ t: e.t, time: hhmm(e.t), tag: "approve", text: "Plan approved — running" });
    else if (e.type === "plan-declined") log.push({ t: e.t, time: hhmm(e.t), tag: "decline", text: "Plan declined — nothing ran" });
    else if (e.type === "step-approved") log.push({ t: e.t, time: hhmm(e.t), tag: "approve", text: `Step ${e.index + 1} approved: "${stepTitle(e.index)}"` });
    else if (e.type === "step-start") log.push({ t: e.t, time: hhmm(e.t), tag: "work", text: `${stepOwner(e.index)} started "${stepTitle(e.index)}"` });
    else if (e.type === "step-result") {
      const r = e.result || {};
      const tag = r.status === "OK" ? "done" : r.status === "BLOCKED" ? "gate" : "fail";
      const text = r.status === "OK" ? `${stepOwner(e.index)} · ${r.summary || stepTitle(e.index)}`
        : r.status === "BLOCKED" ? `${stepOwner(e.index)} needs your approval: "${stepTitle(e.index)}"`
        : `${stepOwner(e.index)} failed: ${(r.error && r.error.message) || stepTitle(e.index)}`;
      log.push({ t: e.t, time: hhmm(e.t), tag, text: String(text).slice(0, 160) });
    } else if (e.type === "run-status") log.push({ t: e.t, time: hhmm(e.t), tag: "status", text: `Run ${e.status} · ${e.callsUsed} calls used` });
  }
  log.reverse();

  return {
    kind: "stage-state",
    planId: plan ? plan.planId : null,
    planStatus,
    job: plan ? plan.job : null,
    stats,
    head,
    verify,
    memory,
    boxes,
    architecture,
    toolbox: toolbox(),
    log: log.slice(0, 14),
  };
}

module.exports = { CREW, teamForOwner, buildStageState };
