"use strict";

// Brain Graph (0.7.1, added at Kevin's request 2026-11-11) — the Obsidian-style
// node map of the local Brain: the documents in the knowledge library, the
// goals on the board, and the agent roster, connected the way Obsidian
// connects notes:
//   - explicit [[wiki links]] inside a document's text,
//   - shared significant topics between documents (and goals),
//   - library membership (everything in the Brain hangs off the hub).
// Pure data in, pure data out — the view renders it; nothing here executes.

const STOPWORDS = new Set(("the and for with that this from have has had will would can could should into your you are was were been being they them then than its it's our their there here what when where which while about above after again against all any because before below between both but did does doing down during each few more most other some such only own same too very just like over under out off once now how who whom why also one two get got make made using use used way ways new first well back much many").split(/\s+/));

function tokenize(value) {
  return String(value || "").toLowerCase().match(/[a-z0-9][a-z0-9-]{3,}/g) || [];
}

function termProfile(doc) {
  const profile = new Map();
  for (const t of tokenize(doc.name)) profile.set(t, (profile.get(t) || 0) + 3);
  for (const t of tokenize(doc.text)) {
    if (STOPWORDS.has(t)) continue;
    profile.set(t, (profile.get(t) || 0) + 1);
  }
  // Keep single mentions: a term named once here may be another document's
  // title term — that cross-reference is exactly what a graph should catch.
  // Noise is controlled by the shared-weight threshold and per-node cap in
  // buildGraph, not by dropping terms. Bound the profile to the top 80 terms.
  if (profile.size > 80) {
    const top = [...profile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80);
    return new Map(top);
  }
  return profile;
}

function sharedTerms(a, b, limit = 3) {
  const hits = [];
  for (const [t, ca] of a) if (b.has(t)) hits.push([t, Math.min(ca, b.get(t))]);
  hits.sort((x, y) => y[1] - x[1]);
  return hits.slice(0, limit);
}

function wikiLinks(doc) {
  const out = [];
  const re = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  let m;
  while ((m = re.exec(String(doc.text || "")))) out.push(m[1].trim().toLowerCase());
  return out;
}

const AGENTS = [
  { id: "agent:hermes", label: "Hermes", role: "Orchestrator" },
  { id: "agent:scout", label: "Scout", role: "Research agent" },
  { id: "agent:builder", label: "Builder", role: "Code agent" },
  { id: "agent:reviewer", label: "Reviewer", role: "Quality agent" },
];

function buildGraph({ documents = [], goals = [] } = {}) {
  const nodes = new Map();
  const edges = [];
  const addNode = (n) => { if (!nodes.has(n.id)) nodes.set(n.id, { ...n, degree: 0 }); };
  const addEdge = (a, b, kind, label) => { if (a !== b) edges.push({ a, b, kind, ...(label ? { label } : {}) }); };

  addNode({ id: "brain", label: "Brain", kind: "hub" });
  for (const a of AGENTS) { addNode({ id: a.id, label: a.label, kind: "agent", role: a.role }); addEdge(a.id, "brain", "team"); }

  const docs = documents.map((d) => ({ id: `doc:${d.id}`, label: String(d.name || "Untitled"), kind: "doc", profile: termProfile(d), raw: d }));
  for (const d of docs) { addNode({ id: d.id, label: d.label, kind: "doc", fileKind: String(d.raw.kind || "text"), characters: Number(d.raw.characters || String(d.raw.text || "").length), importedAt: String(d.raw.importedAt || ""), excerpt: String(d.raw.text || "").slice(0, 900) }); addEdge(d.id, "brain", "library"); }

  // Explicit [[wiki links]] — the Obsidian backbone.
  const byName = new Map(docs.map((d) => [d.label.toLowerCase().replace(/\.[a-z0-9]+$/i, ""), d.id]));
  for (const d of docs) {
    for (const link of wikiLinks(d.raw)) {
      const target = byName.get(link.replace(/\.[a-z0-9]+$/i, ""));
      if (target && target !== d.id) addEdge(d.id, target, "link", `[[${link}]]`);
    }
  }

  // Shared-topic edges between documents (top links per node, no hairball).
  const candidates = [];
  for (let i = 0; i < docs.length; i++) for (let j = i + 1; j < docs.length; j++) {
    const shared = sharedTerms(docs[i].profile, docs[j].profile);
    const weight = shared.reduce((s, [, c]) => s + c, 0);
    if (weight >= 3) candidates.push({ a: docs[i].id, b: docs[j].id, weight, terms: shared.map(([t]) => t) });
  }
  candidates.sort((x, y) => y.weight - x.weight);
  const perNode = new Map();
  for (const c of candidates) {
    const na = perNode.get(c.a) || 0, nb = perNode.get(c.b) || 0;
    if (na >= 4 || nb >= 4) continue;
    perNode.set(c.a, na + 1); perNode.set(c.b, nb + 1);
    addEdge(c.a, c.b, "topic", c.terms.join(" · "));
  }

  // Goals hang off the hub and connect to documents they share topics with.
  for (const g of goals) {
    const gid = `goal:${g.id || g.title}`;
    addNode({ id: gid, label: String(g.title || "Goal"), kind: "goal", body: String(g.body || g.notes || "").slice(0, 900), status: String(g.status || "active"), progress: Number(g.progress || 0) });
    addEdge(gid, "brain", "goal");
    const gp = termProfile({ name: g.title || "", text: g.body || g.notes || "" });
    for (const d of docs) {
      const shared = sharedTerms(gp, d.profile, 2);
      if (shared.length) addEdge(gid, d.id, "goal", shared.map(([t]) => t).join(" · "));
    }
  }

  for (const e of edges) { nodes.get(e.a).degree++; nodes.get(e.b).degree++; }
  return { nodes: [...nodes.values()], edges, counts: { documents: docs.length, goals: goals.length, agents: AGENTS.length, edges: edges.length } };
}

module.exports = { buildGraph, tokenize, wikiLinks };
