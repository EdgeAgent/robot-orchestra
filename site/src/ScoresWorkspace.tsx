import { useCallback, useEffect, useState } from "react";
import { LockedBanner, useLicense } from "./LicensePanel";

/**
 * ScoresWorkspace (V2, P6) — the Scores screen the engine always had
 * an API for but 0.7.1 never shipped a UI for.
 *
 * A Score is a saved, named plan. From here: see every Score (name,
 * source route, item count, schedule, gate flag), and re-run one in
 * a single action. The re-run goes through POST /api/runs with the
 * Score's name — the same composer/runner path as any job, parented
 * to the Score's source plan, and the approval rules are unchanged:
 * a re-run that trips the gate comes back NEEDS-APPROVAL and the
 * approval pop-up (AgentSummonLayer) takes it from there.
 * Saving happens where jobs complete: Runs → "Save as Score".
 */

type ScoreSummary = {
  name: string;
  slug: string;
  schedule: string | null;
  route: string;
  items: number;
  savedAt: string;
  needsGate: boolean;
};

type Props = { onNotice: (text: string) => void };

const localTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? ""
    : date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function ScoresWorkspace({ onNotice }: Props) {
  const { license } = useLicense();
  const locked = license != null && !license.unlocked;
  const [scores, setScores] = useState<ScoreSummary[]>([]);
  const [busy, setBusy] = useState<string>("");
  const [lastRun, setLastRun] = useState<string>("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/scores", { cache: "no-store" });
      if (response.ok) setScores((((await response.json()).scores ?? []) as ScoreSummary[]));
    } catch { /* the next mount retries */ }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const rerun = async (score: ScoreSummary) => {
    setBusy(score.slug);
    setLastRun("");
    try {
      // The model the companion is set to use; the runs endpoint
      // validates it exactly like any other submission.
      let model = "";
      try {
        const brain = await fetch("/api/brain/state", { cache: "no-store" });
        if (brain.ok) model = String(((await brain.json()).settings?.model) || "");
      } catch { /* fall through with no model; the server answers honestly */ }
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scoreName: score.name, model }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(body.error || "The re-run was refused."));
      const status = String(body.summary?.status || "");
      if (status === "NEEDS-APPROVAL") {
        setLastRun(`"${score.name}" tripped the approval gate — the approval pop-up is showing. Nothing runs until you accept.`);
        onNotice("Score re-run needs approval — see the pop-up.");
      } else if (body.plan) {
        setLastRun(`"${score.name}" re-ran as ${body.plan.planId} — ${status || "done"}. Full results under Runs.`);
        onNotice(`Score "${score.name}" re-ran (${status || "done"}).`);
      } else {
        setLastRun(`"${score.name}": ${String(body.note || "submitted")}`);
      }
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "The re-run failed.");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="runs-workspace">
      <section className="runs-head">
        <p className="brain-kicker">SCORES</p>
        <h2>Saved plans, one-action re-runs.</h2>
        <p className="runs-sub">
          A Score is a job that worked, kept exactly as composed. Re-running fires the stored plan
          through the same runners — and the same approval gate — as the original.
        </p>
      </section>

      <LockedBanner license={license} />

      {!scores.length && (
        <div className="runs-empty">
          <b>No Scores yet</b>
          <small>Run a job, open it under Runs, and choose “Save as Score”. It will appear here, ready to fire again in one click.</small>
        </div>
      )}

      {!!scores.length && (
        <div className="scores-grid">
          {scores.map((score) => (
            <article key={score.slug} className="score-card">
              <b>{score.name}</b>
              <small>
                {score.route} · {score.items} item{score.items === 1 ? "" : "s"}
                {score.schedule ? ` · ${score.schedule}` : ""}
                {score.needsGate ? " · approval-gated" : ""}
                {score.savedAt ? ` · saved ${localTime(score.savedAt)}` : ""}
              </small>
              <button className="button" disabled={busy === score.slug || locked} onClick={() => void rerun(score)}>
                {busy === score.slug ? "Running…" : locked ? "Re-run (V2 locked)" : "Re-run"}
              </button>
            </article>
          ))}
        </div>
      )}
      {lastRun && <p className="scores-last">{lastRun}</p>}
    </div>
  );
}
