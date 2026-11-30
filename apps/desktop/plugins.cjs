"use strict";
/**
 * Robot Orchestra 0.7.1 — plugins (Phase 1: data packs).
 *
 * Kevin's ask: "a place where you could put a repo from GitHub and
 * it installs it." This module is that installer, Phase 1 scope:
 *
 *  - A plugin is a folder (or a git repo) with
 *    `robot-orchestra.plugin.json` at its root. NO manifest, NO
 *    install — full stop.
 *  - Phase 1 installs DATA ONLY: skills packs, Scores packs, agent
 *    templates, Council personas. If the package carries executable
 *    code (.js/.cjs/.mjs/.py/.sh/.bat/.ps1/.exe/.com/.scr outside
 *    the manifest), it is a Tier 2 code plugin and 0.7.1 REFUSES it
 *    with a plain reason — code plugins arrive in 0.8 behind the
 *    full Tier 2 gate.
 *  - Permissions are declared in the manifest and validated:
 *    desktop must be "none" (plugins NEVER get desktop control),
 *    files may be at most "sandbox", network "internet" must list
 *    its hosts. Anything else is refused.
 *  - Installs are journaled (installs.jsonl: source, commit when
 *    known, manifest hash, permissions, registrations) — a receipt,
 *    like every run. Scores a plugin carries are registered into
 *    the Score store and recorded, so uninstall removes exactly
 *    what the plugin added and nothing else.
 *  - Git installs clone into quarantine, pin the HEAD commit on
 *    the record, and never auto-update: an update is a new install.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { slugFor, createScoreStore } = require("./scores.cjs");

const MANIFEST = "robot-orchestra.plugin.json";
const CODE_EXTS = new Set([".js", ".cjs", ".mjs", ".py", ".sh", ".bat", ".ps1", ".exe", ".com", ".scr", ".dll"]);
const KINDS = new Set(["skills", "scores", "agents", "personas"]);

function fail(code, message) { const e = new Error(message); e.code = code; return e; }

function walkFiles(dir, base) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, base));
    else out.push(path.relative(base, full));
  }
  return out;
}

function validateManifest(m) {
  if (!m || typeof m !== "object") throw fail("MANIFEST", "Manifest is not a JSON object.");
  if (!m.id || !/^[a-z0-9][a-z0-9-]*$/.test(m.id)) throw fail("MANIFEST", "Manifest needs an id (lowercase letters, numbers, dashes).");
  if (!m.name || typeof m.name !== "string") throw fail("MANIFEST", "Manifest needs a name.");
  if (!m.version || typeof m.version !== "string") throw fail("MANIFEST", "Manifest needs a version.");
  const kinds = Array.isArray(m.kinds) ? m.kinds : [];
  if (!kinds.length || kinds.some((k) => !KINDS.has(k))) throw fail("MANIFEST", `Manifest kinds must be a non-empty subset of: ${[...KINDS].join(", ")}.`);
  const perms = m.permissions || {};
  if (perms.desktop !== undefined && perms.desktop !== "none") throw fail("PERMISSION", "Plugins never get desktop-control permissions.");
  if (perms.files !== undefined && !["none", "sandbox"].includes(perms.files)) throw fail("PERMISSION", "Phase 1 plugins may request at most files: sandbox.");
  if (perms.network === "internet" && (!Array.isArray(perms.hosts) || !perms.hosts.length)) throw fail("PERMISSION", "network: internet must list its hosts in the manifest.");
  if (perms.network !== undefined && !["none", "loopback", "internet"].includes(perms.network)) throw fail("PERMISSION", "network must be none, loopback or internet.");
  return { id: m.id, name: m.name, version: m.version, author: m.author || "", kinds, permissions: { files: perms.files || "none", network: perms.network || "none", hosts: perms.hosts || [], models: perms.models || "none", desktop: "none" } };
}

function createPluginStore(options) {
  const opts = options || {};
  if (!opts.baseDir) throw new Error("plugins store needs a baseDir");
  const root = path.join(path.resolve(opts.baseDir), "plugins");
  const installedDir = path.join(root, "installed");
  const journalPath = path.join(root, "installs.jsonl");
  const scores = createScoreStore({ baseDir: opts.baseDir });

  function journal(entry) {
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(journalPath, JSON.stringify({ t: new Date().toISOString(), ...entry }) + "\n");
  }

  function recordPath(id) { return path.join(installedDir, slugFor(id), "install-record.json"); }

  function list() {
    if (!fs.existsSync(installedDir)) return [];
    return fs.readdirSync(installedDir)
      .map((d) => { try { return JSON.parse(fs.readFileSync(recordPath(d), "utf8")); } catch { return null; } })
      .filter(Boolean);
  }

  /** Inspect a source folder WITHOUT installing: manifest + tier. */
  function inspect(sourceDir) {
    const dir = path.resolve(sourceDir);
    const manifestFile = path.join(dir, MANIFEST);
    if (!fs.existsSync(manifestFile)) throw fail("MANIFEST", "No robot-orchestra.plugin.json in this package — nothing installs without a manifest.");
    const raw = fs.readFileSync(manifestFile, "utf8");
    const manifest = validateManifest(JSON.parse(raw));
    const files = walkFiles(dir, dir);
    const codeFiles = files.filter((f) => CODE_EXTS.has(path.extname(f).toLowerCase()));
    return { manifest, files, codeFiles, tier: codeFiles.length ? 2 : 1, manifestHash: crypto.createHash("sha256").update(raw).digest("hex") };
  }

  async function installFromFolder(sourceDir, sourceLabel) {
    const dir = path.resolve(sourceDir);
    const { manifest, codeFiles, tier, manifestHash } = inspect(dir);
    if (tier === 2) throw fail("TIER2", `This package carries executable code (${codeFiles.slice(0, 3).join(", ")}${codeFiles.length > 3 ? "…" : ""}). Code plugins are Tier 2 and arrive in 0.8 — 0.7.1 installs data packs only.`);
    const dest = path.join(installedDir, slugFor(manifest.id));
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(dir)) {
      if (entry === ".git") continue;
      fs.cpSync(path.join(dir, entry), path.join(dest, entry), { recursive: true });
    }
    // Register contents. Scores land in the Score store; skills,
    // agent templates and personas are registered as named JSON the
    // app reads from the plugin's installed folder.
    const registrations = { scores: [], skills: [], agents: [], personas: [] };
    const regDir = (sub) => path.join(dest, sub);
    if (manifest.kinds.includes("scores") && fs.existsSync(regDir("scores"))) {
      for (const f of fs.readdirSync(regDir("scores")).filter((x) => x.endsWith(".json"))) {
        const s = JSON.parse(fs.readFileSync(path.join(regDir("scores"), f), "utf8"));
        if (!s.plan || !s.name) throw fail("CONTENT", `Score file ${f} is not a valid Score (needs name + plan).`);
        scores.save(s.plan, { name: s.name, schedule: s.schedule || "" });
        registrations.scores.push(s.name);
      }
    }
    for (const kind of ["skills", "agents", "personas"]) {
      if (manifest.kinds.includes(kind) && fs.existsSync(regDir(kind))) {
        registrations[kind] = fs.readdirSync(regDir(kind)).filter((x) => x.endsWith(".json")).map((x) => x.replace(/\.json$/, ""));
      }
    }
    const record = { id: manifest.id, name: manifest.name, version: manifest.version, author: manifest.author, kinds: manifest.kinds, permissions: manifest.permissions, tier, manifestHash, source: sourceLabel || dir, installedAt: new Date().toISOString(), registrations };
    fs.writeFileSync(recordPath(manifest.id), JSON.stringify(record, null, 2));
    journal({ type: "install", id: manifest.id, version: manifest.version, source: record.source, manifestHash, registrations });
    return record;
  }

  function git(args, cwd) {
    return new Promise((resolve, reject) => execFile("git", args, { cwd, timeout: 120000 }, (err, stdout) => err ? reject(fail("GIT", `git ${args[0]} failed: ${String(err.message).slice(0, 200)}`)) : resolve(String(stdout).trim())));
  }

  /** Install from a git URL (GitHub link) — clone to quarantine, pin HEAD. */
  async function installFromGit(url) {
    if (!/^https:\/\/[\w.-]+\/[\w./-]+$/.test(url) && !/^git@/.test(url)) throw fail("GIT", "That does not look like a git repo URL.");
    const quarantine = path.join(root, "quarantine", slugFor(url.replace(/[^a-z0-9]+/gi, "-").slice(-40)));
    fs.rmSync(quarantine, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(quarantine), { recursive: true });
    await git(["clone", "--quiet", url, quarantine]);
    const commit = await git(["rev-parse", "HEAD"], quarantine);
    const record = await installFromFolder(quarantine, `${url}@${commit}`);
    record.commit = commit;
    fs.writeFileSync(recordPath(record.id), JSON.stringify(record, null, 2));
    fs.rmSync(quarantine, { recursive: true, force: true });
    return record;
  }

  function remove(id) {
    const rec = list().find((r) => r.id === id);
    if (!rec) return false;
    for (const name of rec.registrations.scores || []) scores.remove(name);
    fs.rmSync(path.join(installedDir, slugFor(id)), { recursive: true, force: true });
    journal({ type: "remove", id, version: rec.version });
    return true;
  }

  return { inspect, installFromFolder, installFromGit, list, remove, validateManifest, root };
}

module.exports = { createPluginStore, validateManifest, MANIFEST };
