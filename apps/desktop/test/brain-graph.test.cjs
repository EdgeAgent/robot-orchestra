"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildGraph } = require("../brain-graph.cjs");

const DOCS = [
  { id: "1", name: "Pricing Strategy", text: "Our pricing tiers and margins. See [[Market Research]] for demand. Pricing pricing pricing margins retainer retainer." },
  { id: "2", name: "Market Research", text: "Demand signals for retainer offers. Retainer retainer pricing demand demand market market." },
  { id: "3", name: "Cooking Notes", text: "Pasta water salt timing. Completely unrelated kitchen content here." },
];

test("graph: hub, agents, docs present with library + team edges", () => {
  const g = buildGraph({ documents: DOCS, goals: [] });
  const kinds = {};
  for (const n of g.nodes) kinds[n.kind] = (kinds[n.kind] || 0) + 1;
  assert.equal(kinds.hub, 1); assert.equal(kinds.agent, 4); assert.equal(kinds.doc, 3);
  assert.ok(g.edges.some((e) => e.kind === "team"));
  assert.ok(g.edges.some((e) => e.kind === "library"));
});

test("graph: [[wiki link]] becomes a link edge", () => {
  const g = buildGraph({ documents: DOCS });
  const link = g.edges.find((e) => e.kind === "link");
  assert.ok(link, "expected a link edge");
  assert.deepEqual([link.a, link.b].sort(), ["doc:1", "doc:2"]);
});

test("graph: shared topics connect related docs; unrelated doc gets no topic edge", () => {
  const g = buildGraph({ documents: DOCS });
  const topic = g.edges.filter((e) => e.kind === "topic");
  assert.ok(topic.some((e) => [e.a, e.b].sort().join() === "doc:1,doc:2"));
  assert.ok(!topic.some((e) => e.a === "doc:3" || e.b === "doc:3"), "cooking notes must not topic-link");
});

test("graph: goals connect to hub and to topic-matching docs", () => {
  const g = buildGraph({ documents: DOCS, goals: [{ id: "g1", title: "Grow the retainer pricing offer", body: "retainer pricing" }] });
  const goalEdges = g.edges.filter((e) => e.a.startsWith("goal:") || e.b.startsWith("goal:"));
  assert.ok(goalEdges.some((e) => e.kind === "goal" && (e.b === "brain" || e.a === "brain")));
  assert.ok(goalEdges.some((e) => e.b === "doc:1" || e.b === "doc:2" || e.a === "doc:1"));
});

test("graph: empty library still renders hub + agents, degrees computed", () => {
  const g = buildGraph({});
  assert.equal(g.counts.documents, 0);
  const hub = g.nodes.find((n) => n.kind === "hub");
  assert.equal(hub.degree, 4);
});
