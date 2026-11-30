"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createModelStore, PROVIDERS } = require("../models.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-models-"));

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, opts) => { calls.push({ url, opts }); return handler(url, opts); };
  impl.calls = calls;
  return impl;
}
const okJson = (payload) => async () => ({ ok: true, status: 200, json: async () => payload, text: async () => "" });

test("registry covers the providers Kevin named, plus custom", () => {
  for (const id of ["anthropic", "openai", "openrouter", "xai", "groq", "mistral", "deepseek", "together", "custom"]) {
    assert.ok(PROVIDERS[id], `missing provider ${id}`);
  }
});

test("key store: list never leaks the key, only hasKey + last4", () => {
  const store = createModelStore({ baseDir: tmp(), fetchImpl: okJson({}) });
  store.setKey("anthropic", "sk-ant-secret-1234");
  const pub = store.listProviders().find((p) => p.id === "anthropic");
  assert.equal(pub.hasKey, true);
  assert.equal(pub.last4, "1234");
  assert.equal(JSON.stringify(pub).includes("sk-ant-secret"), false);
  store.removeKey("anthropic");
  assert.equal(store.listProviders().find((p) => p.id === "anthropic").hasKey, false);
});

test("anthropic chat uses the Messages shape and parses text blocks", async () => {
  const fetchImpl = fakeFetch(okJson({ content: [{ type: "text", text: "Hello from Claude" }] }));
  const store = createModelStore({ baseDir: tmp(), fetchImpl });
  store.setKey("anthropic", "sk-ant-x");
  const out = await store.chat("anthropic", { model: "claude-sonnet-4-5", system: "You are Roboto.", prompt: "Hi" });
  assert.equal(out.text, "Hello from Claude");
  const call = fetchImpl.calls[0];
  assert.equal(call.url, "https://api.anthropic.com/v1/messages");
  assert.equal(call.opts.headers["x-api-key"], "sk-ant-x");
  const body = JSON.parse(call.opts.body);
  assert.equal(body.system, "You are Roboto.");
  assert.equal(body.messages[0].role, "user");
});

test("openai-compatible chat uses chat/completions with Bearer + system message", async () => {
  const fetchImpl = fakeFetch(okJson({ choices: [{ message: { content: "GPT here" } }] }));
  const store = createModelStore({ baseDir: tmp(), fetchImpl });
  store.setKey("openai", "sk-openai-y");
  const out = await store.chat("openai", { model: "gpt-5", system: "Sys", prompt: "Go" });
  assert.equal(out.text, "GPT here");
  const call = fetchImpl.calls[0];
  assert.equal(call.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(call.opts.headers.authorization, "Bearer sk-openai-y");
  const body = JSON.parse(call.opts.body);
  assert.deepEqual(body.messages.map((m) => m.role), ["system", "user"]);
});

test("a preset OpenAI-compatible provider hits its own base URL (xAI)", async () => {
  const fetchImpl = fakeFetch(okJson({ choices: [{ message: { content: "Grok" } }] }));
  const store = createModelStore({ baseDir: tmp(), fetchImpl });
  store.setKey("xai", "xai-z");
  await store.chat("xai", { model: "grok-4", prompt: "Go" });
  assert.equal(fetchImpl.calls[0].url, "https://api.x.ai/v1/chat/completions");
});

test("missing key fails BEFORE any network call, with a plain NO_KEY reason", async () => {
  const fetchImpl = fakeFetch(okJson({}));
  const store = createModelStore({ baseDir: tmp(), fetchImpl });
  await assert.rejects(() => store.chat("openai", { model: "gpt-5", prompt: "x" }), (e) => e.code === "NO_KEY");
  assert.equal(fetchImpl.calls.length, 0);
});

test("provider HTTP errors surface with status, and testConnection maps ok/fail", async () => {
  const failing = fakeFetch(async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => "bad key" }));
  const store = createModelStore({ baseDir: tmp(), fetchImpl: failing });
  store.setKey("openai", "sk-bad");
  await assert.rejects(() => store.chat("openai", { model: "gpt-5", prompt: "x" }), /401/);
  await assert.rejects(() => store.testConnection("openai"), /401/);
  const passing = fakeFetch(okJson({ data: [] }));
  const store2 = createModelStore({ baseDir: tmp(), fetchImpl: passing });
  store2.setKey("openai", "sk-good");
  assert.equal((await store2.testConnection("openai")).ok, true);
});
