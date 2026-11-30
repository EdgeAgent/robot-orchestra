"use strict";
/**
 * Robot Orchestra — phone bridge (Jarvis parity, 2026-11-29).
 *
 * Kevin asked for the phone bridging to change — how it phrases and
 * how it connects. This is the Jarvis model (jarvis/server.py),
 * carried into Robot Orchestra:
 *
 *   The brain lives in ONE place — this computer. The phone is just
 *   ears + mouth + the approval gate. It holds no agents, no files,
 *   no keys.
 *
 * The one phrasing used everywhere this bridge is described (UI,
 * docs, errors):
 *
 *   "Your phone is just ears and a mouth. The brain — your agents,
 *    your files, your keys — stays on this computer. Pair once with
 *    the code on this screen; after that, talk to Roboto from your
 *    phone and approve things with one tap."
 *
 * Contract (mirrors jarvis/server.py so a Jarvis phone client and an
 * RO phone client speak the same language):
 *   GET  /health                    -> { ok, service, pendingGate }
 *   POST /pair        { code }      -> { token }   (one-time exchange)
 *   POST /say         { text }      -> { reply, awaitingConfirmation,
 *                                      gateActionId, panel }
 *   GET  /gate                      -> { pending: [...] }
 *   POST /gate/approve { id }       -> { executed, title }
 *   POST /gate/reject  { id }       -> { rejected }
 *
 * Pairing is the difference from Jarvis v1 (which is loopback-only
 * with no auth): RO's bridge still BINDS loopback by default, and any
 * route beyond /health and /pair requires the pairing token the
 * desktop issued. The code is shown on the desktop screen only —
 * never spoken by the voice layer, never logged.
 *
 * Pure logic on purpose: the brain/gate functions are injected by
 * main.cjs (companion chat + approvals.cjs), so this module is
 * testable with plain `node --test` and invents no second brain.
 */
const crypto = require("node:crypto");

const PHONE_BRIDGE_EXPLAINER =
  "Your phone is just ears and a mouth. The brain — your agents, your files, " +
  "your keys — stays on this computer. Pair once with the code on this screen; " +
  "after that, talk to Roboto from your phone and approve things with one tap.";

function newPairingCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}
function newToken() {
  return crypto.randomBytes(24).toString("hex");
}

function createPhoneBridge(options) {
  const opts = options || {};
  if (typeof opts.say !== "function") throw new Error("phone bridge needs a say(text) brain function");
  const say = opts.say;
  const listPending = typeof opts.listPending === "function" ? opts.listPending : () => [];
  const approve = typeof opts.approve === "function" ? opts.approve : null;
  const reject = typeof opts.reject === "function" ? opts.reject : null;
  let pairingCode = opts.pairingCode || newPairingCode();
  const tokens = new Set();

  function authorised(headers) {
    const token = String((headers && (headers["x-ro-pairing"] || headers.authorization)) || "")
      .replace(/^Bearer\s+/i, "");
    return token && tokens.has(token);
  }

  async function handle(method, route, body, headers) {
    const data = body || {};
    if (method === "GET" && route === "/health") {
      return { status: 200, json: { ok: true, service: "robot-orchestra-phone", pendingGate: listPending().length, explainer: PHONE_BRIDGE_EXPLAINER } };
    }
    if (method === "POST" && route === "/pair") {
      if (String(data.code || "") !== pairingCode) {
        return { status: 401, json: { error: "That pairing code doesn't match the one on the computer screen." } };
      }
      const token = newToken();
      tokens.add(token);
      // One code, one phone: rotate the code after a successful pair
      // so a shoulder-surfed code cannot pair a second device.
      pairingCode = newPairingCode();
      return { status: 200, json: { token, explainer: PHONE_BRIDGE_EXPLAINER } };
    }
    if (!authorised(headers)) {
      return { status: 401, json: { error: "This phone isn't paired yet. Pair it with the code on the computer screen first." } };
    }
    try {
      if (method === "POST" && route === "/say") {
        const reply = await say(String(data.text || ""));
        return {
          status: 200,
          json: {
            reply: reply && reply.speech != null ? String(reply.speech) : String((reply && reply.reply) || ""),
            awaitingConfirmation: Boolean(reply && (reply.awaitingConfirmation || reply.awaiting_confirmation)),
            gateActionId: (reply && (reply.gateActionId || reply.gate_action_id)) || null,
            panel: (reply && reply.panel) || null,
          },
        };
      }
      if (method === "GET" && route === "/gate") {
        return { status: 200, json: { pending: listPending() } };
      }
      if (method === "POST" && route === "/gate/approve") {
        if (!approve) return { status: 501, json: { error: "Approvals are not wired on this computer." } };
        const entry = await approve(String(data.id || ""));
        return { status: 200, json: { executed: entry && entry.id, title: entry && entry.title } };
      }
      if (method === "POST" && route === "/gate/reject") {
        if (!reject) return { status: 501, json: { error: "Approvals are not wired on this computer." } };
        const action = await reject(String(data.id || ""));
        return { status: 200, json: { rejected: action && action.id } };
      }
      return { status: 404, json: { error: "not found" } };
    } catch (error) {
      // Never hang a phone client (same rule as jarvis/server.py).
      return { status: 409, json: { error: String((error && error.message) || error) } };
    }
  }

  return {
    handle,
    get pairingCode() { return pairingCode; },
    get pairedCount() { return tokens.size; },
    explainer: PHONE_BRIDGE_EXPLAINER,
  };
}

module.exports = { createPhoneBridge, PHONE_BRIDGE_EXPLAINER };
