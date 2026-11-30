import { useCallback, useEffect, useState } from "react";
import { LockedBanner, useLicense } from "./LicensePanel";

/**
 * CouncilWorkspace (V2, P7) — Council Mode, light.
 *
 * Pose a decision; four seats deliberate in the open — Scout
 * (evidence), Builder (feasibility), Reviewer (risk), and the
 * Finance Director (money: authors the limits in the record, never
 * approves). The consensus bar is 0.70: at or above it the council's
 * verdict is PROCEED, below it DOES-NOT-PROCEED. Either way the
 * record is frozen the moment the session ends; outcomes are scored
 * later, appended, never edited into the verdict.
 *
 * Council Mode executes nothing. PROCEED is an endorsement —
 * acting on it stays with you and the normal task paths.
 */

type Seat = {
  seat: string;
  name: string;
  stance: "FOR" | "AGAINST" | "ABSTAIN";
  confidence: number;
  reasoning: string;
  error?: string | null;
};
type Session = {
  id: string;
  question: string;
  createdAt: string;
  scoutBrief: string;
  seats: Seat[];
  consensus: number;
  consensusBar: number;
  verdict: "PROCEED" | "DOES-NOT-PROCEED";
  moneyLimits: string;
  outcome: { note: string; at: string } | null;
};
type SessionSummary = {
  id: string;
  question: string;
  verdict: string;
  consensus: number;
  createdAt: string;
  outcome: { note: string; at: string } | null;
};

type Props = { onNotice: (text: string) => void };

export function CouncilWorkspace({ onNotice }: Props) {
  const { license } = useLicense();
  const locked = license != null && !license.unlocked;
  const [question, setQuestion] = useState("");
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [current, setCurrent] = useState<Session | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomeDraft, setOutcomeDraft] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/council", { cache: "no-store" });
      if (response.ok) setSessions((((await response.json()).sessions ?? []) as SessionSummary[]));
    } catch { /* next mount retries */ }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const open = async (id: string) => {
    try {
      const response = await fetch(`/api/council?id=${encodeURIComponent(id)}`, { cache: "no-store" });
      if (response.ok) setCurrent(((await response.json()).session ?? null) as Session | null);
    } catch { /* ignore */ }
  };

  const deliberate = async () => {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/council/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(body.error || "The council could not sit."));
      setCurrent(body.session as Session);
      setQuestion("");
      onNotice(`Council verdict: ${(body.session as Session).verdict}.`);
      void load();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "The council could not sit.");
    } finally {
      setBusy(false);
    }
  };

  const score = async () => {
    if (!current || !outcomeDraft.trim()) return;
    try {
      const response = await fetch("/api/council/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: current.id, outcome: outcomeDraft.trim() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(body.error || "Could not record the outcome."));
      setCurrent(body.session as Session);
      setOutcomeDraft("");
      void load();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Could not record the outcome.");
    }
  };

  const pct = (n: number) => `${Math.round(n * 100)}%`;

  return (
    <div className="runs-workspace">
      <section className="runs-head">
        <p className="brain-kicker">COUNCIL MODE</p>
        <h2>Decisions, argued in the open.</h2>
        <p className="runs-sub">
          Four seats — Scout, Builder, Reviewer, and the Finance Director — argue your decision.
          Consensus at or above {pct(0.7)} endorses proceeding; below it, the council says do not.
          The record is frozen either way. The council executes nothing.
        </p>
      </section>

      <LockedBanner license={license} />

      <section className="council-ask">
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Pose a decision — e.g. “Should we raise the price of the lead pack from $149 to $179?”"
          rows={3}
          disabled={busy || locked}
        />
        <button className="button" disabled={busy || !question.trim() || locked} onClick={() => void deliberate()}>
          {busy ? "The council is deliberating…" : locked ? "Convene the council (V2 locked)" : "Convene the council"}
        </button>
      </section>

      {current && (
        <section className="council-session">
          <header className="council-verdict">
            <div>
              <b>{current.question}</b>
              <small>Frozen {new Date(current.createdAt).toLocaleString()}</small>
            </div>
            <div className={`council-verdict-badge v-${current.verdict === "PROCEED" ? "proceed" : "stop"}`}>
              {current.verdict}
            </div>
          </header>
          <div className="council-bar" role="img" aria-label={`Consensus ${pct(current.consensus)} against a ${pct(current.consensusBar)} bar`}>
            <div className="council-bar-fill" style={{ width: pct(current.consensus) }} />
            <div className="council-bar-mark" style={{ left: pct(current.consensusBar) }} />
          </div>
          <p className="council-consensus">Consensus {pct(current.consensus)} · bar {pct(current.consensusBar)}</p>

          <details className="council-scout">
            <summary>Scout's evidence pass</summary>
            <p>{current.scoutBrief}</p>
          </details>

          <div className="council-seats">
            {current.seats.map((seat) => (
              <article key={seat.seat} className={`council-seat s-${seat.stance.toLowerCase()}`}>
                <header>
                  <b>{seat.name}</b>
                  <span>{seat.stance} · {seat.confidence}%</span>
                </header>
                <p>{seat.error ? `Seat unavailable: ${seat.error}` : seat.reasoning}</p>
              </article>
            ))}
          </div>

          <p className="council-money"><b>Money limits (Finance Director):</b> {current.moneyLimits}</p>

          {current.outcome ? (
            <p className="council-outcome"><b>Outcome scored:</b> {current.outcome.note} <small>({new Date(current.outcome.at).toLocaleString()})</small></p>
          ) : (
            <div className="council-score">
              <input
                value={outcomeDraft}
                onChange={(e) => setOutcomeDraft(e.target.value)}
                placeholder="Later: what actually happened? Score it against the frozen verdict."
              />
              <button className="button ghost" disabled={!outcomeDraft.trim()} onClick={() => void score()}>Score outcome</button>
            </div>
          )}
        </section>
      )}

      {!!sessions.length && (
        <section className="council-history">
          <h3>Past sessions</h3>
          {sessions.map((s) => (
            <button key={s.id} className="council-history-item" onClick={() => void open(s.id)}>
              <b>{s.question}</b>
              <small>{s.verdict} · {pct(s.consensus)} · {new Date(s.createdAt).toLocaleString()}{s.outcome ? " · scored" : ""}</small>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
