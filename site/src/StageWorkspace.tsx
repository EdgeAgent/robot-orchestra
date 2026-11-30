import { useCallback, useEffect, useRef, useState } from "react";
import { RobotHead, type RobotHeadState } from "robot-heads";
import "./stage.css";

/**
 * Robot Orchestra 0.8 — the Stage (Addendum E §3/§4).
 *
 * The layout matches the reference "AI company" board element for
 * element — header + stat tiles, command bar, /verify card, the
 * head in the centre with rings and lines out to six team boxes,
 * SHARED MEMORY under the head, architecture strip, toolbox strip,
 * company log — rendered in Robot Orchestra's own dark V2-modern
 * skin. Everything on it comes from GET /api/stage: the plan
 * runner's journal, rendered. A box animates only while its state
 * says its bot is working or waiting on the user — never for
 * decoration.
 */

type Specialist = { name: string; state: string };
type Box = {
  id: string;
  name: string;
  column: "left" | "right";
  jobLine: string;
  lead: string;
  stack: string[];
  routine: string;
  specialists: Specialist[];
  state: string;
  currentStep: string | null;
  flaggedStepIndex: number | null;
  metric: { label: string; value: number; total: number; dots: string[] };
};
type StageState = {
  planId: string | null;
  planStatus: string;
  job: string | null;
  stats: {
    agentsHired: { value: number; total: number };
    teamsLive: { value: number; total: number };
    tasksDone: number;
    verified: { value: number; total: number };
  };
  head: { label: string; state: string; currentJob: string; verifyingLine: string };
  verify: { total: number; passed: number; sentBack: number; blocked: number };
  memory: {
    name: string;
    noteCount: number;
    notes: { team: string | null; category: string; text: string; status: string }[];
    gate: { dots: { team: string; state: string }[]; passed: number; total: number };
  };
  boxes: Box[];
  architecture: { n: number; label: string; state: string }[];
  toolbox: { groups: { permissionClass: string; label: string; tools: { name: string; tier: number }[] }[] };
  log: { t: string; time: string; tag: string; text: string }[];
};
type PlanSummary = { planId: string; job: string; steps: number; updatedAt: string };
type Props = { model: string; onNotice: (text: string) => void };

const TEAM_COLORS: Record<string, string> = {
  research: "#38bdf8",
  leads: "#818cf8",
  inbox: "#2dd4bf",
  content: "#fb7185",
  sales: "#fbbf24",
  books: "#a78bfa",
};

const headState = (state: string): RobotHeadState =>
  (["idle", "thinking", "searching", "listening", "speaking", "working", "happy", "error", "sleeping"].includes(state)
    ? state
    : "idle") as RobotHeadState;

function TeamBox({ box, busy, onApproveStep }: { box: Box; busy: boolean; onApproveStep: (index: number) => void }) {
  const color = TEAM_COLORS[box.id] || "#9a91ff";
  const badge = box.state === "working" ? "LIVE"
    : box.state === "flagged" ? "NEEDS YOU"
    : box.state === "done" ? "DONE"
    : box.state === "failed" ? "FAILED"
    : box.state === "active" ? "ACTIVE"
    : "IDLE";
  return (
    <article className="stage-box" data-state={box.state} style={{ ["--team" as string]: color }}>
      <header className="stage-box-head">
        <span>{box.name.toUpperCase()}</span>
        <span className={`stage-badge b-${box.state}`}>{badge}</span>
      </header>
      <div className="stage-box-job">
        <span className="stage-box-icon" aria-hidden="true">{box.name.slice(0, 1)}</span>
        <div>
          <b>{box.jobLine}</b>
          <small>Lead · {box.stack.join(" · ")}</small>
        </div>
      </div>
      <div className="stage-specialists">
        {box.specialists.map((s) => (
          <div key={s.name} className="stage-specialist" data-state={s.state}>
            <span className="stage-spec-icon" aria-hidden="true">{s.name.slice(0, 1)}</span>
            <small>{s.name}</small>
          </div>
        ))}
      </div>
      {box.currentStep && (
        <p className="stage-current">{box.state === "flagged" ? "Waiting on you: " : "Now: "}{box.currentStep}</p>
      )}
      {box.state === "flagged" && box.flaggedStepIndex !== null && (
        <button className="stage-approve" disabled={busy} onClick={() => onApproveStep(box.flaggedStepIndex!)}>
          Approve this step
        </button>
      )}
      <footer className="stage-metric">
        <div>
          <small>{box.metric.label}</small>
          <b>{box.metric.value}</b>
        </div>
        <div className="stage-dots" aria-hidden="true">
          {box.metric.dots.map((d, i) => <span key={i} className={`stage-dot d-${d}`} />)}
        </div>
      </footer>
    </article>
  );
}

