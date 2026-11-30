"use strict";
// V2 (P7): Council Mode (light) — stance parsing, the 0.70 consensus
// bar applied both ways, the Finance Director's limits recorded but
// never approving, and freeze/score bookkeeping.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CONSENSUS_BAR, parseStance, consensusOf, deliberate, createCouncilStore } = require("../council.cjs");

test("parseStance reads the strict shape and falls back honestly", () => {
  assert.deepEqual(
    (({ stance, confidence }) => ({ stance, confidence }))(parseStance("STANCE: FOR\nCONFIDENCE: 80\nBecause reasons.")),
    { stance: "FOR", confidence: 80 },
  );
  assert.equal(parseStance("I oppose this plan entirely").stance, "AGAINST");
  assert.equal(parseStance("no clear view here").stance, "ABSTAIN");
  assert.equal(parseStance("").stance, "ABSTAIN");
});

test("consensusOf weights by confidence and ignores abstentions", () => {
  const t = consensusOf([
    { stance: "FOR", confidence: 90 },
    { stance: "FOR", confidence: 70 },
    { stance: "AGAINST", confidence: 40 },
    { stance: "ABSTAIN", confidence: 100 },
  ]);
  assert.equal(t.consensus, 0.8);
  assert.equal(t.sided, 3);
  assert.equal(consensusOf([{ stance: "ABSTAIN", confidence: 10 }]).consensus, 0);
});

function scriptedAsk(replies) {
  return async ({ seat }) => replies[seat] ?? replies.default ?? "";
}

test("a council that clears the 0.70 bar records PROCEED", async () => {
  const ask = scriptedAsk({
    evidence: "Known: demand exists. Unknown: churn.",
    scout: "STANCE: FOR\nCONFIDENCE: 90\nEvidence supports it.",
    builder: "STANCE: FOR\nCONFIDENCE: 85\nBuildable in a week.",
    reviewer: "STANCE: FOR\nCONFIDENCE: 75\nRisks are reversible.",
    finance: "STANCE: FOR\nCONFIDENCE: 80\nCosts $200, pays back in a month. Limit: spend no more than $250.",
  });
  const s = await deliberate({ question: "Launch the $8.99 V2 upgrade?", ask });
  assert.ok(s.consensus >= CONSENSUS_BAR, `consensus ${s.consensus}`);
  assert.equal(s.verdict, "PROCEED");
  assert.equal(s.seats.length, 4);
  assert.match(s.moneyLimits, /Limit: spend no more/);
  assert.equal(s.outcome, null);
});

test("a council under the bar records DOES-NOT-PROCEED and nothing executes", async () => {
  const ask = scriptedAsk({
    evidence: "Known: the records are the business's history.",
    scout: "STANCE: AGAINST\nCONFIDENCE: 90\nEvidence says keep them.",
    builder: "STANCE: FOR\nCONFIDENCE: 40\nIt is trivially doable.",
    reviewer: "STANCE: AGAINST\nCONFIDENCE: 95\nIrreversible harm.",
    finance: "STANCE: AGAINST\nCONFIDENCE: 85\nSaves pennies, risks the business. Limit: zero tolerance.",
  });
  const s = await deliberate({ question: "Delete all customer records to save disk space?", ask });
  assert.ok(s.consensus < CONSENSUS_BAR, `consensus ${s.consensus}`);
  assert.equal(s.verdict, "DOES-NOT-PROCEED");
});

test("a seat whose model call fails abstains — it never silently supports", async () => {
  const ask = async ({ seat }) => {
    if (seat === "builder") throw new Error("model down");
    return seat === "evidence" ? "facts" : "STANCE: FOR\nCONFIDENCE: 90\nYes.";
  };
  const s = await deliberate({ question: "Ship it?", ask });
  const builder = s.seats.find((x) => x.seat === "builder");
  assert.equal(builder.stance, "ABSTAIN");
  assert.match(builder.error, /model down/);
});

test("freeze writes the record once; scoring appends without touching the verdict", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-council-"));
  const store = createCouncilStore({ baseDir: dir });
  const session = {
    id: "council-test1",
    question: "Q?",
    verdict: "DOES-NOT-PROCEED",
    consensus: 0.4,
    createdAt: new Date().toISOString(),
    outcome: null,
  };
  store.freeze(session);
  assert.equal(store.list().length, 1);
  const scored = store.recordOutcome("council-test1", "We kept the records; nothing broke.");
  assert.equal(scored.verdict, "DOES-NOT-PROCEED");
  assert.match(scored.outcome.note, /kept the records/);
  assert.equal(store.recordOutcome("nope", "x"), null);
});
