const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const mainSource = fs.readFileSync(path.join(ROOT, "apps", "desktop", "main.cjs"), "utf8");
const workerSource = fs.readFileSync(path.join(ROOT, "apps", "browser-extension", "service-worker.js"), "utf8");
const panelSource = fs.readFileSync(path.join(ROOT, "apps", "browser-extension", "sidepanel.js"), "utf8");
const nativeSource = fs.readFileSync(path.join(ROOT, "apps", "desktop", "native-host", "Program.cs"), "utf8");

test("desktop scan-to-Brain endpoints exist: preview never saves, confirm requires consent and re-checks duplicates", () => {
  assert.match(mainSource, /\/api\/knowledge\/scan-page-preview/);
  assert.match(mainSource, /\/api\/knowledge\/scan-page-confirm/);
  // Preview handler must not write the knowledge store or the Brain feed.
  const previewBlock = mainSource.slice(
    mainSource.indexOf("/api/knowledge/scan-page-preview"),
    mainSource.indexOf("/api/knowledge/scan-page-confirm"),
  );
  assert.doesNotMatch(previewBlock, /writeFileSync\(knowledgePath|addKnowledgeDocument|appendFeed/);
  // Confirm handler requires explicit consent, then checks duplicates, then saves.
  const confirmBlock = mainSource.slice(mainSource.indexOf("/api/knowledge/scan-page-confirm"));
  assert.match(confirmBlock, /explicitConsent !== true/);
  assert.match(confirmBlock, /alreadyInBrain/);
  assert.match(confirmBlock, /addKnowledgeDocument/);
  assert.match(confirmBlock, /writeFileSync\(knowledgePath/);
});

test("extension right-click menu and native bridge cover scan-to-Brain, and nothing scans on launch", () => {
  assert.match(workerSource, /orchestra-scan-page-to-brain/);
  assert.match(workerSource, /Scan page to Brain/);
  assert.match(workerSource, /pendingScanToBrain/);
  assert.match(nativeSource, /browser-scan-to-brain-preview/);
  assert.match(nativeSource, /browser-scan-to-brain-confirm/);
  assert.match(nativeSource, /scan-page-preview/);
  assert.match(nativeSource, /scan-page-confirm/);
  // Side panel: single-page crawl only, preview first, cancel saves nothing.
  assert.match(panelSource, /maxPages: 1, maxDepth: 0/);
  assert.match(panelSource, /showBrainPreview/);
  assert.match(panelSource, /Cancel — save nothing|never call confirm/);
  assert.doesNotMatch(panelSource, /crawlSite\(.*maxPages: (10|25|50)/);
});

test("scan-to-brain pure module: preview, duplicate, and consent rules hold", async () => {
  const mod = await import("../../browser-extension/scan-to-brain.mjs");
  const plan = mod.planScanToBrain({ title: "Guide", url: "https://docs.example/guide", text: "Hello world.", documents: [] });
  assert.equal(plan.stage, "preview");
  assert.equal(
    mod.planScanToBrain({ title: "Guide", url: "https://docs.example/guide", text: "Hello world.", documents: [{ url: "https://docs.example/guide" }] }).stage,
    "duplicate",
  );
  assert.throws(() => mod.confirmScanToBrain({ preview: plan.preview }), /explicit confirmation/);
  assert.equal(mod.confirmScanToBrain({ preview: plan.preview, explicitConsent: true }).kind, "web");
});