export function StageWorkspace({ model, onNotice }: Props) {
  const [stage, setStage] = useState<StageState | null>(null);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [planId, setPlanId] = useState<string>("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const planIdRef = useRef("");
  planIdRef.current = planId;

  const loadStage = useCallback(async (id?: string) => {
    const target = id !== undefined ? id : planIdRef.current;
    const response = await fetch(`/api/stage${target ? `?planId=${encodeURIComponent(target)}` : ""}`, { cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json();
    setStage(body.stage as StageState);
    setPlans((body.plans ?? []) as PlanSummary[]);
    if (!planIdRef.current && body.stage?.planId) setPlanId(body.stage.planId);
  }, []);

  useEffect(() => { void loadStage(""); }, [loadStage]);
  useEffect(() => {
    const timer = window.setInterval(() => { void loadStage(); }, 1500);
    return () => window.clearInterval(timer);
  }, [loadStage]);

  const post = async (path: string, payload: Record<string, unknown>) => {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(body.error || `Request failed: ${path}`));
    return body;
  };

  const runGoal = async () => {
    const job = goal.trim();
    if (!job || busy) return;
    setBusy(true);
    setPlanId("");
    try {
      const body = await post("/api/plans", { job, model });
      setPlanId(body.plan.planId);
      setStage(body.stage as StageState);
      onNotice(`Plan ${body.summary.status.toLowerCase().replace(/-/g, " ")} — ${body.summary.results?.length ?? 0}/${body.plan.steps.length} steps banked.`);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Could not run that goal.");
    } finally {
      setBusy(false);
      void loadStage("");
    }
  };

  const decide = async (decision: "accept" | "decline") => {
    if (!planId || busy) return;
    setBusy(true);
    try {
      await post("/api/plans/decide", { planId, decision });
      if (decision === "accept") {
        const body = await post("/api/plans/resume", { planId, model, approved: true });
        setStage(body.stage as StageState);
        onNotice(`Plan approved and ${body.summary.status.toLowerCase().replace(/-/g, " ")}.`);
      } else {
        onNotice("Plan declined — nothing ran, and the decline is final.");
        void loadStage(planId);
      }
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Could not record that decision.");
    } finally {
      setBusy(false);
    }
  };

  const approveStep = async (index: number) => {
    if (!planId || busy) return;
    setBusy(true);
    try {
      await post("/api/plans/approve-step", { planId, index });
      const body = await post("/api/plans/resume", { planId, model });
      setStage(body.stage as StageState);
      onNotice(`Step approved — plan ${body.summary.status.toLowerCase().replace(/-/g, " ")}.`);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Could not approve that step.");
    } finally {
      setBusy(false);
      void loadStage(planId);
    }
  };

  const pickPlan = (id: string) => {
    setPlanId(id);
    void loadStage(id);
  };

  const left = stage?.boxes.filter((b) => b.column === "left") ?? [];
  const right = stage?.boxes.filter((b) => b.column === "right") ?? [];
  const archCurrent = stage ? stage.architecture.findIndex((s) => s.state === "current") : -1;
  const archStep = archCurrent >= 0 ? archCurrent + 1 : stage ? stage.architecture.filter((s) => s.state === "done").length : 0;
  let chipNumber = 0;

  return (
    <div className="stage">
      <header className="stage-header">
        <div className="stage-brand">
          <RobotHead size={44} state={stage ? headState(stage.head.state) : "idle"} color="#394d98" trimColor="#879ad4" interactive={false} />
          <div>
            <h2>Robot Orchestra</h2>
            <p>one person · 24 agents · one company</p>
            <span className="stage-chip">THE STAGE · CHIEF OF STAFF</span>
          </div>
        </div>
        <div className="stage-stats-wrap">
          <div className="stage-stats">
            <div className="stage-stat"><b>{stage ? `${stage.stats.agentsHired.value}/${stage.stats.agentsHired.total}` : "–"}</b><small>agents hired</small></div>
            <div className="stage-stat"><b>{stage ? `${stage.stats.teamsLive.value}/${stage.stats.teamsLive.total}` : "–"}</b><small>teams live</small></div>
            <div className="stage-stat"><b>{stage ? stage.stats.tasksDone : "–"}</b><small>tasks done</small></div>
            <div className="stage-stat"><b>{stage ? `${stage.stats.verified.value}/${stage.stats.verified.total}` : "–"}</b><small>verified</small></div>
          </div>
          <p className="stage-live-line">
            <span className={`stage-live-dot${stage && stage.head.state === "working" ? " on" : ""}`} />
            {stage && stage.head.state === "working" ? "LIVE · verifying every output" : `STATUS · ${(stage?.planStatus ?? "NO-PLAN").toLowerCase().replace(/-/g, " ")}`}
          </p>
        </div>
      </header>

      <form className="stage-command" onSubmit={(e) => { e.preventDefault(); void runGoal(); }}>
        <span className="stage-prompt">~/roboto&nbsp;$</span>
        <span className="stage-cmd-word">goal&nbsp;&quot;</span>
        <input
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder="launch v2 this week"
          aria-label="Goal for the company"
        />
        <span className="stage-cmd-flags">&quot;&nbsp;--delegate&nbsp;--verify&nbsp;--ask-me</span>
        <span className="stage-cmd-tasks">{stage ? stage.stats.tasksDone : 0} tasks</span>
        <button type="submit" className="stage-run" disabled={busy || !goal.trim()}>{busy ? "Running…" : "Run"}</button>
      </form>

      {plans.length > 1 && (
        <div className="stage-plans">
          <span>Plans:</span>
          {plans.slice(0, 5).map((p) => (
            <button key={p.planId} className={p.planId === planId ? "active" : ""} onClick={() => pickPlan(p.planId)}>
              {p.job || p.planId}
            </button>
          ))}
        </div>
      )}

      {stage?.planStatus === "NEEDS-APPROVAL" && (
        <div className="stage-gatebar">
          <p><b>This plan crosses the 20-call gate line.</b> Nothing has run yet — approve it and it executes, decline it and it never will.</p>
          <div>
            <button className="stage-approve" disabled={busy} onClick={() => void decide("accept")}>Approve plan</button>
            <button className="stage-decline" disabled={busy} onClick={() => void decide("decline")}>Decline</button>
          </div>
        </div>
      )}
      {stage?.planStatus === "DECLINED" && (
        <div className="stage-gatebar declined"><p><b>Plan declined.</b> The decline is recorded in the journal and is final.</p></div>
      )}
      {stage?.planStatus === "BLOCKED-NEVER" && (
        <div className="stage-gatebar declined"><p><b>Blocked.</b> This plan contains a Never-tier step. No approval can cure it — the plan does not run.</p></div>
      )}

      <div className="stage-board">
        <svg className="stage-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line x1="50" y1="46" x2="16" y2="16" /><line x1="50" y1="46" x2="16" y2="50" /><line x1="50" y1="46" x2="16" y2="84" />
          <line x1="50" y1="46" x2="84" y2="16" /><line x1="50" y1="46" x2="84" y2="50" /><line x1="50" y1="46" x2="84" y2="84" />
        </svg>
        <div className="stage-col">
          {left.map((box) => <TeamBox key={box.id} box={box} busy={busy} onApproveStep={(i) => void approveStep(i)} />)}
        </div>
        <div className="stage-centre">
          <div className="stage-verify">
            <div className="stage-verify-top">
              <b>/verify</b>
              <small>verifier<br />by Roboto</small>
            </div>
            <p>checks every output before it is banked</p>
            <span className="stage-verify-pill">
              ✓ {stage ? stage.verify.passed : 0}/{stage ? stage.verify.total : 0} passed
              {stage && stage.verify.sentBack ? ` · ${stage.verify.sentBack} sent back` : ""}
              {stage && stage.verify.blocked ? ` · ${stage.verify.blocked} at the gate` : ""}
            </span>
          </div>
          <div className="stage-head-wrap">
            <div className="stage-rings" aria-hidden="true"><span /><span /><span /></div>
            <div className={`stage-head${stage && stage.head.state === "working" ? " is-working" : ""}`}>
              <RobotHead size={168} state={stage ? headState(stage.head.state) : "idle"} color="#394d98" trimColor="#879ad4" interactive={false} />
            </div>
            <span className="stage-head-label">CHIEF OF STAFF</span>
            <small className="stage-head-job">{stage ? stage.head.currentJob : "standing by"}</small>
            <small className="stage-head-verify">{stage ? stage.head.verifyingLine : ""}</small>
          </div>
          <div className="stage-memory">
            <header>
              <b>SHARED MEMORY</b>
              <small>{stage ? stage.memory.name : "planner journal"} · {stage ? stage.memory.noteCount : 0} notes</small>
            </header>
            <div className="stage-notes">
              {stage && stage.memory.notes.length ? stage.memory.notes.map((n, i) => (
                <p key={i}><span className={`stage-note-tag t-${n.team ?? "head"}`}>{n.category}</span> {n.text}</p>
              )) : <p className="stage-notes-empty">No notes yet — finished work writes here, where every bot can read it.</p>}
            </div>
            <footer>
              <span>VERIFICATION GATE</span>
              <span className="stage-gate-dots" aria-hidden="true">
                {stage?.memory.gate.dots.map((d) => <span key={d.team} className={`stage-gate-dot g-${d.state}`} />)}
              </span>
              <small>{stage ? stage.memory.gate.passed : 0}/{stage ? stage.memory.gate.total : 6} passed</small>
            </footer>
          </div>
        </div>
        <div className="stage-col">
          {right.map((box) => <TeamBox key={box.id} box={box} busy={busy} onApproveStep={(i) => void approveStep(i)} />)}
        </div>
      </div>

      <div className="stage-arch">
        <span className="stage-arch-label">ONE GOAL · 24 HANDS · THE ARCHITECTURE</span>
        <div className="stage-arch-pills">
          {stage?.architecture.map((s) => (
            <span key={s.n} className={`stage-arch-pill a-${s.state}`}><b>{String(s.n).padStart(2, "0")}</b> {s.label}</span>
          ))}
        </div>
        <span className="stage-arch-step">step {archStep}/6</span>
      </div>

      <div className="stage-stack-strip">
        <div className="stage-stack-side">
          <b>THE TOOLBOX · LIVE</b>
          {stage?.toolbox.groups.map((g) => (
            <small key={g.permissionClass}><span className={`stage-stack-dot c-${g.permissionClass.toLowerCase()}`} />{g.label}</small>
          ))}
        </div>
        <div className="stage-chips">
          {stage?.toolbox.groups.map((g) => g.tools.map((t) => (
            <span key={t.name} className={`stage-chip-item c-${g.permissionClass.toLowerCase()}`}>
              <b>{String(++chipNumber).padStart(2, "0")}</b> {t.name}
            </span>
          )))}
        </div>
      </div>

      <div className="stage-log">
        <header>
          <b>COMPANY LOG</b>
          <small>chief · leads · specialists · memory · verify · you</small>
        </header>
        {stage && stage.log.length ? stage.log.map((l, i) => (
          <div key={i} className="stage-log-row">
            <span className="stage-log-time">{l.time}</span>
            <span className={`stage-log-tag tag-${l.tag}`}>{l.tag}</span>
            <span className="stage-log-text">{l.text}</span>
          </div>
        )) : <p className="stage-log-empty">Nothing yet — run a goal and the company log fills from the journal.</p>}
      </div>
    </div>
  );
}
