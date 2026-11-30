"use strict";
/**
 * Robot Orchestra — pending-approval registry (V2, P1.6).
 *
 * Product Truth #2 in 0.7.1: a plan that returns NEEDS-APPROVAL never
 * renders anywhere — the approval gate has no visible moment. This
 * registry is the main-process half of the fix: when /api/runs refuses
 * a plan at the gate, the refusal is recorded here so the UI can show
 * an approval pop-up (what is being approved, item count, budget) with
 * exactly two actions — Accept and Decline.
 *
 * Fail-closed by construction:
 *  - Registering a record executes NOTHING. The gated plan only ever
 *    runs when a human decision of "accept" reaches main.cjs, which
 *    re-submits the job through the engine's real approval mechanism
 *    (the same /api/runs path with approved: true — the plan id is
 *    derived from the job text, so the re-submission is the same plan).
 *  - Decline, dismissal, and expiry all resolve to "declined": the
 *    record is closed and the job is never submitted.
 *  - A record can be decided exactly once.
 *
 * Conversation (voice/typed) gate intents are NOT stored here — they
 * live in voice-wiring.cjs's pendingApproval, and the pop-up decides
 * them through the wiring's own yes/no path. One gate, one store per
 * kind; this registry is only for composer plans.
 */

let counter = 0;

function createApprovalRegistry(options) {
  const opts = options || {};
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const ttlMs = typeof opts.ttlMs === "number" ? opts.ttlMs : 120000;
  const records = new Map();

  function snapshot(r) {
    return {
      id: r.id,
      kind: r.kind,
      job: r.job,
      instruction: r.instruction,
      route: r.route,
      items: r.items,
      effectiveBudget: r.effectiveBudget,
      estimatedCalls: r.estimatedCalls,
      model: r.model || null,
      parentRunId: r.parentRunId || null,
      status: r.status,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      decision: r.decision || null,
      resultSummary: r.resultSummary || null,
    };
  }

  function register(entry) {
    counter += 1;
    const createdAt = now();
    const record = {
      id: `approval-${createdAt.toString(36)}-${counter}`,
      kind: "plan",
      job: String(entry.job || ""),
      instruction: String(entry.instruction || ""),
      route: String(entry.route || ""),
      items: typeof entry.items === "number" ? entry.items : 0,
      effectiveBudget: typeof entry.effectiveBudget === "number" ? entry.effectiveBudget : null,
      estimatedCalls: typeof entry.estimatedCalls === "number" ? entry.estimatedCalls : null,
      model: entry.model ? String(entry.model) : null,
      parentRunId: entry.parentRunId ? String(entry.parentRunId) : null,
      status: "pending",
      createdAt,
      expiresAt: createdAt + ttlMs,
      decision: null,
      resultSummary: null,
    };
    records.set(record.id, record);
    return snapshot(record);
  }

  function expireStale() {
    const t = now();
    for (const r of records.values()) {
      if (r.status === "pending" && t >= r.expiresAt) {
        r.status = "declined";
        r.decision = "expired";
      }
    }
  }

  function list() {
    expireStale();
    return [...records.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(snapshot);
  }

  function pending() {
    return list().filter((r) => r.status === "pending");
  }

  function get(id) {
    expireStale();
    const r = records.get(String(id));
    return r ? snapshot(r) : null;
  }

  /** Decide once. Returns the record, or null when unknown/decided. */
  function decide(id, decision) {
    expireStale();
    const r = records.get(String(id));
    if (!r || r.status !== "pending") return null;
    if (decision === "accept") {
      r.status = "accepted";
      r.decision = "accept";
    } else {
      r.status = "declined";
      r.decision = decision === "expired" ? "expired" : "decline";
    }
    return snapshot(r);
  }

  function complete(id, resultSummary) {
    const r = records.get(String(id));
    if (r) r.resultSummary = resultSummary || null;
    return r ? snapshot(r) : null;
  }

  return { register, list, pending, get, decide, complete };
}

module.exports = { createApprovalRegistry };
