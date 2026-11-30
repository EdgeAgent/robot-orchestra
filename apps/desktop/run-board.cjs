"use strict";
/**
 * Robot Orchestra 0.7.1 — Run Board state.
 *
 * The Run Board is a VIEW, not a second source of truth: everything on
 * it is derived from the plan + the runner's journal on disk. Route,
 * budget used vs cap, failure policy, run state, and one results row
 * per item. If the journal doesn't say it, the board doesn't show it.
 */
function boardFromRun(plan, journal) {
  const entries = Array.isArray(journal) ? journal : [];
  const results = new Map();
  let state = "NOT-STARTED";
  let callsUsed = 0;
  for (const e of entries) {
    if (e.type === "item-result") results.set(e.index, e.result);
    if (e.type === "run-status") { state = e.status; callsUsed = e.callsUsed; }
    if (e.type === "item-start" && state === "NOT-STARTED") state = "RUNNING";
  }
  const items = plan.items.map((pi) => {
    const r = results.get(pi.index);
    // Agent-state taxonomy (the Herdr lesson, adopted 2026-11-10):
    // every agent is always in exactly one visible state —
    // WORKING, BLOCKED, DONE or IDLE.
    const agentState = r
      ? r.status === "OK" ? "DONE" : r.status === "BLOCKED" ? "BLOCKED" : "DONE"
      : state === "RUNNING" ? "WORKING" : "IDLE";
    return {
      index: pi.index,
      brief: pi.brief,
      agentId: pi.agentId,
      status: r ? r.status : (state === "RUNNING" ? "RUNNING" : "PENDING"),
      agentState,
      summary: r ? r.summary : "",
      error: r ? r.error : null,
      artifacts: r && Array.isArray(r.artifacts) ? r.artifacts : [],
    };
  });
  const done = items.filter((i) => i.status === "OK" || i.status === "FAILED").length;
  // The "needs you" queue: a blocked agent raises its hand with its
  // question instead of sitting silent. This is the notification feed
  // the surface renders — finish, blocked, question.
  const needsYou = items
    .filter((i) => i.status === "BLOCKED")
    .map((i) => ({ index: i.index, brief: i.brief, agentId: i.agentId, question: i.error ? i.error.message : "" }));
  const notifications = [
    ...needsYou.map((n) => ({ type: "blocked", ...n })),
    ...(state === "COMPLETED" ? [{ type: "finished", planId: plan.planId }] : []),
    ...(state === "NEEDS-INPUT" ? [{ type: "question", count: needsYou.length }] : []),
  ];
  return {
    planId: plan.planId,
    route: plan.route,
    state,
    failurePolicy: plan.failurePolicy || "COLLECT",
    budgetUsed: callsUsed,
    budgetCap: plan.effectiveBudget,
    needsGate: !!plan.needsGate,
    progress: { done, total: items.length, failed: items.filter((i) => i.status === "FAILED").length, blocked: needsYou.length },
    needsYou,
    notifications,
    items,
  };
}

module.exports = { boardFromRun };
