/**
 * Robot Orchestra — summon helpers (V2, P1.5 + P1.6).
 *
 * Pure logic for the delegation pop-ups, kept Electron/React-free so
 * it is testable with plain node --test (same pattern as
 * voice-protocol.mjs). The React layer (AgentSummonLayer.tsx) feeds
 * it the app's own state — voice screens from /api/voice/status and
 * run boards from /api/runs — and renders what it returns.
 *
 * Rules:
 *  - One window per agent environment. A voice screen and a run-board
 *    item for the same agent are the same agent, but different
 *    environments, so they get different windows (keyed by kind).
 *  - A dismissed window stays dismissed until its signature (job +
 *    status) changes — new work on that agent resurfaces it.
 *  - The most recent named summon is front-and-center; the rest tile.
 *  - Approvals are fail-closed: an approval whose countdown has run
 *    out is decided "decline" by the caller, never left hanging.
 */

export const MAX_SUMMON_WINDOWS = 6;
export const APPROVAL_WINDOW_MS = 120000;

const SCREEN_STATE = {
  running: "WORKING",
  paused: "BLOCKED",
  stopped: "IDLE",
  done: "DONE",
  failed: "DONE",
  takeover: "WORKING",
};

export function screenAgentState(status) {
  return SCREEN_STATE[String(status || "").toLowerCase()] || "IDLE";
}

export function headStateForAgentState(agentState) {
  switch (agentState) {
    case "WORKING": return "working";
    case "BLOCKED": return "thinking";
    case "DONE": return "happy";
    default: return "sleeping";
  }
}

function signatureOf(kind, id, job, status) {
  return `${kind}:${id}|${String(job || "")}|${String(status || "")}`;
}

/**
 * Compute the pop-up windows to show.
 * input: {
 *   screens: [{id, job, status, liveViewUrl, lastLog}],
 *   boards: [{planId, state, items: [{agentId, brief, status, agentState, summary}]}],
 *   dismissed: { [key]: signature },
 *   lastSummon: {agentId, at} | null,
 *   now: number,
 * }
 * Returns { windows: [...], overflow: number }.
 */
export function computeSummonWindows(input) {
  const { screens = [], boards = [], dismissed = {}, lastSummon = null, now = Date.now() } = input || {};
  const all = [];

  for (const s of screens) {
    if (!s || !s.id || s.id === "boss") continue;
    if (!s.job && s.status === "stopped") continue;
    const agentState = screenAgentState(s.status);
    all.push({
      key: `screen:${s.id}`,
      kind: "screen",
      agentId: s.id,
      title: s.job || "No job yet",
      status: s.status,
      agentState,
      liveViewUrl: s.liveViewUrl || null,
      detail: s.lastLog || "",
      signature: signatureOf("screen", s.id, s.job, s.status),
      updatedAt: 0,
    });
  }

  for ( const board of boards ) {
    if (!board || !Array.isArray(board.items)) continue;
    const boardActive = board.state === "RUNNING" || board.state === "NOT-STARTED";
    for (const item of board.items) {
      if (!item || !item.agentId) continue;
      // Finished runs keep their windows only while they are the
      // freshest thing on screen; an idle board shows nothing.
      if (!boardActive && item.agentState !== "BLOCKED") continue;
      all.push({
        key: `run:${board.planId}:${item.agentId}`,
        kind: "run",
        agentId: item.agentId,
        title: item.brief || "",
        status: item.status || "",
        agentState: item.agentState || "IDLE",
        liveViewUrl: null,
        detail: item.summary || (item.error ? item.error.message : "") || "",
        signature: signatureOf("run", `${board.planId}:${item.agentId}`, item.brief, item.status),
        updatedAt: 0,
      });
    }
  }

  const visible = all.filter((w) => dismissed[w.key] !== w.signature);

  // Front and center: the agent named in the most recent summon
  // (within 60s) leads; everyone else tiles behind in stable order.
  const summonFresh = lastSummon && typeof lastSummon.at === "number" && now - lastSummon.at < 60000;
  visible.sort((a, b) => {
    const aFront = summonFresh && a.agentId === lastSummon.agentId ? 0 : 1;
    const bFront = summonFresh && b.agentId === lastSummon.agentId ? 0 : 1;
    if (aFront !== bFront) return aFront - bFront;
    return a.key.localeCompare(b.key);
  });
  for (const w of visible) w.frontCenter = summonFresh && w.agentId === lastSummon.agentId;

  return {
    windows: visible.slice(0, MAX_SUMMON_WINDOWS),
    overflow: Math.max(0, visible.length - MAX_SUMMON_WINDOWS),
  };
}

/** Milliseconds left on an approval; <= 0 means fail-closed decline. */
export function approvalMsRemaining(approval, now = Date.now()) {
  if (!approval || typeof approval.expiresAt !== "number") return APPROVAL_WINDOW_MS;
  return approval.expiresAt - now;
}

/**
 * Normalize the two gate sources into one pop-up shape:
 *  - kind "plan": a NEEDS-APPROVAL composer plan (approvals.cjs record)
 *  - kind "voice-intent": voice-wiring's pendingApproval {job, agentId}
 */
export function normalizeApproval(source) {
  if (!source) return null;
  if (source.kind === "plan") {
    return {
      key: `approval:${source.id}`,
      kind: "plan",
      id: source.id,
      title: source.instruction || source.job || "A plan",
      detail: `${source.items} item${source.items === 1 ? "" : "s"} · budget ${source.effectiveBudget} calls${source.model ? ` · ${source.model}` : ""}`,
      job: source.job,
      expiresAt: source.expiresAt,
    };
  }
  if (source.kind === "voice-intent" && source.pending) {
    return {
      key: `approval:voice:${source.pending.job}`,
      kind: "voice-intent",
      id: null,
      title: source.pending.job,
      detail: `${source.pending.agentId || "an agent"} is waiting for your yes — this action is gated (send / pay / delete class).`,
      job: source.pending.job,
      expiresAt: typeof source.expiresAt === "number" ? source.expiresAt : null,
    };
  }
  return null;
}
