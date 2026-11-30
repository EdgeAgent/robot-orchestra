"use strict";
/**
 * Robot Orchestra 0.7.1 — model providers beyond the local stack.
 *
 * Kevin's ask: "add other models, like paid models — Anthropic,
 * OpenAI, whatever anybody else wants to use." RO already speaks
 * Ollama (local) and OpenRouter. This module adds DIRECT providers
 * behind one normalized interface:
 *
 *   chat(providerId, { model, system, prompt, signal? }) -> { text, usage }
 *   A caller-supplied AbortSignal (the fan-out runner's per-item
 *   deadline) aborts the provider request itself when it fires.
 *   usage is { input, output } token counts when the provider reports
 *   them, null when it does not (V2 token accounting).
 *
 * Providers:
 *  - anthropic  — Anthropic API (Claude), its own Messages shape
 *  - openai     — OpenAI API (GPT), chat-completions shape
 *  - openrouter — OpenRouter (already in RO; unified here too)
 *  - xai, groq, mistral, deepseek, together — OpenAI-compatible
 *    endpoints at preset base URLs (same chat shape, their keys)
 *  - custom     — any OpenAI-compatible base URL the user pastes
 *    (local servers, other hosts) — "whatever anybody wants"
 *
 * Keys: the user pastes their OWN key per provider; keys live in
 * the app's config folder (models-config.json), are NEVER returned
 * by any list/read API (only { hasKey, last4 }), and are sent only
 * to that provider's own endpoint. Calls are the user's spend on
 * their own account — the fan-out budget counts them like any
 * other agent call.
 */
const fs = require("fs");
const path = require("path");

function fail(code, message) { const e = new Error(message); e.code = code; return e; }

/**
 * A signal that fires when EITHER the caller's signal aborts or the
 * timeout elapses — the fan-out runner's per-item deadline must tear
 * down the provider request itself, not just stop waiting on it.
 * Manual linking (not AbortSignal.any) for every shipped Node.
 * Call release() once the request settles.
 */
function linkedSignal(callerSignal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === "function") timer.unref();
  const onAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onAbort, { once: true });
  }
  const release = () => {
    clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener("abort", onAbort);
  };
  return { signal: controller.signal, release };
}

