"use strict";
/**
 * Robot Orchestra — Council Mode, light (V2, P7).
 *
 * The Desk Framework deliberation as a general decision mode (seed:
 * the-desk-framework-2026-11-10.md). It is NOT a trading feature:
 * the user poses any decision; the seats argue it; the consensus bar
 * decides whether the council endorses proceeding.
 *
 * Stages (of the framework's seven, the light build runs):
 *   Scout   — one evidence pass: considerations and unknowns.
 *   Council — four seats argue: Scout (evidence), Builder
 *             (feasibility), Reviewer (risk), and the Finance
 *             Director (money — a permanent seat who authors the
 *             money limits in the record and NEVER approves: the
 *             Gate is the bar plus Kevin, not any seat).
 *   Select  — confidence-weighted consensus across seats that took
 *             a side. The bar is 0.70.
 *   Gate    — consensus >= 0.70 → verdict PROCEED (endorsed);
 *             below → DOES-NOT-PROCEED. Nothing executes either way
 *             in Council Mode: proceeding means the decision is
 *             endorsed and frozen; acting on it stays with Kevin
 *             and the normal task paths.
 *   Freeze  — the session record is written once, verbatim, before
 *             any outcome is known.
 *   Score   — outcomes are appended later (a simple log entry via
 *             recordOutcome); a frozen verdict is never edited.
 *
 * The model is injected (`ask`), so the deliberation is testable
 * without a live model and main.cjs supplies the real one.
 */
const fs = require("node:fs");
const path = require("node:path");

const CONSENSUS_BAR = 0.7;

const SEATS = [
  {
    id: "scout",
    name: "Scout",
    lens: "evidence — what is actually known, what is assumed, what is missing",
  },
  {
    id: "builder",
    name: "Builder",
    lens: "feasibility — can this be built/done with the time, tools, and skill at hand",
  },
  {
    id: "reviewer",
    name: "Reviewer",
    lens: "risk — what breaks, what it costs to be wrong, what is irreversible",
  },
  {
    id: "finance",
    name: "Finance Director",
    lens: "money — cash impact, margin, payback, and the cost of being wrong. State the money limit this decision must respect. You author limits; you never approve — the Gate decides",
  },
];

/**
 * Parse a seat's reply. The prompt demands a strict first line, but a
 * small local model may wander: fall back to keyword evidence, and
 * treat an unreadable answer as an abstention — never as support.
 */
