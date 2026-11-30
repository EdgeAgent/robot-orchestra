"use strict";
/**
 * Robot Orchestra V2 — license key generator (Kevin's tool).
 *
 * After a buyer pays, Kevin runs:
 *
 *   node tools/keygen.cjs --email buyer@example.com --key-file <private-key-file>
 *
 * and emails the printed key to the buyer. The buyer pastes it into
 * the app (Connections → License) and V2 unlocks locally.
 *
 * PRICING MODEL (Kevin, 2026-11-15): the V2 launch is a founding
 * cohort — the first 100 buyers pay $8.99 one time and get all
 * updates for a year. After the cohort, new buyers move to a monthly
 * price (amount not yet set). The key carries the cohort and the
 * updates-until date so the app can honor the model offline.
 * Founding keys NEVER hard-expire the unlock itself: the year covers
 * updates eligibility only; the unlock is permanent.
 *
 * The private key file is the one Kevin keeps offline (see
 * V2-GAPFILL-REPORT.md, "License key format"). It is NEVER part of
 * this repo and must never be committed, shipped, or emailed. The
 * path can also come from the RO_LICENSE_PRIVATE_KEY_FILE env var.
 *
 * Key format ("ed25519-1"):
 *   RO2.<base64url(payloadJson)>.<base64url(ed25519 signature)>
 *   payloadJson keys, in order: v, product, edition, cohort, email,
 *   issued, updatesUntil.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");

function extractPem(text) {
  const match = String(text).match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/);
  if (!match) throw new Error("No PEM private key block found in the key file.");
  return match[0];
}

/** Add whole years/months to a YYYY-MM-DD date, in UTC. */
function addTerm(isoDate, { years = 0, months = 0 } = {}) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

function mintKey({ email, privateKeyPem, edition = "v2", cohort = "founding", issued, updatesUntil }) {
  const cleanEmail = String(email || "").trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
    throw new Error(`"${cleanEmail}" does not look like an email address.`);
  }
  const issuedDate = issued || new Date().toISOString().slice(0, 10);
  // Founding keys carry a year of updates; later (monthly) cohorts
  // carry a month. An explicit updatesUntil always wins. The date
  // bounds UPDATES eligibility only — never the unlock itself.
  const until =
    updatesUntil ||
    (cohort === "founding" ? addTerm(issuedDate, { years: 1 }) : addTerm(issuedDate, { months: 1 }));
  // Key order in this object IS the format — do not reorder.
  const payload = { v: 1, product: "robot-orchestra", edition, cohort, email: cleanEmail, issued: issuedDate, updatesUntil: until };
  const payloadBytes = Buffer.from(JSON.stringify(payload), "utf8");
  const signature = crypto.sign(null, payloadBytes, privateKeyPem);
  return `RO2.${payloadBytes.toString("base64url")}.${signature.toString("base64url")}`;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) {
      args[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const keyFile = args["key-file"] || process.env.RO_LICENSE_PRIVATE_KEY_FILE;
  if (!args.email) {
    console.error("Usage: node tools/keygen.cjs --email buyer@example.com --key-file <private-key-file>");
    process.exit(2);
  }
  if (!keyFile) {
    console.error("No private key file given. Pass --key-file <path> or set RO_LICENSE_PRIVATE_KEY_FILE.");
    process.exit(2);
  }
  const privateKeyPem = extractPem(fs.readFileSync(keyFile, "utf8"));
  const key = mintKey({
    email: args.email,
    privateKeyPem,
    edition: args.edition || "v2",
    cohort: args.cohort || "founding",
    updatesUntil: args["updates-until"] || undefined,
  });
  console.log(key);
}

module.exports = { mintKey, extractPem, addTerm };
