"use strict";
/**
 * Robot Orchestra — the Jarvis core launcher/client (2026-11-30).
 *
 * Kevin's order: "I want that Jarvis inside the fucking robot
 * orchestra." This module runs the ACTUAL Jarvis build — the vendored
 * `jarvis` Python package in jarvis-core/ (Brain, Gate, Scheduler,
 * Capabilities, Memory on Memory in a Box) — as an app-owned sidecar
 * process on loopback, exactly the way voice-server-launcher.cjs runs
 * the voice server:
 *
 *  - start() spawns jarvis-core/jarvis_host.py, captures its logs, and
 *    waits for GET /health before reporting ready. An already-running
 *    core (e.g. from a previous app instance) is adopted, not doubled.
 *  - stop() terminates the child; main.cjs calls it on app quit.
 *  - say()/gate()/approveGate()/rejectGate() are the client half of
 *    the jarvis server.py contract. When the core is not running,
 *    say() returns null — the caller falls back to the orchestra's
 *    own conversation turn and says so; a Jarvis reply is never faked.
 *
 * The core NEVER captures a microphone. RO's voice server + renderer
 * own ears and mouth; this process is the brain only (text in, Brain
 * reply out). Python resolution is the voice server's own candidate
 * list (voice-server-launcher.cjs exports it — one resolution rule
 * for both Python sidecars).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("node:child_process");
const { pythonCandidates } = require("./voice-server-launcher.cjs");

const JARVIS_GATE_PREFIX = "jarvis:";

function jarvisCoreConfig(options) {
  const opts = options || {};
  return {
    host: "127.0.0.1",
    port: Number(opts.port || process.env.RO_JARVIS_PORT || 8771),
    stateDir: opts.stateDir || null,
    wakeWord: opts.wakeWord || null,
    execUrl: opts.execUrl || null,
    execToken: opts.execToken || null,
  };
}

function jarvisCoreUrl(cfg) {
  return `http://${cfg.host}:${cfg.port}`;
}

function defaultHostScriptPath() {
  // Packaged: extraResources puts jarvis-core/ next to the app.
  const packaged = process.resourcesPath
    ? path.join(process.resourcesPath, "jarvis-core", "jarvis_host.py")
    : null;
  if (packaged && fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, "jarvis-core", "jarvis_host.py");
}

function isJarvisGateId(id) {
  return typeof id === "string" && id.startsWith(JARVIS_GATE_PREFIX);
}

function toJarvisGateId(rawId) {
  return JARVIS_GATE_PREFIX + String(rawId || "");
}

function fromJarvisGateId(id) {
  return isJarvisGateId(id) ? id.slice(JARVIS_GATE_PREFIX.length) : id;
}

/** Map one /say response from the core into the turn shape RO uses. */
function mapSayResponse(payload) {
  if (!payload || typeof payload.reply !== "string") return null;
  return {
    speech: payload.reply,
    awaitingConfirmation: Boolean(payload.awaiting_confirmation),
    gateActionId: payload.gate_action_id || null,
    panel: payload.panel || null,
    plan: payload.plan || null,
    ownedByJarvis: Boolean(payload.ownedByJarvis),
  };
}

/** Map one core gate action into the phone-bridge/approvals shape. */
function mapGateAction(action) {
  if (!action || !action.id) return null;
  return {
    id: toJarvisGateId(action.id),
    title: action.title || action.kind || "Jarvis action",
    kind: action.kind || "jarvis",
    detail: action.detail || "",
    source: "jarvis-core",
  };
}

