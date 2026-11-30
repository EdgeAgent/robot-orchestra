"use strict";
// V2: spokenListToJob — the voice path's list repair. STT drops the
// colon and line breaks of a dictated list; this rebuilds the
// written FAN-OUT form only when the shape is unmistakable, and
// leaves everything else exactly as spoken.
const assert = require("node:assert/strict");
const test = require("node:test");
const { spokenListToJob } = require("../voice-control.cjs");
const { composePlan } = require("../composer.cjs");

test("the exact sandbox transcript rebuilds into a FAN-OUT plan", () => {
  const heard = "Robot, write a one-line tagline for each of these. Apple's bananas, cherries, dates, elderberries, figs.";
  const job = spokenListToJob(heard.replace(/^Robot,\s*/i, ""));
  assert.ok(job);
  const plan = composePlan(job);
  assert.equal(plan.route, "FAN-OUT");
  assert.equal(plan.items.length, 5);
});

test("a clean spoken list with 'and' before the last item works", () => {
  const job = spokenListToJob("write a summary for each of these: reports, invoices, receipts, contracts and letters");
  assert.ok(job);
  assert.equal(composePlan(job).items.length, 5);
});

test("no cue phrase, no repair", () => {
  assert.equal(spokenListToJob("apples, bananas, cherries, dates, elderberries, figs"), null);
  assert.equal(spokenListToJob("what's up?"), null);
});

test("too few items, no repair", () => {
  assert.equal(spokenListToJob("taglines for each of these: apples, bananas, cherries"), null);
});

test("items longer than eight words are not treated as a list", () => {
  const wordy = "summarize for each of these: the full quarterly report from the finance team in London, the signed contract with the supplier in Hamilton, the maintenance log for the second floor office, the onboarding notes for the new hire starting Monday, the travel itinerary for the conference in Vancouver next month";
  assert.equal(spokenListToJob(wordy), null);
});
