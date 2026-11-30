import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import anime from "animejs";
import { RobotHead } from "robot-heads";
import { api } from "./api";
import {
  APPROVAL_WINDOW_MS,
  approvalMsRemaining,
  computeSummonWindows,
  headStateForAgentState,
  normalizeApproval,
} from "./summon-helpers.mjs";

/**
 * AgentSummonLayer (V2, P1.5 + P1.6) — delegation made visible, and
 * the approval gate made visible.
 *
 * P1.5: when a delegation fires (head conversation, voice or typed,
 * or the composer), each working agent's environment pops up here —
 * animated in with Anime.js spring easing (Kevin's pick; the CSS
 * keyframe on .summon-pop is the fallback feel) — live with the
 * agent's job, status, log tail / run summary, and its sandbox live
 * view when one exists. Dismissing a window never touches the run.
 *
 * P1.6: when anything hits the approval gate — a NEEDS-APPROVAL plan
 * or a gated voice intent — the approval pop-up appears here with
 * Accept / Decline only. Accept runs the engine's real approval path
 * (POST /api/approvals/decide re-submits the plan approved; a voice
 * intent is answered through the wiring's own yes/no). Decline,
 * dismiss, and timeout all mean decline — fail-closed.
 *
 * Mounted in both the dashboard and the companion; the companion
 * variant shows approvals + the front-center window only (its window
 * is small by design).
 */

type VoiceStatus = {
  screens?: Array<{ id: string; job: string; status: string; liveViewUrl?: string; lastLog?: string }>;
  pendingApproval?: { job: string; agentId: string } | null;
  lastSummon?: { agentId: string; at: number; job?: string } | null;
};

type BoardItem = { agentId: string; brief: string; status: string; agentState: string; summary?: string };
type Board = { planId: string; state: string; items: BoardItem[] };

type PlanApproval = {
  id: string;
  job: string;
  instruction?: string;
  items: number;
  effectiveBudget: number;
  model?: string | null;
  expiresAt: number;
  status: string;
};

function springIn(el: HTMLElement | null) {
  if (!el) return;
  try {
    el.style.animation = "none";
    anime({
      targets: el,
      scale: [0.55, 1],
      translateY: [26, 0],
      opacity: [0, 1],
      easing: "spring(1, 90, 11, 0)",
      duration: 900,
    });
  } catch {
    el.style.animation = "";
  }
}

