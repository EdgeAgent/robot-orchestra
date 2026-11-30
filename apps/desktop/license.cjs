"use strict";
/**
 * Robot Orchestra — V2 license (the $8.99 unlock).
 *
 * Kevin's mechanic (decided 2026-11-15): the buyer pays the PayPal
 * link, Kevin emails them a license key, they paste it into the app,
 * and V2 unlocks locally on their machine. No account, no server
 * check — local-first like everything else in this app.
 *
 * =====================================================================
 * KEY FORMAT — "ed25519-1" (finalized 2026-11-15, see
 * ~/workspace/robot-orchestra-eval/V2-GAPFILL-REPORT.md for the full
 * spec):
 *
 *   key = "RO2." + base64url(payloadJson) + "." + base64url(signature)
 *
 *   payloadJson is a UTF-8 JSON object with keys in this exact order:
 *     {"v":1,"product":"robot-orchestra","edition":"v2",
 *      "cohort":"founding","email":"buyer@example.com",
 *      "issued":"YYYY-MM-DD","updatesUntil":"YYYY-MM-DD"}
 *
 *   signature is Ed25519 over the exact payload bytes, made with the
 *   private key Kevin keeps offline. This file embeds only the
 *   PUBLIC key; verification is crypto.verify against it. Keys are
 *   minted with tools/keygen.cjs (repo root of the desktop tree).
 *
 * PRICING MODEL (Kevin, 2026-11-15): V2 launches as a founding
 * cohort — the first 100 buyers pay $8.99 one time, all updates
 * included for a year (updatesUntil = issued + 1 year). After the
 * cohort, new buyers move to a monthly price (amount not yet set).
 * The unlock itself NEVER expires: updatesUntil bounds update
 * eligibility only, and `status().updatesEligible` reports it. A
 * founding key past its updates year still unlocks, forever.
 *
 * The old placeholder verifier (reject-everything + an
 * RO_LICENSE_DEV_KEY env bypass) was REPLACED by this real verifier
 * on 2026-11-15. There is no bypass: a key verifies, or it does not.
 * =====================================================================
 *
 * Rules that are final:
 *  - The free 0.7.x feature set is never key-gated. Only V2 additions
 *    (voice conversation endpoint, Scout research, Council sessions)
 *    check the license, server-side, plus their UI surfaces.
 *  - The approval gate (P1.6) is a safety surface: never gated.
 *  - Unlocked state persists across restarts (a JSON file in the
 *    app's userData). Only a hint of the key (last 4 chars) is kept,
 *    plus the cohort, buyer email, and updates-until date from the
 *    signed payload.
 *  - Locked V2 features stay VISIBLE, with the price and pay link —
 *    never hidden.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PRICE_USD = "8.99";
const PAY_LINK = "https://paypal.me/edgeagent/8.99";
const VERIFIER_VERSION = "ed25519-1";
const KEY_PREFIX = "RO2";
const PRODUCT = "robot-orchestra";

// Ed25519 public key for V2 license verification. The matching private
// key lives ONLY in Kevin's offline key file — never in this repo.
const PUBLIC_KEY_PEM = [
  "-----BEGIN PUBLIC KEY-----",
  "MCowBQYDK2VwAyEAjBtp49j6txmKTzdIDH88pD2PDD9g0vS5OuEp5lqbczw=",
  "-----END PUBLIC KEY-----",
  "",
].join("\n");

function b64urlDecode(text) {
  return Buffer.from(String(text), "base64url");
}

/**
 * Verify a license key against an Ed25519 public key (PEM).
 * verifyToken(key, publicKeyPem) -> { ok, reason?, edition?, email?, keyHint? }
 * Exported separately so tests can verify tokens against a throwaway
 * keypair without touching the embedded production key.
 */
function verifyToken(key, publicKeyPem) {
  const candidate = String(key || "").trim();
  if (!candidate) return { ok: false, reason: "Paste your license key first." };
  const parts = candidate.split(".");
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX) {
    return {
      ok: false,
      reason: "That key was not recognized. Check it for typos — keys arrive by email after payment.",
    };
  }
  let payloadBytes;
  let payload;
  let signature;
  try {
    payloadBytes = b64urlDecode(parts[1]);
    payload = JSON.parse(payloadBytes.toString("utf8"));
    signature = b64urlDecode(parts[2]);
  } catch {
    return { ok: false, reason: "That key looks damaged. Paste the whole key exactly as it arrived." };
  }
  if (!payload || payload.v !== 1 || payload.product !== PRODUCT || !payload.edition) {
    return { ok: false, reason: "That key is not a Robot Orchestra V2 key." };
  }
  let valid = false;
  try {
    valid = crypto.verify(null, payloadBytes, publicKeyPem, signature);
  } catch {
    valid = false;
  }
  if (!valid) {
    return {
      ok: false,
      reason: "That key was not recognized. Check it for typos — keys arrive by email after payment.",
    };
  }
  return {
    ok: true,
    edition: String(payload.edition),
    cohort: payload.cohort ? String(payload.cohort) : null,
    email: payload.email ? String(payload.email) : null,
    issued: payload.issued ? String(payload.issued) : null,
    updatesUntil: payload.updatesUntil ? String(payload.updatesUntil) : null,
    keyHint: candidate.slice(-4),
  };
}

/** Verify a license key against the embedded production public key. */
function verifyKey(key) {
  return verifyToken(key, PUBLIC_KEY_PEM);
}

function createLicenseStore(options) {
  const opts = options || {};
  if (!opts.file) throw new Error("license store needs a file path");
  const file = path.resolve(opts.file);

  function read() {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (data && data.unlocked === true) return data;
    } catch { /* no license file yet: locked */ }
    return null;
  }

  function status() {
    const record = read();
    // Updates eligibility is reported, never enforced against the
    // unlock: a key past its updatesUntil still unlocks (Kevin's
    // founding-cohort rule — the year buys updates, not the unlock).
    let updatesEligible = null;
    if (record && record.updatesUntil) {
      const today = new Date().toISOString().slice(0, 10);
      updatesEligible = today <= record.updatesUntil;
    }
    return {
      unlocked: Boolean(record),
      edition: record ? record.edition || "v2" : null,
      cohort: record ? record.cohort || null : null,
      email: record ? record.email || null : null,
      updatesUntil: record ? record.updatesUntil || null : null,
      updatesEligible,
      keyHint: record ? record.keyHint || null : null,
      unlockedAt: record ? record.unlockedAt || null : null,
      price: PRICE_USD,
      payLink: PAY_LINK,
      verifier: VERIFIER_VERSION,
    };
  }

  function unlock(key) {
    const verdict = verifyKey(key);
    if (!verdict.ok) return { ok: false, reason: verdict.reason };
    const record = {
      unlocked: true,
      edition: verdict.edition || "v2",
      cohort: verdict.cohort || null,
      email: verdict.email || null,
      updatesUntil: verdict.updatesUntil || null,
      keyHint: verdict.keyHint || String(key).trim().slice(-4),
      unlockedAt: new Date().toISOString(),
      verifier: VERIFIER_VERSION,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record, null, 2), { mode: 0o600 });
    return { ok: true, status: status() };
  }

  return { status, unlock, file };
}

module.exports = {
  createLicenseStore,
  verifyKey,
  verifyToken,
  PRICE_USD,
  PAY_LINK,
  VERIFIER_VERSION,
  PUBLIC_KEY_PEM,
};
