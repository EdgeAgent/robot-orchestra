"use strict";
/**
 * V2 fix (2026-11-15): the fan-out per-item timeout must ABORT the
 * item's underlying request, not merely win a Promise.race against it.
 * Before the fix the executor got no signal, so a timed-out item's
 * model request kept running orphaned (against a local Ollama those
 * abandoned requests hold the model runner and starve later items).
 * These tests prove the abort reaches the executor and the model
 * clients, that the banked failure is the TIMEOUT, and that a late
 * success from a signal-ignoring executor is discarded.
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { composePlan } = require("../composer.cjs");
const { createFanoutRunner } = require("../fanout-runner.cjs");
const { chatOllamaDetailed } = require("../ollama-client.cjs");
const { createModelStore } = require("../models.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-abort-"));
const listJob = (n) => "Research each:\n" + Array.from({ length: Math.max(n, 5) }, (_, i) => `- Item ${i + 1}`).join("\n"); // >= 5 items: the fan-out threshold
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const abortError = () => Object.assign(new Error("The operation was aborted"), { name: "AbortError" });

/** A fake fetch whose response never arrives until its signal aborts. */
function hangingFetch(seen) {
  return (url, init) => new Promise((_, reject) => {
    const signal = init && init.signal;
    if (seen) seen.push({ url: String(url), signal });
    if (!signal) return; // hangs forever — a fetch with no way out
    if (signal.aborted) return reject(abortError());
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}

test("timeout aborts the executor: signal fires, item banks TIMEOUT, run ends at the deadline", async () => {
  let sawSignal = null;
  let abortFired = false;
  const runner = createFanoutRunner({
    baseDir: tmp(),
    perAgentTimeoutMs: 120,
    executor: ({ signal }) => {
      sawSignal = signal;
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => { abortFired = true; reject(abortError()); }, { once: true });
      });
    },
  });
  const t0 = Date.now();
  const res = await runner.run(composePlan(listJob(3)));
  const elapsed = Date.now() - t0;
  assert.ok(sawSignal instanceof AbortSignal, "executor received an AbortSignal");
  assert.equal(abortFired, true, "the abort event fired on the executor's signal");
  assert.equal(sawSignal.aborted, true);
  assert.equal(res.status, "COMPLETED");
  assert.equal(res.failed, 5);
  for (const r of res.results) assert.equal(r.error.code, "TIMEOUT");
  assert.ok(elapsed < 3000, `run took ${elapsed}ms — the deadline, not the executor, ended it`);
});

test("the underlying request is torn down, not orphaned, when the deadline fires", async () => {
  // Simulates a model request: state stays "in-flight" until its
  // signal aborts, exactly like a fetch against a busy local model.
  const request = { state: "in-flight" };
  const runner = createFanoutRunner({
    baseDir: tmp(),
    perAgentTimeoutMs: 100,
    executor: ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { request.state = "aborted"; reject(abortError()); }, { once: true });
    }),
  });
  await runner.run(composePlan(listJob(1)));
  assert.equal(request.state, "aborted", "after the run, the request is aborted — nothing is still running");
});

test("a signal-ignoring executor's late success is discarded; the TIMEOUT stands", async () => {
  const base = tmp();
  const runner = createFanoutRunner({
    baseDir: base,
    perAgentTimeoutMs: 100,
    executor: async () => { await sleep(1200); return { ok: true, summary: "late" }; },
  });
  const plan = composePlan(listJob(1));
  const t0 = Date.now();
  const res = await runner.run(plan);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1000, `run took ${elapsed}ms — it did not wait for the ignoring executor`);
  assert.equal(res.results[0].status, "FAILED");
  assert.equal(res.results[0].error.code, "TIMEOUT");
  await sleep(1300); // let the late executor finish; it must change nothing
  const journal = runner.readJournal(plan.planId);
  const itemResults = journal.filter((e) => e.type === "item-result");
  assert.equal(itemResults.length, 5, "one banked result per item — the late successes were not recorded");
  for (const e of itemResults) assert.equal(e.result.error.code, "TIMEOUT");
});

test("an item that finishes in time is never aborted", async () => {
  let captured = null;
  const runner = createFanoutRunner({
    baseDir: tmp(),
    perAgentTimeoutMs: 5000,
    executor: async ({ signal }) => { captured = signal; return { ok: true, summary: "quick" }; },
  });
  const res = await runner.run(composePlan(listJob(2)));
  assert.equal(res.status, "COMPLETED");
  assert.equal(res.failed, 0);
  assert.equal(captured.aborted, false);
});

test("COLLECT still holds: one hung item times out, the rest complete", async () => {
  const runner = createFanoutRunner({
    baseDir: tmp(),
    perAgentTimeoutMs: 120,
    executor: ({ planItem, signal }) => {
      if (planItem.index === 1) {
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(abortError()), { once: true });
        });
      }
      return Promise.resolve({ ok: true, summary: "fine" });
    },
  });
  const res = await runner.run(composePlan(listJob(5)));
  assert.equal(res.status, "COMPLETED");
  assert.equal(res.failed, 1);
  assert.equal(res.results.filter((r) => r.status === "OK").length, 4);
  assert.equal(res.results.find((r) => r.item === "Item 2").error.code, "TIMEOUT");
});

test("ollama client: a caller abort tears down the in-flight chat request promptly", async () => {
  const seen = [];
  const hang = hangingFetch(seen);
  const fakeFetch = (url, init) => {
    if (String(url).endsWith("/api/tags")) {
      return Promise.resolve({ ok: true, json: async () => ({ models: [{ name: "test-model" }] }) });
    }
    return hang(url, init);
  };
  const controller = new AbortController();
  const started = Date.now();
  const pending = chatOllamaDetailed("ollama:test-model", [{ role: "user", content: "hi" }], fakeFetch, { signal: controller.signal });
  setTimeout(() => controller.abort(), 60);
  await assert.rejects(pending, /timed out/i);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, `chat rejected after ${elapsed}ms — the caller's abort, not the 120s cap, ended it`);
  const chatCall = seen.find((s) => s.url.endsWith("/api/chat"));
  assert.ok(chatCall, "the chat request was made");
  assert.equal(chatCall.signal.aborted, true, "the signal handed to fetch is aborted");
});

test("models client: a caller abort tears down the provider request promptly", async () => {
  const seen = [];
  const store = createModelStore({ baseDir: tmp(), fetchImpl: hangingFetch(seen) });
  store.setKey("openai", "sk-test");
  const controller = new AbortController();
  const started = Date.now();
  const pending = store.chat("openai", { model: "gpt-5", prompt: "hi", signal: controller.signal });
  setTimeout(() => controller.abort(), 60);
  await assert.rejects(pending, /aborted/i);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, `chat rejected after ${elapsed}ms — the caller's abort, not the 60s cap, ended it`);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].signal.aborted, true, "the signal handed to fetch is aborted");
});
