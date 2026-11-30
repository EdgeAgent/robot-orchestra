"use strict";
/**
 * Robot Orchestra — the real auto-updater (added 2026-11-29).
 *
 * Why this file exists: every version shipped before this one
 * (0.6.0 → 2.0.0) contains NO updater code at all — no
 * electron-updater, no version check, not even an in-app notice.
 * electron-builder emitted latest.yml + .blockmap files as a build
 * by-product, but nothing consumed them and they were never attached
 * to the GitHub releases. Those installs can only be reached by a
 * human downloading a new installer (see the gap audit,
 * ~/workspace/your_files/robot-orchestra-jarvis-gap-audit-2026-11-29.md §5).
 *
 * From this version on:
 *  - electron-builder publishes with the GitHub provider
 *    (package.json build.publish), so each release carries
 *    latest.yml + installers + blockmaps — the feed electron-updater
 *    reads.
 *  - On launch (packaged builds only) the app checks GitHub Releases,
 *    and when a newer version exists the user gets an in-app prompt:
 *    download in the background, restart to apply. Nothing installs
 *    silently without the prompt — same approval discipline as
 *    everything else in this app.
 *
 * The pure logic (version compare + feed check) is testable without
 * Electron or network: inject fetchJson. The electron-updater wiring
 * lazy-requires the package and reports `unavailable` honestly in
 * dev / unpackaged runs instead of pretending to check.
 */
const FEED = Object.freeze({
  provider: "github",
  owner: "EdgeAgent",
  repo: "robot-orchestra",
  apiUrl: "https://api.github.com/repos/EdgeAgent/robot-orchestra/releases/latest",
  releasesUrl: "https://github.com/EdgeAgent/robot-orchestra/releases/latest",
});

function parseVersion(v) {
  const parts = String(v || "").replace(/^v/i, "").split(/[-+]/)[0].split(".");
  const nums = parts.map((p) => {
    const n = parseInt(p, 10);
    return Number.isFinite(n) ? n : 0;
  });
  while (nums.length < 3) nums.push(0);
  return nums;
}

/** 1 if a > b, -1 if a < b, 0 if equal. */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

async function checkFeed({ currentVersion, fetchJson, feedUrl }) {
  const fetchFn = fetchJson || (async (url) => {
    const res = await fetch(url, { headers: { "User-Agent": "Robot-Orchestra-Updater", Accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`update feed answered ${res.status}`);
    return res.json();
  });
  const release = await fetchFn(feedUrl || FEED.apiUrl);
  const latest = String((release && release.tag_name) || "").replace(/^v/i, "");
  if (!latest) throw new Error("update feed carried no version tag");
  const assets = Array.isArray(release.assets) ? release.assets.map((a) => String(a.name || "")) : [];
  return {
    currentVersion: String(currentVersion),
    latestVersion: latest,
    updateAvailable: compareVersions(latest, currentVersion) > 0,
    // The feed only drives electron-updater when latest.yml is attached.
    feedReady: assets.includes("latest.yml"),
    url: String(release.html_url || FEED.releasesUrl),
  };
}

/**
 * Wire electron-updater into a state object the UI can poll.
 * Never throws: dev/unpackaged runs get { state: "unavailable" }.
 */
function createUpdater({ isPackaged, currentVersion, onState }) {
  const status = {
    state: "idle", // idle | checking | available | downloading | downloaded | unavailable | error
    currentVersion: String(currentVersion || ""),
    latestVersion: null,
    error: null,
  };
  const emit = (patch) => {
    Object.assign(status, patch);
    if (typeof onState === "function") onState({ ...status });
  };
  let autoUpdater = null;
  function load() {
    if (autoUpdater) return autoUpdater;
    if (!isPackaged) { emit({ state: "unavailable", error: "Updates run in the installed app, not in a dev checkout." }); return null; }
    try {
      autoUpdater = require("electron-updater").autoUpdater;
    } catch (error) {
      emit({ state: "unavailable", error: `electron-updater is not installed: ${error.message}` });
      return null;
    }
    autoUpdater.autoDownload = false; // prompt first — approval discipline
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on("checking-for-update", () => emit({ state: "checking" }));
    autoUpdater.on("update-available", (info) => emit({ state: "available", latestVersion: String(info && info.version || "") }));
    autoUpdater.on("update-not-available", () => emit({ state: "idle" }));
    autoUpdater.on("download-progress", () => emit({ state: "downloading" }));
    autoUpdater.on("update-downloaded", (info) => emit({ state: "downloaded", latestVersion: String(info && info.version || "") }));
    autoUpdater.on("error", (error) => emit({ state: "error", error: String((error && error.message) || error) }));
    return autoUpdater;
  }
  return {
    status,
    async check() {
      const au = load();
      if (!au) return { ...status };
      try { await au.checkForUpdates(); } catch (error) { emit({ state: "error", error: String((error && error.message) || error) }); }
      return { ...status };
    },
    async download() {
      const au = load();
      if (!au) return { ...status };
      await au.downloadUpdate();
      return { ...status };
    },
    quitAndInstall() {
      const au = load();
      if (au && status.state === "downloaded") { au.quitAndInstall(); return true; }
      return false;
    },
  };
}

module.exports = { FEED, parseVersion, compareVersions, checkFeed, createUpdater };
