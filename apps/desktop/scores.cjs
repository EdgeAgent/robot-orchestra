"use strict";
/**
 * Robot Orchestra 0.7.1 — Reusable Scores.
 *
 * When a run finishes and the user approves the result, the job can be
 * saved as a named Score: the same plan, parameterised, re-runnable in
 * one action or on a schedule. A Score is a plan snapshot — instruction,
 * items, route, budget — plus a name and an optional schedule string.
 *
 * A schedule is NOT a blank cheque: when a Score fires, it goes through
 * the same Composer and the same gates as a fresh run. If its effective
 * budget is over the gate threshold, it stops for approval exactly
 * like any other plan.
 */
const fs = require("fs");
const path = require("path");
const { assertInside } = require("./fanout-runner.cjs");

function slugFor(name) {
  const s = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!s) throw new Error("Score name must contain letters or numbers");
  return s;
}

function createScoreStore(options) {
  const opts = options || {};
  if (!opts.baseDir) throw new Error("scores store needs a baseDir");
  const dir = path.join(path.resolve(opts.baseDir), "scores");
  fs.mkdirSync(dir, { recursive: true });

  function fileFor(name) {
    return assertInside(dir, path.join(dir, slugFor(name) + ".json"));
  }

  function save(plan, saveOpts) {
    const o = saveOpts || {};
    if (!o.name) throw new Error("A Score needs a name");
    const score = {
      kind: "robot-orchestra-score",
      version: 1,
      name: String(o.name),
      slug: slugFor(o.name),
      schedule: o.schedule ? String(o.schedule) : null,
      savedAt: new Date().toISOString(),
      sourcePlanId: plan.planId,
      route: plan.route,
      instruction: plan.instruction,
      items: plan.items.map((i) => i.item),
      effectiveBudget: plan.effectiveBudget,
      needsGate: plan.needsGate,
    };
    fs.writeFileSync(fileFor(o.name), JSON.stringify(score, null, 2));
    return score;
  }

  function load(name) {
    try { return JSON.parse(fs.readFileSync(fileFor(name), "utf8")); }
    catch { return null; }
  }

  function list() {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        return { name: s.name, slug: s.slug, schedule: s.schedule, route: s.route, items: s.items.length, savedAt: s.savedAt, needsGate: s.needsGate };
      } catch { return null; }
    }).filter(Boolean);
  }

  function remove(name) {
    try { fs.unlinkSync(fileFor(name)); return true; } catch { return false; }
  }

  /**
   * Which Scores are due at a given moment. Schedules are plain
   * strings a human would write — "Mondays 08:00", "daily 08:00",
   * "weekdays 09:30". Unparseable schedules never fire (they parse
   * to null and are skipped, loudly available via parseSchedule for
   * the UI to flag). The caller still runs any due Score through
   * the Composer and the gates — due is not approved.
   */
  function dueScores(at) {
    const when = at || new Date();
    return list()
      .map((entry) => ({ entry, parsed: parseSchedule(entry.schedule), score: load(entry.name) }))
      .filter(({ parsed }) => parsed && scheduleMatches(parsed, when))
      .map(({ score }) => score);
  }

  return { save, load, list, remove, slugFor, dir, dueScores, parseSchedule };
}

const WEEKDAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

/**
 * Rebuild a runnable job text from a stored Score (V2, P6): the
 * one-action re-run submits this through the Composer, which derives
 * the plan anew — the run is parented to score.sourcePlanId by the
 * caller. Returns null for a malformed score.
 */
function jobTextForScore(score) {
  if (!score || !score.instruction || !Array.isArray(score.items) || !score.items.length) return null;
  return `${score.instruction}:\n${score.items.map((i) => `- ${i}`).join("\n")}`;
}

function parseSchedule(schedule) {
  if (!schedule) return null;
  const text = String(schedule).toLowerCase();
  const time = text.match(/(\b\d{1,2}):(\d{2})\b/);
  if (!time) return null;
  const hour = Number(time[1]), minute = Number(time[2]);
  if (hour > 23 || minute > 59) return null;
  if (/\bdaily\b|\bevery day\b/.test(text)) return { kind: "daily", hour, minute };
  if (/\bweekdays?\b/.test(text)) return { kind: "weekdays", hour, minute };
  for (const [name, day] of Object.entries(WEEKDAYS)) {
    if (new RegExp(`\\b${name}s?\\b`).test(text)) return { kind: "weekly", weekday: day, hour, minute };
  }
  return null;
}

function scheduleMatches(parsed, when) {
  if (when.getHours() !== parsed.hour || when.getMinutes() !== parsed.minute) return false;
  if (parsed.kind === "daily") return true;
  if (parsed.kind === "weekdays") return when.getDay() >= 1 && when.getDay() <= 5;
  if (parsed.kind === "weekly") return when.getDay() === parsed.weekday;
  return false;
}

module.exports = { createScoreStore, slugFor, parseSchedule, scheduleMatches, jobTextForScore };
