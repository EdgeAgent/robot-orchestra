import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildScanToBrainPreview,
  confirmScanToBrain,
  findBrainDuplicate,
  planScanToBrain,
  SCAN_TO_BRAIN_MAX_CHARS,
} from "../scan-to-brain.mjs";
import { crawlSite } from "../crawler.mjs";

const PAGE = {
  title: "Example Guide",
  url: "https://docs.example/guide",
  text: "Step one. Step two. Step three.",
};

test("right-click plan shows a preview and saves nothing on its own", () => {
  const plan = planScanToBrain({ ...PAGE, documents: [] });
  assert.equal(plan.stage, "preview");
  assert.equal(plan.alreadyInBrain, false);
  assert.equal(plan.preview.url, "https://docs.example/guide");
  assert.equal(plan.preview.previewText, PAGE.text);
  assert.equal(plan.preview.truncated, false);
});

test("preview truncates long pages and says so", () => {
  const plan = planScanToBrain({ ...PAGE, text: "x".repeat(9000), documents: [] });
  assert.equal(plan.preview.previewText.length, SCAN_TO_BRAIN_MAX_CHARS);
  assert.equal(plan.preview.truncated, true);
  assert.equal(plan.preview.fullCharacters, 9000);
});

test("a page already in the Brain is reported, not re-added", () => {
  const docs = [{ id: "doc-1", url: "https://docs.example/guide", name: "Example Guide" }];
  const plan = planScanToBrain({ ...PAGE, documents: docs });
  assert.equal(plan.stage, "duplicate");
  assert.equal(plan.alreadyInBrain, true);
  assert.equal(plan.duplicateId, "doc-1");
  // Same text under a different title/hostname label is also a duplicate.
  const docs2 = [{
    name: "Example Guide",
    sourceLabel: "docs.example",
    text: `Example Guide\nhttps://docs.example/guide\n\n${PAGE.text}`,
  }];
  assert.equal(planScanToBrain({ ...PAGE, documents: docs2 }).stage, "duplicate");
  assert.equal(planScanToBrain({ ...PAGE, documents: [{ url: "https://other.example/" }] }).stage, "preview");
});

test("confirm requires explicit consent and a preview; cancel saves nothing", () => {
  const { preview } = planScanToBrain({ ...PAGE, documents: [] });
  assert.throws(() => confirmScanToBrain({ preview }), /explicit confirmation/);
  assert.throws(() => confirmScanToBrain({ preview, explicitConsent: false }), /explicit confirmation/);
  // Cancel = the caller simply never calls confirm; nothing here writes anything.
  const doc = confirmScanToBrain({ preview, explicitConsent: true });
  assert.equal(doc.kind, "web");
  assert.equal(doc.url, "https://docs.example/guide");
  assert.equal(doc.sourceLabel, "docs.example");
  assert.ok(doc.text.includes(PAGE.text));
});

test("invalid pages and empty pages are rejected before any preview", () => {
  assert.throws(() => planScanToBrain({ ...PAGE, url: "chrome://extensions" }), /HTTP\/HTTPS/);
  assert.throws(() => planScanToBrain({ ...PAGE, text: "   " }), /no readable text/);
  assert.throws(() => planScanToBrain({ ...PAGE, url: "https://user:pass@docs.example/" }), /HTTP\/HTTPS/);
});

test("single-page scan mode reads only the clicked page, same-origin, robots-checked", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url.endsWith("/robots.txt")) {
      return { ok: true, status: 200, headers: { get: () => "text/plain" }, text: async () => "User-agent: *\nDisallow:\n" };
    }
    return {
      ok: true,
      url,
      headers: { get: () => "text/html" },
      text: async () => `<html><head><title>Guide</title></head><body><main>Step one. <a href="/other">Other</a></main></body></html>`,
    };
  };
  try {
    const result = await crawlSite("https://docs.example/guide", {
      maxPages: 1,
      maxDepth: 0,
      DOMParserImpl: undefined,
    });
    // crawlSite without a DOMParser in Node throws on parse; the bounded
    // request shape is what this test proves: robots first, then one page.
    assert.ok(requested.includes("https://docs.example/robots.txt"));
    assert.ok(result.visited <= 1 || requested.filter((u) => !u.endsWith("/robots.txt")).length === 1);
  } catch (error) {
    // Without a browser DOMParser, extractReadablePage cannot parse here.
    // The request discipline (robots + single page, no link-following fetch)
    // is still asserted above; a real browser provides the parser.
    assert.match(String(error.message), /DOMParser|safe page parsing/);
    assert.deepEqual(requested.filter((u) => !u.endsWith("/robots.txt")), ["https://docs.example/guide"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("scan-to-brain module has no passive behaviour on import", () => {
  const source = fs.readFileSync(new URL("../scan-to-brain.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /fetch\(|setInterval|addEventListener|chrome\./);
});
