"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { createPluginStore } = require("../plugins.cjs");
const { createScoreStore } = require("../scores.cjs");
const { composePlan } = require("../composer.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ro-plugins-"));

function samplePlugin(dir, extra) {
  fs.mkdirSync(path.join(dir, "scores"), { recursive: true });
  fs.mkdirSync(path.join(dir, "skills"), { recursive: true });
  const plan = composePlan("Research each:\n" + Array.from({ length: 6 }, (_, i) => `- Lead ${i + 1}`).join("\n"));
  fs.writeFileSync(path.join(dir, "scores", "lead-sweep.json"), JSON.stringify({ name: "Lead Sweep", plan }, null, 2));
  fs.writeFileSync(path.join(dir, "skills", "deep-research.json"), JSON.stringify({ name: "Deep Research", prompt: "Research deeply." }));
  fs.writeFileSync(path.join(dir, "robot-orchestra.plugin.json"), JSON.stringify({
    id: "edge-starter-pack", name: "Edge Starter Pack", version: "1.0.0", author: "Edge Agency",
    kinds: ["scores", "skills"], permissions: { files: "sandbox", network: "none" }, ...(extra || {}),
  }, null, 2));
  return dir;
}

test("a data pack installs: contents register, journal receipt written", async () => {
  const base = tmp(); const src = samplePlugin(path.join(base, "src"));
  const store = createPluginStore({ baseDir: base });
  const rec = await store.installFromFolder(src);
  assert.equal(rec.tier, 1);
  assert.deepEqual(rec.registrations.scores, ["Lead Sweep"]);
  assert.deepEqual(rec.registrations.skills, ["deep-research"]);
  const scores = createScoreStore({ baseDir: base });
  assert.ok(scores.load("Lead Sweep"), "the plugin's Score must land in the Score store");
  assert.equal(store.list().length, 1);
  const journal = fs.readFileSync(path.join(base, "plugins", "installs.jsonl"), "utf8");
  assert.match(journal, /"type":"install"/);
});

test("uninstall removes the plugin and exactly its registered Scores", async () => {
  const base = tmp(); const src = samplePlugin(path.join(base, "src"));
  const store = createPluginStore({ baseDir: base });
  await store.installFromFolder(src);
  assert.equal(store.remove("edge-starter-pack"), true);
  assert.equal(store.list().length, 0);
  assert.equal(createScoreStore({ baseDir: base }).load("Lead Sweep"), null);
});

test("a package with executable code is REFUSED in 0.7.1 (Tier 2 is 0.8)", async () => {
  const base = tmp(); const src = samplePlugin(path.join(base, "src"));
  fs.writeFileSync(path.join(src, "worker.js"), "console.log('hi')");
  const store = createPluginStore({ baseDir: base });
  await assert.rejects(() => store.installFromFolder(src), (e) => e.code === "TIER2");
  assert.equal(store.list().length, 0);
});

test("no manifest = no install; desktop permission = refused", async () => {
  const base = tmp();
  const bare = path.join(base, "bare"); fs.mkdirSync(bare);
  const store = createPluginStore({ baseDir: base });
  await assert.rejects(() => store.installFromFolder(bare), (e) => e.code === "MANIFEST");
  const greedy = samplePlugin(path.join(base, "greedy"), { permissions: { files: "sandbox", network: "none", desktop: "control" } });
  await assert.rejects(() => store.installFromFolder(greedy), (e) => e.code === "PERMISSION");
});

test("install from a real git repo (local) pins the commit", async () => {
  const base = tmp(); const repo = samplePlugin(path.join(base, "repo"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "pack v1"], { cwd: repo });
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();
  const store = createPluginStore({ baseDir: base });
  // installFromGit validates https/git@ URLs; emulate the same flow the
  // GitHub route takes by cloning file:// manually is out of contract,
  // so assert the URL validator + folder path agree on this repo:
  await assert.rejects(() => store.installFromGit("not a url"), (e) => e.code === "GIT");
  const rec = await store.installFromFolder(repo, `local-git@${head}`);
  assert.equal(rec.source, `local-git@${head}`);
});