const PROVIDERS = {
  anthropic: { name: "Anthropic (Claude)", kind: "anthropic", baseUrl: "https://api.anthropic.com/v1", keyHint: "sk-ant-…", suggested: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"] },
  openai: { name: "OpenAI (GPT)", kind: "openai", baseUrl: "https://api.openai.com/v1", keyHint: "sk-…", suggested: ["gpt-5", "gpt-5-mini", "gpt-4.1"] },
  openrouter: { name: "OpenRouter", kind: "openai", baseUrl: "https://openrouter.ai/api/v1", keyHint: "sk-or-…", suggested: ["openrouter/free", "anthropic/claude-sonnet-4.5", "openai/gpt-5"] },
  xai: { name: "xAI (Grok)", kind: "openai", baseUrl: "https://api.x.ai/v1", keyHint: "xai-…", suggested: ["grok-4", "grok-4-fast"] },
  groq: { name: "Groq", kind: "openai", baseUrl: "https://api.groq.com/openai/v1", keyHint: "gsk_…", suggested: ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"] },
  mistral: { name: "Mistral", kind: "openai", baseUrl: "https://api.mistral.ai/v1", keyHint: "…", suggested: ["mistral-large-latest", "mistral-small-latest"] },
  deepseek: { name: "DeepSeek", kind: "openai", baseUrl: "https://api.deepseek.com/v1", keyHint: "sk-…", suggested: ["deepseek-chat", "deepseek-reasoner"] },
  together: { name: "Together", kind: "openai", baseUrl: "https://api.together.xyz/v1", keyHint: "…", suggested: ["openai/gpt-oss-120b", "meta-llama/Llama-3.3-70B-Instruct-Turbo"] },
  custom: { name: "Custom (OpenAI-compatible)", kind: "openai", baseUrl: "", keyHint: "optional", suggested: [] },
};

function createModelStore(options) {
  const opts = options || {};
  if (!opts.baseDir) throw new Error("model store needs a baseDir");
  const configPath = path.join(path.resolve(opts.baseDir), "models-config.json");
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("models.cjs needs a fetch implementation");

  function readConfig() {
    try { return JSON.parse(fs.readFileSync(configPath, "utf8")); } catch { return { providers: {} }; }
  }
  function writeConfig(cfg) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));
  }

  /** Public view: NEVER includes key material — hasKey + last4 only. */
  function listProviders() {
    const cfg = readConfig();
    return Object.entries(PROVIDERS).map(([id, p]) => {
      const saved = cfg.providers[id] || {};
      return {
        id, name: p.name, kind: p.kind, keyHint: p.keyHint, suggested: p.suggested,
        baseUrl: saved.baseUrl || p.baseUrl,
        hasKey: !!saved.apiKey,
        last4: saved.apiKey ? saved.apiKey.slice(-4) : null,
        defaultModel: saved.defaultModel || p.suggested[0] || "",
      };
    });
  }

  function setKey(providerId, apiKey, extra) {
    if (!PROVIDERS[providerId]) throw fail("PROVIDER", `Unknown provider: ${providerId}`);
    const cfg = readConfig();
    cfg.providers[providerId] = { ...(cfg.providers[providerId] || {}), apiKey: String(apiKey || ""), ...(extra || {}) };
    writeConfig(cfg);
    return listProviders().find((p) => p.id === providerId);
  }

  function removeKey(providerId) {
    const cfg = readConfig();
    if (cfg.providers[providerId]) { delete cfg.providers[providerId].apiKey; writeConfig(cfg); }
    return listProviders().find((p) => p.id === providerId);
  }

  function resolve(providerId) {
    const preset = PROVIDERS[providerId];
    if (!preset) throw fail("PROVIDER", `Unknown provider: ${providerId}`);
    const saved = readConfig().providers[providerId] || {};
    const baseUrl = saved.baseUrl || preset.baseUrl;
    if (!baseUrl) throw fail("CONFIG", `Provider ${providerId} needs a base URL — set one first.`);
    if (!saved.apiKey && providerId !== "custom") throw fail("NO_KEY", `No API key saved for ${preset.name}. Add your key in Settings → Models first.`);
    return { preset, baseUrl, apiKey: saved.apiKey || "" };
  }

  async function chat(providerId, args) {
    const { model, system, prompt, maxTokens, signal } = args || {};
    if (!model) throw fail("CONFIG", "chat needs a model id.");
    const { preset, baseUrl, apiKey } = resolve(providerId);
    let url, headers, body, pick;
    if (preset.kind === "anthropic") {
      url = `${baseUrl}/messages`;
      headers = { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
      body = { model, max_tokens: maxTokens || 2048, messages: [{ role: "user", content: String(prompt || "") }] };
      if (system) body.system = String(system);
      pick = (j) => (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
    } else {
      url = `${baseUrl}/chat/completions`;
      headers = { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) };
      const messages = [];
      if (system) messages.push({ role: "system", content: String(system) });
      messages.push({ role: "user", content: String(prompt || "") });
      body = { model, messages };
      pick = (j) => (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "";
    }
    const linked = linkedSignal(signal, 60000);
    let res;
    try {
      res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: linked.signal });
    } finally {
      linked.release();
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw fail("PROVIDER", `${preset.name} returned ${res.status}: ${text.slice(0, 200)}`);
    }
    const json = await res.json();
    // V2 token accounting: both API shapes report usage — Anthropic
    // as { input_tokens, output_tokens }, OpenAI-compatible as
    // { prompt_tokens, completion_tokens }. Normalize to
    // { input, output }; when a provider omits usage, it stays null
    // (the tracer records "unavailable" — numbers are never invented).
    let usage = null;
    if (json && json.usage && typeof json.usage === "object") {
      const input = Number(json.usage.input_tokens ?? json.usage.prompt_tokens);
      const output = Number(json.usage.output_tokens ?? json.usage.completion_tokens);
      if (Number.isFinite(input) && Number.isFinite(output)) usage = { input, output };
    }
    return { text: pick(json), provider: providerId, model, usage };
  }

  /** Cheapest meaningful check: the provider's model list, key-auth'd. */
  async function testConnection(providerId) {
    const { preset, baseUrl, apiKey } = resolve(providerId);
    const headers = preset.kind === "anthropic"
      ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
      : { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) };
    const res = await fetchImpl(`${baseUrl}/models`, { method: "GET", headers, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw fail("PROVIDER", `${preset.name} key check failed: HTTP ${res.status}`);
    return { ok: true, provider: providerId, name: preset.name };
  }

  return { listProviders, setKey, removeKey, chat, testConnection, PROVIDERS };
}

module.exports = { createModelStore, PROVIDERS };
