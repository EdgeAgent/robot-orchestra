"use strict";
// V2 license: the REAL "ed25519-1" verifier (finalized 2026-11-15).
// These tests pin the format: locked by default, plain rejection of
// unknown/tampered/foreign keys, a token signed by a throwaway
// keypair verifies against THAT keypair only, and a golden key minted
// by tools/keygen.cjs with Kevin's real private key unlocks the store
// against the embedded production public key — persisting across
// instances with only a hint of the key on disk.
const assert = require("node:assert/strict");
const test = require("node:test");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createLicenseStore, verifyKey, verifyToken, PAY_LINK, PRICE_USD, VERIFIER_VERSION } = require("../license.cjs");
const { mintKey, extractPem } = require("../../../tools/keygen.cjs");

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ro-license-")), "license.json");
}

function throwawayPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }),
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
}

test("a fresh install is locked, with the price and pay link visible", () => {
  const store = createLicenseStore({ file: tmpFile() });
  const status = store.status();
  assert.equal(status.unlocked, false);
  assert.equal(status.price, PRICE_USD);
  assert.equal(status.payLink, PAY_LINK);
  assert.equal(status.verifier, VERIFIER_VERSION);
  assert.equal(VERIFIER_VERSION, "ed25519-1");
});

test("unknown and malformed keys are rejected with a plain message", () => {
  assert.equal(verifyKey("RO2-WHATEVER-1234").ok, false);
  assert.match(verifyKey("RO2-WHATEVER-1234").reason, /not recognized/);
  assert.equal(verifyKey("").ok, false);
  assert.equal(verifyKey("RO2.@@@.@@@").ok, false);
  const store = createLicenseStore({ file: tmpFile() });
  assert.equal(store.unlock("some-key").ok, false);
  assert.equal(store.status().unlocked, false);
});

test("a token verifies against its own keypair — and only that keypair", () => {
  const pair = throwawayPair();
  const key = mintKey({ email: "buyer@example.com", privateKeyPem: pair.privatePem });
  const verdict = verifyToken(key, pair.publicPem);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.edition, "v2");
  assert.equal(verdict.cohort, "founding");
  assert.equal(verdict.email, "buyer@example.com");
  // Founding keys carry a year of updates from the issue date.
  assert.equal(verdict.issued, new Date().toISOString().slice(0, 10));
  assert.equal(verdict.updatesUntil, verdict.issued.replace(/^(\d{4})/, (y) => String(Number(y) + 1)));
  // The same token must NOT verify against the embedded production key:
  assert.equal(verifyKey(key).ok, false);
  // Nor against a second throwaway keypair:
  assert.equal(verifyToken(key, throwawayPair().publicPem).ok, false);
});

test("tampered payloads and foreign products are rejected", () => {
  const pair = throwawayPair();
  const key = mintKey({ email: "buyer@example.com", privateKeyPem: pair.privatePem });
  const [prefix, , signature] = key.split(".");
  const forgedPayload = Buffer.from(
    JSON.stringify({ v: 1, product: "robot-orchestra", edition: "v2", email: "attacker@example.com", issued: "2026-11-15" }),
    "utf8",
  ).toString("base64url");
  assert.equal(verifyToken(`${prefix}.${forgedPayload}.${signature}`, pair.publicPem).ok, false);
  const foreign = mintKey({ email: "buyer@example.com", privateKeyPem: pair.privatePem });
  const foreignPayload = JSON.parse(Buffer.from(foreign.split(".")[1], "base64url").toString("utf8"));
  foreignPayload.product = "some-other-app";
  const repacked = `RO2.${Buffer.from(JSON.stringify(foreignPayload), "utf8").toString("base64url")}.${foreign.split(".")[2]}`;
  assert.equal(verifyToken(repacked, pair.publicPem).ok, false);
});

test("a golden key from Kevin's real key file unlocks and persists", (t) => {
  const keyFile =
    process.env.RO_LICENSE_PRIVATE_KEY_FILE ||
    path.join(os.homedir(), "workspace/your_files/robot-orchestra-v2-release/license-private-key.txt");
  if (!fs.existsSync(keyFile)) {
    t.skip(`private key file not present at ${keyFile}`);
    return;
  }
  const privatePem = extractPem(fs.readFileSync(keyFile, "utf8"));
  const key = mintKey({ email: "golden@example.com", privateKeyPem: privatePem });
  const file = tmpFile();
  const store = createLicenseStore({ file });
  const result = store.unlock(key);
  assert.equal(result.ok, true);
  assert.equal(result.status.unlocked, true);
  assert.equal(result.status.email, "golden@example.com");
  assert.equal(result.status.cohort, "founding");
  assert.ok(result.status.updatesUntil > new Date().toISOString().slice(0, 10));
  assert.equal(result.status.updatesEligible, true);
  assert.equal(result.status.keyHint, key.slice(-4));
  // A new store over the same file = an app restart.
  const afterRestart = createLicenseStore({ file });
  assert.equal(afterRestart.status().unlocked, true);
  // The full key is never persisted — only the hint.
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /RO2\./);
});

test("a founding key past its updates year STILL unlocks — the year buys updates, not the unlock", (t) => {
  const keyFile =
    process.env.RO_LICENSE_PRIVATE_KEY_FILE ||
    path.join(os.homedir(), "workspace/your_files/robot-orchestra-v2-release/license-private-key.txt");
  if (!fs.existsSync(keyFile)) {
    t.skip(`private key file not present at ${keyFile}`);
    return;
  }
  const privatePem = extractPem(fs.readFileSync(keyFile, "utf8"));
  // Issued in 2024 with the founding year of updates ending in 2025:
  // long past the updates window on any current date.
  const key = mintKey({
    email: "early@example.com",
    privateKeyPem: privatePem,
    issued: "2024-01-15",
    updatesUntil: "2025-01-15",
  });
  const store = createLicenseStore({ file: tmpFile() });
  const result = store.unlock(key);
  assert.equal(result.ok, true);
  assert.equal(result.status.unlocked, true);
  assert.equal(result.status.updatesUntil, "2025-01-15");
  assert.equal(result.status.updatesEligible, false);
});

test("a wrong key after unlock changes nothing", (t) => {
  const keyFile =
    process.env.RO_LICENSE_PRIVATE_KEY_FILE ||
    path.join(os.homedir(), "workspace/your_files/robot-orchestra-v2-release/license-private-key.txt");
  if (!fs.existsSync(keyFile)) {
    t.skip(`private key file not present at ${keyFile}`);
    return;
  }
  const privatePem = extractPem(fs.readFileSync(keyFile, "utf8"));
  const key = mintKey({ email: "golden@example.com", privateKeyPem: privatePem });
  const store = createLicenseStore({ file: tmpFile() });
  store.unlock(key);
  assert.equal(store.unlock("RO2.bogus.bogus").ok, false);
  assert.equal(store.status().unlocked, true);
});