export default function AgentSummonLayer({ variant = "dashboard" }: { variant?: "dashboard" | "companion" }) {
  const [voice, setVoice] = useState<VoiceStatus>({});
  const [boards, setBoards] = useState<Board[]>([]);
  const [planApprovals, setPlanApprovals] = useState<PlanApproval[]>([]);
  const [dismissed, setDismissed] = useState<Record<string, string>>({});
  const [voiceIntentSince, setVoiceIntentSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const decidedRef = useRef<Set<string>>(new Set());

  const refresh = useCallback(async () => {
    try {
      const [status, approvals, runs] = await Promise.all([
        api<VoiceStatus>("/api/voice/status"),
        api<{ pending: PlanApproval[] }>("/api/approvals"),
        api<{ runs: Array<{ planId: string; state: string }> }>("/api/runs/list"),
      ]);
      setVoice(status);
      setPlanApprovals((approvals.pending || []).filter((a) => a.status === "pending"));
      const live = (runs.runs || []).filter((r) => r.state === "RUNNING" || r.state === "NOT-STARTED").slice(0, 3);
      const next: Board[] = [];
      for (const run of live) {
        try {
          const board = await api<{ board: { items: BoardItem[] } }>(`/api/runs/board?planId=${encodeURIComponent(run.planId)}`);
          next.push({ planId: run.planId, state: run.state, items: board.board.items || [] });
        } catch { /* board not readable yet */ }
      }
      setBoards(next);
    } catch { /* API not up yet — the next tick retries */ }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => { void refresh(); setNow(Date.now()); }, 1200);
    const bridge = window.orchestraDesktop;
    const off = bridge?.onVoiceState?.((payload) => {
      const p = payload as VoiceStatus;
      setVoice((prev) => ({ ...prev, ...p }));
    });
    return () => { window.clearInterval(id); off?.(); };
  }, [refresh]);

  // Voice-intent approvals get the same fail-closed 120s window the
  // plan approvals carry in the registry.
  const voicePending = voice.pendingApproval || null;
  useEffect(() => {
    if (voicePending) setVoiceIntentSince((prev) => prev ?? Date.now());
    else setVoiceIntentSince(null);
  }, [voicePending?.job]);

  const approvals = useMemo(() => {
    const list = planApprovals.map((a) => normalizeApproval({ kind: "plan", ...a }));
    if (voicePending) {
      list.push(normalizeApproval({
        kind: "voice-intent",
        pending: voicePending,
        expiresAt: voiceIntentSince ? voiceIntentSince + APPROVAL_WINDOW_MS : null,
      }));
    }
    return list.filter(Boolean) as Array<NonNullable<ReturnType<typeof normalizeApproval>>>;
  }, [planApprovals, voicePending, voiceIntentSince]);

  const decide = useCallback(async (approval: { kind: string; id: string | null; key: string }, decision: "accept" | "decline") => {
    if (decidedRef.current.has(approval.key)) return;
    decidedRef.current.add(approval.key);
    try {
      if (approval.kind === "plan" && approval.id) {
        await api("/api/approvals/decide", { method: "POST", body: JSON.stringify({ id: approval.id, decision }) });
      } else {
        // The wiring's own approval path: yes/no is its real protocol.
        await api("/api/voice/command", { method: "POST", body: JSON.stringify({ command: decision === "accept" ? "yes" : "no" }) });
      }
    } catch { /* the next poll shows the true state */ }
    void refresh();
  }, [refresh]);

  // Fail-closed: an approval that times out unanswered is declined.
  useEffect(() => {
    for (const approval of approvals) {
      if (approvalMsRemaining(approval, now) <= 0) void decide(approval, "decline");
    }
  }, [approvals, now, decide]);

  const { windows, overflow } = useMemo(
    () => computeSummonWindows({
      screens: voice.screens || [],
      boards,
      dismissed,
      lastSummon: voice.lastSummon || null,
      now,
    }),
    [voice.screens, voice.lastSummon, boards, dismissed, now],
  );

  const shownWindows = variant === "companion" ? windows.filter((w) => w.frontCenter) : windows;
  if (!approvals.length && !shownWindows.length && !overflow) return null;

  return (
    <div className={`summon-layer summon-layer-${variant}`} aria-live="polite">
      {approvals.map((approval) => {
        const seconds = Math.max(0, Math.ceil(approvalMsRemaining(approval, now) / 1000));
        return (
          <section key={approval.key} ref={springIn} className="approval-pop summon-pop" role="alertdialog" aria-label="Approval needed">
            <header>
              <strong>Approval needed</strong>
              <span className="approval-countdown" title="Unanswered approvals are declined automatically">{seconds}s</span>
              <button type="button" className="summon-close" aria-label="Dismiss (counts as decline)" onClick={() => void decide(approval, "decline")}>×</button>
            </header>
            <p className="approval-title">{approval.title}</p>
            <p className="approval-detail">{approval.detail}</p>
            <div className="approval-actions">
              <button type="button" className="approval-accept" onClick={() => void decide(approval, "accept")}>Accept</button>
              <button type="button" className="approval-decline" onClick={() => void decide(approval, "decline")}>Decline</button>
            </div>
          </section>
        );
      })}
      {shownWindows.map((w) => (
        <section key={w.key} ref={springIn} className={`summon-window summon-pop${w.frontCenter ? " summon-front" : ""}`}>
          <header>
            <RobotHead state={headStateForAgentState(w.agentState)} size={30} />
            <div className="summon-heading">
              <strong>{w.agentId}</strong>
              <span className={`summon-pill summon-pill-${String(w.agentState).toLowerCase()}`}>{w.agentState}</span>
            </div>
            <button
              type="button"
              className="summon-close"
              aria-label={`Dismiss ${w.agentId} window (the run keeps going)`}
              onClick={() => setDismissed((prev) => ({ ...prev, [w.key]: w.signature }))}
            >×</button>
          </header>
          <p className="summon-job">{w.title}</p>
          {w.liveViewUrl ? (
            <iframe className="summon-live" src={w.liveViewUrl} title={`${w.agentId} sandbox live view`} sandbox="allow-scripts" />
          ) : w.detail ? (
            <p className="summon-detail">{w.detail}</p>
          ) : null}
        </section>
      ))}
      {overflow > 0 && variant === "dashboard" ? (
        <div className="summon-overflow">+{overflow} more agent{overflow === 1 ? "" : "s"} working</div>
      ) : null}
    </div>
  );
}
