"use strict";
/**
 * Robot Orchestra — voice server launcher (V2).
 *
 * voice-server.cjs in 0.7.1 was config + health logic only, and its
 * header said "the actual binary spawn happens in startVoiceServer()
 * on Windows" — a function that did not exist. This module is that
 * spawn, owned by the app:
 *
 *  - start() spawns voice-server/voice_server.py (Faster-Whisper STT +
 *    Piper TTS on 127.0.0.1:8766), captures its logs, and waits for
 *    GET /health before reporting ready.
 *  - stop() terminates the child; main.cjs calls it on app quit.
 *  - The server NEVER captures a microphone. It only transcribes
 *    utterances the companion window sends, and only speaks text the
 *    app gives it. Starting the server is not starting a mic.
 *
 * Python resolution (first hit wins): RO_VOICE_PYTHON env, the Two
 * Ears rig venv (~/workspace/.venv-stt — the env with a working
 * faster-whisper), then python3 / python on PATH. On Kevin's Windows
 * machine the WSL2/setup flow provides its own Python and points
 * RO_VOICE_PYTHON at it.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("node:child_process");
const { voiceServerConfig, voiceServerUrl } = require("./voice-server.cjs");

function defaultScriptPath() {
  // Packaged: extraResources puts voice-server/ next to the app.
  const packaged = process.resourcesPath
    ? path.join(process.resourcesPath, "voice-server", "voice_server.py")
    : null;
  if (packaged && fs.existsSync(packaged)) return packaged;
  return path.join(__dirname, "voice-server", "voice_server.py");
}

function pythonCandidates(env) {
  const list = [];
  if (env.RO_VOICE_PYTHON) list.push(env.RO_VOICE_PYTHON);
  const rigVenv = path.join(os.homedir(), "workspace", ".venv-stt");
  list.push(path.join(rigVenv, process.platform === "win32" ? "Scripts/python.exe" : "bin/python"));
  list.push(process.platform === "win32" ? "python" : "python3");
  return list;
}

function createVoiceServerLauncher(options) {
  const opts = options || {};
  const cfg = voiceServerConfig(opts.config);
  const url = voiceServerUrl(cfg);
  const env = { ...process.env, ...(opts.env || {}) };
  const scriptPath = opts.scriptPath || defaultScriptPath();
  const spawnImpl = opts.spawnImpl || spawn;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const pollMs = opts.pollMs || 500;
  const timeoutMs = opts.timeoutMs || 90000;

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
      return await res.json();
    } catch {
      return null;
    }
  }

  async function start() {
    if (child && !child.killed) {
      const h = await fetchHealth();
      if (h) { health = h; return status(); }
    }
    // Already up (e.g. started by a previous app instance)? Adopt it —
    // do not spawn a second server on the same port.
    const existing = await fetchHealth();
    if (existing) {
      health = existing;
      startedAt = startedAt || Date.now();
      return status();
    }
    if (!fs.existsSync(scriptPath)) {
      lastError = `voice server script not found: ${scriptPath}`;
      return status();
    }
    const python = resolvePython();
    lastError = null;
    startedAt = Date.now();
    const childEnv = {
      ...env,
      RO_VOICE_HOST: cfg.host,
      RO_VOICE_PORT: String(cfg.port),
      RO_VOICE_TTS_VOICE: cfg.ttsVoice,
    };
    child = spawnImpl(python, [scriptPath], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (d) => pushLog(d.toString()));
    child.stderr?.on("data", (d) => pushLog(d.toString()));
    child.on("error", (err) => { lastError = String(err.message || err); });
    child.on("exit", (code, signal) => {
      pushLog(`voice-server: exited (code=${code}, signal=${signal || ""})`);
      if (child && code !== 0 && code !== null) lastError = `voice server exited with code ${code}`;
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
    if (!health) lastError = lastError || `voice server did not answer /health within ${timeoutMs}ms`;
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

  /** POST audio to the server's STT leg. Returns the parsed reply. */
  async function stt(audio, contentType) {
    const res = await fetchImpl(`${url}/stt`, {
      method: "POST",
      headers: { "Content-Type": contentType || "audio/wav" },
      body: audio,
      signal: AbortSignal.timeout(120000),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(payload.error || `Voice server STT returned HTTP ${res.status}.`);
    return payload;
  }

  /**
   * POST text to the TTS leg. Returns a WAV Buffer, or null when the
   * server reports TTS unavailable — speak-back is best-effort and a
   * null here means "show the text, do not claim it was spoken".
   */
  async function tts(text) {
    const res = await fetchImpl(`${url}/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: String(text || "").slice(0, 2000) }),
      signal: AbortSignal.timeout(120000),
    });
    if (res.status === 503) return null;
    if (!res.ok) {
      const payload = await res.json().catch(() => ({}));
      throw new Error(payload.error || `Voice server TTS returned HTTP ${res.status}.`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  return { start, stop, status, stt, tts, config: cfg, url };
}

module.exports = { createVoiceServerLauncher, pythonCandidates, defaultScriptPath };
