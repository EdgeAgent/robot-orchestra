import { useCallback, useEffect, useState } from "react";

type RunSummary = {
  planId: string;
  route: string;
  instruction: string;
  items: number;
  state: string;
  done: number;
  updatedAt: string;
};
type BoardItem = {
  index: number;
  brief: string;
  agentId: string;
  status: string;
  summary: string;
  error: { message?: string } | string | null;
  artifacts: string[];
};
type Board = {
  state: string;
  budgetUsed: number;
  budgetCap: number;
  items: BoardItem[];
};

type Props = { onNotice: (text: string) => void };

const localTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "Just now"
    : date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function RunsWorkspace({ onNotice }: Props) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [board, setBoard] = useState<Board | null>(null);
  const [copied, setCopied] = useState<string>("");
  const [scoreName, setScoreName] = useState<string>("");
  const [scoreSaving, setScoreSaving] = useState(false);
  const [packing, setPacking] = useState(false);

  const loadBoard = useCallback(async (planId: string) => {
    const response = await fetch(`/api/runs/board?planId=${encodeURIComponent(planId)}`, { cache: "no-store" });
    if (response.ok) setBoard(((await response.json()).board ?? null) as Board | null);
  }, []);

  const loadRuns = useCallback(async () => {
    const response = await fetch("/api/runs/list", { cache: "no-store" });
    if (!response.ok) return;
    const list = (((await response.json()).runs ?? []) as RunSummary[]);
    setRuns(list);
    if (list.length && !selected) {
      setSelected(list[0].planId);
      void loadBoard(list[0].planId);
    }
  }, [loadBoard, selected]);

  useEffect(() => { void loadRuns(); }, [loadRuns]);

  const pick = (planId: string) => {
    setSelected(planId);
    void loadBoard(planId);
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(key);
    onNotice("Copied to clipboard.");
    window.setTimeout(() => setCopied(""), 1600);
  };

  const reveal = async (item: BoardItem, artifact: string, mode: "open" | "reveal") => {
    const response = await fetch("/api/runs/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planId: selected, index: item.index, artifact, mode }),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok) onNotice(mode === "open" ? `Opening ${artifact}…` : `Revealed ${artifact} in its folder.`);
    else onNotice(String(body.error || "Could not open that artifact."));
  };

  // V2 (value layer): one-click Pack — the server builds pack.md +
  // results.csv + the run's artifacts into a pack/ folder inside the
  // run directory and reveals it; anything it could not include is
  // reported, never silently dropped.
  const makePack = async () => {
    if (!selected || packing) return;
    setPacking(true);
    try {
      const response = await fetch("/api/runs/pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: selected }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(body.error || "Could not build the pack."));
      const skipped = Array.isArray(body.notIncluded) && body.notIncluded.length
        ? ` ${body.notIncluded.length} claimed artifact(s) could not be included — pack.md says why.`
        : "";
      onNotice(`Pack built — pack.md + results.csv + artifacts, revealed in its folder.${skipped}`);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Could not build the pack.");
    } finally {
      setPacking(false);
    }
  };

  const errorText = (error: BoardItem["error"]) =>
    !error ? "" : typeof error === "string" ? error : String(error.message || "");

  // V2 (P6): save this run's stored plan as a named Score. The server
  // loads plan.json by planId, so the Score keeps the true source.
  const saveAsScore = async () => {
    const name = scoreName.trim();
    if (!name || !selected || scoreSaving) return;
    setScoreSaving(true);
    try {
      const response = await fetch("/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: selected, name }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(body.error || "Could not save the Score."));
      setScoreName("");
      onNotice(`Saved as Score "${name}" — re-run it any time from the Scores screen.`);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Could not save the Score.");
    } finally {
      setScoreSaving(false);
    }
  };

  return (
    <div className="runs-workspace">
      <section className="runs-head">
        <p className="brain-kicker">FAN-OUT RUNS</p>
        <h2>Runs &amp; results.</h2>
        <p className="runs-sub">Every composed run, its results, and its files — copy anything, open any artifact, export the whole run, or build a Pack to hand over.</p>
      </section>

      {!runs.length && (
        <div className="runs-empty">
          <b>No runs yet</b>
          <small>Submit a list job (“Summarize each:” followed by items) and the run will appear here with its results and artifacts.</small>
        </div>
      )}

      {!!runs.length && (
        <div className="runs-layout">
          <aside className="runs-list">
            {runs.map((run) => (
              <button key={run.planId} className={`runs-list-item${run.planId === selected ? " active" : ""}`} onClick={() => pick(run.planId)}>
                <b>{run.instruction || run.planId}</b>
                <small>{run.route} · {run.done}/{run.items} done · {run.state} · {localTime(run.updatedAt)}</small>
              </button>
            ))}
          </aside>

          <section className="runs-detail">
            {board && (
              <>
                <div className="runs-detail-head">
                  <div>
                    <b>{board.state}</b>
                    <small>Budget {board.budgetUsed}/{board.budgetCap} · {board.items.length} items</small>
                  </div>
                  <div className="runs-actions">
                    <span className="runs-save-score">
                      <input
                        value={scoreName}
                        onChange={(e) => setScoreName(e.target.value)}
                        placeholder="Name this job as a Score…"
                        aria-label="Score name"
                      />
                      <button className="button ghost" disabled={!scoreName.trim() || scoreSaving} onClick={() => void saveAsScore()}>
                        {scoreSaving ? "Saving…" : "Save as Score"}
                      </button>
                    </span>
                    <a className="button ghost" href={`/api/runs/export?planId=${encodeURIComponent(selected)}&format=json`} download>Export JSON</a>
                    <a className="button ghost" href={`/api/runs/export?planId=${encodeURIComponent(selected)}&format=csv`} download>Export CSV</a>
                    <button className="button ghost" disabled={packing} onClick={() => void makePack()}>
                      {packing ? "Building…" : "Make Pack"}
                    </button>
                  </div>
                </div>
                <div className="runs-rows">
                  {board.items.map((item) => (
                    <article key={item.index} className="runs-row">
                      <div className="runs-row-main">
                        <b>{item.brief}</b>
                        <small>{item.agentId} · <span className={`runs-status s-${item.status.toLowerCase()}`}>{item.status}</span></small>
                        {item.summary && <p>{item.summary}</p>}
                        {errorText(item.error) && <p className="runs-error">{errorText(item.error)}</p>}
                        {!!item.artifacts.length && (
                          <div className="runs-artifacts">
                            {item.artifacts.map((artifact) => (
                              <span key={artifact} className="runs-artifact">
                                {artifact}
                                <button onClick={() => void reveal(item, artifact, "open")}>Open</button>
                                <button onClick={() => void reveal(item, artifact, "reveal")}>Reveal</button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      {(item.summary || errorText(item.error)) && (
                        <button className="runs-copy" onClick={() => void copyText(`${item.index}`, item.summary || errorText(item.error))}>
                          {copied === `${item.index}` ? "Copied ✓" : "Copy"}
                        </button>
                      )}
                    </article>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
