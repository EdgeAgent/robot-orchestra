import { useEffect, useRef, useState } from "react";

// Brain Graph — the Obsidian-style node map of the local Brain (0.7.1).
// Data comes from GET /api/brain/graph (hub + agents + documents + goals;
// edges from library membership, [[wiki links]] and shared topics).
// Rendered on canvas with a small force layout — no external libraries.

type GraphNode = { id: string; label: string; kind: string; role?: string; degree: number; fileKind?: string; characters?: number; importedAt?: string; excerpt?: string; body?: string; status?: string; progress?: number };
type GraphEdge = { a: string; b: string; kind: string; label?: string };
type GraphData = { nodes: GraphNode[]; edges: GraphEdge[]; counts: { documents: number; goals: number; agents: number; edges: number } };

const COLORS: Record<string, string> = {
  hub: "#a78bfa",
  agent: "#2dd4bf",
  doc: "#94a3b8",
  goal: "#fbbf24",
};

type Sim = { node: GraphNode; x: number; y: number; vx: number; vy: number };

export function BrainGraph({ stamp }: { stamp: number }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [hover, setHover] = useState<string>("");
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const simRef = useRef<Sim[]>([]);
  const dragRef = useRef<string>("");

  useEffect(() => {
    let live = true;
    fetch("/api/brain/graph", { cache: "no-store" })
      .then((r) => r.json())
      .then((data: GraphData) => { if (live) setGraph(data); })
      .catch(() => { if (live) setGraph(null); });
    return () => { live = false; };
  }, [stamp]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !graph) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.scale(dpr, dpr);

    const sims: Sim[] = graph.nodes.map((node, i) => {
      const angle = (i / Math.max(1, graph.nodes.length)) * Math.PI * 2;
      const radius = node.kind === "hub" ? 0 : 90 + (i % 5) * 26;
      return { node, x: W / 2 + Math.cos(angle) * radius, y: H / 2 + Math.sin(angle) * radius, vx: 0, vy: 0 };
    });
    simRef.current = sims;
    (window as unknown as { __roGraphSims?: Sim[] }).__roGraphSims = sims;
    const byId = new Map(sims.map((s) => [s.node.id, s]));
    let frame = 0;
    let raf = 0;

    const tick = () => {
      frame += 1;
      // Physics: pairwise repulsion + edge springs + gentle centering.
      for (const s of sims) {
        for (const o of sims) {
          if (s === o) continue;
          const dx = s.x - o.x, dy = s.y - o.y;
          const d2 = Math.max(64, dx * dx + dy * dy);
          const f = 900 / d2;
          s.vx += (dx / Math.sqrt(d2)) * f; s.vy += (dy / Math.sqrt(d2)) * f;
        }
      }
      for (const e of graph.edges) {
        const A = byId.get(e.a), B = byId.get(e.b);
        if (!A || !B) continue;
        const dx = B.x - A.x, dy = B.y - A.y;
        const d = Math.max(1, Math.hypot(dx, dy));
        const target = e.kind === "topic" ? 150 : 105;
        const f = (d - target) * 0.012;
        A.vx += (dx / d) * f * d * 0.06; A.vy += (dy / d) * f * d * 0.06;
        B.vx -= (dx / d) * f * d * 0.06; B.vy -= (dy / d) * f * d * 0.06;
      }
      for (const s of sims) {
        if (dragRef.current === s.node.id) continue;
        s.vx += (W / 2 - s.x) * 0.0016; s.vy += (H / 2 - s.y) * 0.0016;
        s.vx *= 0.86; s.vy *= 0.86;
        s.x += s.vx; s.y += s.vy;
      }
      // Draw.
      ctx.clearRect(0, 0, W, H);
      for (const e of graph.edges) {
        const A = byId.get(e.a), B = byId.get(e.b);
        if (!A || !B) continue;
        ctx.beginPath();
        ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y);
        ctx.strokeStyle = e.kind === "topic" ? "rgba(148,163,184,.28)" : e.kind === "link" ? "rgba(167,139,250,.55)" : "rgba(255,255,255,.14)";
        ctx.lineWidth = e.kind === "link" ? 1.4 : 1;
        ctx.stroke();
      }
      for (const s of sims) {
        const r = s.node.kind === "hub" ? 13 : 5 + Math.min(8, s.node.degree * 1.1);
        ctx.beginPath();
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fillStyle = COLORS[s.node.kind] || "#e2e8f0";
        ctx.fill();
        if (hover === s.node.id) { ctx.beginPath(); ctx.arc(s.x, s.y, r + 5, 0, Math.PI * 2); ctx.strokeStyle = "rgba(255,255,255,.6)"; ctx.stroke(); }
        const showLabel = s.node.kind !== "doc" || s.node.degree >= 3 || hover === s.node.id;
        if (showLabel) {
          ctx.fillStyle = "rgba(226,232,240,.92)";
          ctx.font = "11px Inter, sans-serif";
          ctx.textAlign = "center";
          const label = s.node.label.length > 26 ? s.node.label.slice(0, 25) + "…" : s.node.label;
          ctx.fillText(label, s.x, s.y + r + 14);
        }
      }
      if (frame < 420) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [graph, hover]);

  useEffect(() => {
    if (!selected) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") setSelected(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [selected]);

  const connections: { node: GraphNode; kind: string; label?: string }[] = [];
  if (selected && graph) {
    for (const e of graph.edges) {
      if (e.a !== selected.id && e.b !== selected.id) continue;
      const other = graph.nodes.find((n) => n.id === (e.a === selected.id ? e.b : e.a));
      if (other) connections.push({ node: other, kind: e.kind, label: e.label });
    }
  }

  const pick = (event: React.MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    let best: Sim | null = null; let bestD = 18;
    for (const s of simRef.current) {
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < bestD) { bestD = d; best = s; }
    }
    return best;
  };

  return (
    <section className="brain-panel brain-graph-panel">
      <div className="brain-panel-head">
        <div>
          <div className="panel-kicker">BRAIN GRAPH</div>
          <h3>How the Brain connects <span className="brain-count">{graph ? graph.counts.edges : 0}</span></h3>
        </div>
        <div className="brain-graph-legend">
          <span><i style={{ background: COLORS.hub }} />Brain</span>
          <span><i style={{ background: COLORS.agent }} />Agents</span>
          <span><i style={{ background: COLORS.doc }} />Documents</span>
          <span><i style={{ background: COLORS.goal }} />Goals</span>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        className="brain-graph-canvas"
        onMouseMove={(e) => { const hit = pick(e); setHover(hit ? hit.node.id : ""); if (dragRef.current) { const rect = canvasRef.current!.getBoundingClientRect(); const s = simRef.current.find((n) => n.node.id === dragRef.current); if (s) { s.x = e.clientX - rect.left; s.y = e.clientY - rect.top; } } }}
        onMouseDown={(e) => { const hit = pick(e); if (hit) dragRef.current = hit.node.id; }}
        onMouseUp={() => { dragRef.current = ""; }}
        onMouseLeave={() => { dragRef.current = ""; setHover(""); }}
        onClick={(e) => {
          const hit = pick(e);
          if (hit) setSelected(hit.node);
        }}
      />
      {!graph?.counts.documents && (
        <p className="brain-graph-hint">Add documents to the library and the graph grows — documents connect through shared topics and [[wiki links]] in their text.</p>
      )}
      {selected && (
        <div className="brain-graph-modal-backdrop" onClick={() => setSelected(null)}>
          <div className="brain-graph-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Details for ${selected.label}`}>
            <button className="brain-graph-modal-x" onClick={() => setSelected(null)} aria-label="Close">✕</button>
            <div className="panel-kicker" style={{ color: COLORS[selected.kind] || "#e2e8f0" }}>
              {selected.kind === "hub" ? "THE BRAIN" : selected.kind.toUpperCase()}
            </div>
            <h4>{selected.label}</h4>
            {selected.kind === "agent" && <p className="bgm-line">{selected.role} on the Orchestra roster — connected through the Brain hub.</p>}
            {selected.kind === "hub" && graph && <p className="bgm-line">The local Brain hub. {graph.counts.documents} documents, {graph.counts.goals} goals, {graph.counts.agents} agents, {graph.counts.edges} connections — all on this machine.</p>}
            {selected.kind === "doc" && (
              <>
                <p className="bgm-meta">{(selected.fileKind || "text").toUpperCase()} · {(selected.characters || 0).toLocaleString()} characters{selected.importedAt ? ` · added ${new Date(selected.importedAt).toLocaleDateString()}` : ""}</p>
                {selected.excerpt && <p className="bgm-excerpt">{selected.excerpt}</p>}
              </>
            )}
            {selected.kind === "goal" && (
              <>
                <p className="bgm-meta">Status: {selected.status} · Progress: {selected.progress}%</p>
                {selected.body && <p className="bgm-excerpt">{selected.body}</p>}
              </>
            )}
            <div className="bgm-connections">
              <b>Connections ({connections.length})</b>
              <div className="bgm-chips">
                {connections.map((c, i) => (
                  <button key={i} className="bgm-chip" onClick={() => setSelected(c.node)} title={c.label || c.kind}>
                    <i style={{ background: COLORS[c.node.kind] || "#e2e8f0" }} />
                    {c.node.label}
                    <small>{c.kind === "link" ? "wiki link" : c.kind === "topic" ? `shared topics${c.label ? ": " + c.label : ""}` : c.kind}</small>
                  </button>
                ))}
                {!connections.length && <small className="bgm-none">No connections yet.</small>}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