function parseStance(text) {
  const raw = String(text || "");
  const head = raw.slice(0, 400);
  let stance = null;
  const m = head.match(/stance\s*[:\-]?\s*(for|against|abstain)/i);
  if (m) stance = m[1].toUpperCase();
  if (!stance) {
    if (/\b(against|oppose|do not proceed|don't proceed|reject)\b/i.test(head)) stance = "AGAINST";
    else if (/\b(for|support|proceed|endorse|in favour|in favor)\b/i.test(head)) stance = "FOR";
    else stance = "ABSTAIN";
  }
  let confidence = 50;
  const c = head.match(/confidence\s*[:\-]?\s*(\d{1,3})/i);
  if (c) confidence = Math.max(0, Math.min(100, Number(c[1])));
  const reasoning = raw.replace(/^.*$/m, "").trim() || raw.trim();
  return { stance, confidence, reasoning: reasoning.slice(0, 1200) };
}

/** Confidence-weighted consensus: FOR weight / all sided weight. */
function consensusOf(seats) {
  let forW = 0;
  let againstW = 0;
  for (const s of seats) {
    if (s.stance === "FOR") forW += s.confidence;
    else if (s.stance === "AGAINST") againstW += s.confidence;
  }
  const total = forW + againstW;
  if (!total) return { consensus: 0, forWeight: 0, againstWeight: 0, sided: 0 };
  return {
    consensus: Math.round((forW / total) * 1000) / 1000,
    forWeight: forW,
    againstWeight: againstW,
    sided: seats.filter((s) => s.stance !== "ABSTAIN").length,
  };
}

function seatPrompt(seat, question, scoutBrief) {
  return [
    `You are the ${seat.name} seat on a decision council. Your lens: ${seat.lens}.`,
    `Decision before the council: ${question}`,
    scoutBrief ? `Scout's evidence pass:\n${scoutBrief}` : "",
    `Answer in EXACTLY this shape:`,
    `STANCE: FOR, AGAINST, or ABSTAIN`,
    `CONFIDENCE: a number 0-100`,
    `Then 2-4 sentences of reasoning from your lens only.`,
  ].filter(Boolean).join("\n");
}

/**
 * Run one deliberation. `ask({seat, prompt})` returns the seat's
 * reply text (or the scout brief for seat "evidence").
 * Returns the frozen session record.
 */
async function deliberate({ question, ask, now } = {}) {
  if (!question || !String(question).trim()) throw new Error("Council needs a decision to deliberate.");
  if (typeof ask !== "function") throw new Error("Council needs an ask() model function.");
  const stamp = (now || new Date()).toISOString();
  const id = `council-${(now || new Date()).getTime().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

  const scoutBrief = String(
    await ask({
      seat: "evidence",
      prompt: [
        `You are Scout, gathering evidence for a decision council.`,
        `Decision: ${question}`,
        `List briefly: what is known, what is assumed, what is unknown, and the money facts a Finance Director would need. No recommendation — evidence only.`,
      ].join("\n"),
    }) || "",
  ).slice(0, 2000);

  const seats = [];
  for (const seat of SEATS) {
    let reply = "";
    let error = null;
    try {
      reply = String(await ask({ seat: seat.id, prompt: seatPrompt(seat, question, scoutBrief) }) || "");
    } catch (err) {
      error = String(err.message || err);
    }
    const parsed = error ? { stance: "ABSTAIN", confidence: 0, reasoning: "" } : parseStance(reply);
    seats.push({ seat: seat.id, name: seat.name, ...parsed, reply: reply.slice(0, 2000), error });
  }

  const tally = consensusOf(seats);
  const finance = seats.find((s) => s.seat === "finance");
  const verdict = tally.consensus >= CONSENSUS_BAR ? "PROCEED" : "DOES-NOT-PROCEED";
  return {
    kind: "robot-orchestra-council-session",
    version: 1,
    id,
    question: String(question).slice(0, 1000),
    createdAt: stamp,
    stages: ["scout", "council", "select", "gate", "freeze"],
    scoutBrief,
    seats,
    consensus: tally.consensus,
    consensusBar: CONSENSUS_BAR,
    forWeight: tally.forWeight,
    againstWeight: tally.againstWeight,
    sidedSeats: tally.sided,
    moneyLimits: finance && finance.stance !== "ABSTAIN"
      ? (/\$|cost|limit|budget|payback|margin|price/i.test(finance.reasoning)
        ? finance.reasoning
        : `${finance.reasoning} [No explicit money limit stated — treated as UNKNOWN at the Gate.]`)
      : "UNKNOWN — the Finance Director did not state a limit; the Gate treats an unanswered money question as a reason for caution.",
    verdict,
    frozenAt: stamp,
    outcome: null,
  };
}

/** File-backed session store: freeze on write, append-only outcomes. */
function createCouncilStore(options) {
  const opts = options || {};
  if (!opts.baseDir) throw new Error("council store needs a baseDir");
  const dir = path.join(path.resolve(opts.baseDir), "council");
  fs.mkdirSync(dir, { recursive: true });

  function fileFor(id) {
    const safe = String(id).replace(/[^a-z0-9\-]/gi, "");
    return path.join(dir, `${safe}.json`);
  }

  function freeze(session) {
    fs.writeFileSync(fileFor(session.id), JSON.stringify(session, null, 2));
    return session;
  }

  function load(id) {
    try { return JSON.parse(fs.readFileSync(fileFor(id), "utf8")); } catch { return null; }
  }

  function list() {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        return { id: s.id, question: s.question, verdict: s.verdict, consensus: s.consensus, createdAt: s.createdAt, outcome: s.outcome };
      } catch { return null; }
    }).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  /** Score stage: append the outcome; the frozen verdict never changes. */
  function recordOutcome(id, outcome) {
    const session = load(id);
    if (!session) return null;
    session.outcome = { note: String(outcome || "").slice(0, 1000), at: new Date().toISOString() };
    fs.writeFileSync(fileFor(id), JSON.stringify(session, null, 2));
    return session;
  }

  return { freeze, load, list, recordOutcome, dir };
}

module.exports = { CONSENSUS_BAR, SEATS, parseStance, consensusOf, deliberate, createCouncilStore };