function createJarvisCoreLauncher(options) {
  const opts = options || {};
  const cfg = jarvisCoreConfig(opts);
  const url = jarvisCoreUrl(cfg);
  const env = { ...process.env, ...(opts.env || {}) };
  const scriptPath = opts.scriptPath || defaultHostScriptPath();
  const spawnImpl = opts.spawnImpl || spawn;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const pollMs = opts.pollMs || 400;
  const timeoutMs = opts.timeoutMs || 60000;

  let child = null;
  let startedAt = null;
  let lastError = null;
  let health = null;
  const logs = [];

  function pushLog(line) {
    for (const part of String(line || "").split(/\r?\n/)) {
      if (part) logs.push(part);
    }
    if (logs.length > 200) logs.splice(0, logs.length - 200);
  }

  function resolvePython() {
    for (const candidate of pythonCandidates(env)) {
      if (candidate.includes(path.sep)) {
        if (fs.existsSync(candidate)) return candidate;
      } else {
        return candidate; // PATH lookup — spawn will fail loudly if absent
      }
    }
    return "python3";
  }

  async function fetchHealth() {
    try {
      const res = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return null;
      const payload = await res.json();
      return payload && payload.service === "jarvis-core" ? payload : null;
    } catch {
      return null;
    }
  }

  async function start() {
    if (child && !child.killed) {
      const h = await fetchHealth();
      if (h) { health = h; return status(); }
    }
    // Already up (e.g. started by a previous app instance)? Adopt it.
    const existing = await fetchHealth();
    if (existing) {
      health = existing;
      startedAt = startedAt || Date.now();
      return status();
    }
    if (!fs.existsSync(scriptPath)) {
      lastError = `jarvis core host script not found: ${scriptPath}`;
      return status();
    }
    const python = resolvePython();
    lastError = null;
    startedAt = Date.now();
    const childEnv = {
      ...env,
      RO_JARVIS_HOST: cfg.host,
      RO_JARVIS_PORT: String(cfg.port),
    };
    if (cfg.stateDir) childEnv.RO_JARVIS_STATE = cfg.stateDir;
    if (cfg.wakeWord) childEnv.RO_JARVIS_WAKE_WORD = cfg.wakeWord;
    if (cfg.execUrl) childEnv.RO_JARVIS_EXEC_URL = cfg.execUrl;
    if (cfg.execToken) childEnv.RO_JARVIS_EXEC_TOKEN = cfg.execToken;
    child = spawnImpl(python, [scriptPath], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (d) => pushLog(d.toString()));
    child.stderr?.on("data", (d) => pushLog(d.toString()));
    child.on("error", (err) => { lastError = String(err.message || err); });
    child.on("exit", (code, signal) => {
      pushLog(`jarvis-core: exited (code=${code}, signal=${signal || ""})`);
      if (child && code !== 0 && code !== null) lastError = `jarvis core exited with code ${code}`;
      child = null;
      health = null;
    });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!child) break; // exited during startup; lastError/logs say why
      const h = await fetchHealth();
      if (h) { health = h; return status(); }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    if (!health) lastError = lastError || `jarvis core did not answer /health within ${timeoutMs}ms`;
    return status();
  }

  async function stop() {
    const current = child;
    child = null;
    health = null;
    if (!current) return status();
    try { current.kill("SIGTERM"); } catch { /* already gone */ }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      current.once("exit", finish);
      setTimeout(() => {
        try { current.kill("SIGKILL"); } catch { /* ignore */ }
        finish();
      }, 3000).unref?.();
    });
    return status();
  }

  function status() {
    return {
      running: Boolean(health) || Boolean(child && !child.killed),
      ready: Boolean(health),
      managed: Boolean(child),
      pid: child ? child.pid : null,
      url,
      port: cfg.port,
      startedAt: startedAt ? new Date(startedAt).toISOString() : null,
      health,
      lastError,
      logs: logs.slice(-40),
    };
  }

  async function postJson(route, body, timeout) {
    const res = await fetchImpl(`${url}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeout || 30000),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.error || `Jarvis core ${route} returned HTTP ${res.status}.`);
    return payload;
  }

  /**
   * One conversation turn through the real Jarvis Brain. Returns the
   * mapped reply (check ownedByJarvis), or null when the core is not
   * answering — null means "not a Jarvis turn", never an error to
   * surface to Kevin mid-conversation.
   */
  async function say(text) {
    try {
      const payload = await postJson("/say", { text: String(text || "") }, 130000);
      return mapSayResponse(payload);
    } catch {
      return null;
    }
  }

  /** Pending Jarvis gate actions, mapped for RO's gate surfaces. */
  async function gatePending() {
    try {
      const res = await fetchImpl(`${url}/gate`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return [];
      const payload = await res.json();
      return (payload.pending || []).map(mapGateAction).filter(Boolean);
    } catch {
      return [];
    }
  }

  async function approveGate(id) {
    const payload = await postJson("/gate/approve", { id: fromJarvisGateId(id) });
    return { id: toJarvisGateId(payload.executed), title: payload.title, result: payload.result || null };
  }

  async function rejectGate(id) {
    const payload = await postJson("/gate/reject", { id: fromJarvisGateId(id) });
    return { id: toJarvisGateId(payload.rejected) };
  }

  return { start, stop, status, say, gatePending, approveGate, rejectGate, config: cfg, url };
}

module.exports = {
  createJarvisCoreLauncher,
  jarvisCoreConfig,
  jarvisCoreUrl,
  defaultHostScriptPath,
  isJarvisGateId,
  toJarvisGateId,
  fromJarvisGateId,
  mapSayResponse,
  mapGateAction,
  JARVIS_GATE_PREFIX,
};
