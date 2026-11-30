"use strict";
// V2 (P5): Scout research bounds — URL extraction (written + spoken
// forms), the SSRF guard, HTML text extraction, and the brief's
// mechanical source list.
const assert = require("node:assert/strict");
const test = require("node:test");
const {
  extractUrls,
  assertPublicUrl,
  isPrivateIp,
  htmlToText,
  fetchPage,
  composeBrief,
} = require("../scout.cjs");

test("extractUrls finds written URLs and caps the list", () => {
  const urls = extractUrls("read https://example.com/a and http://foo.org/b, plus https://x.io.");
  assert.deepEqual(urls, ["https://example.com/a", "http://foo.org/b", "https://x.io/"]);
});

test("extractUrls understands spoken 'dot com' URLs", () => {
  const urls = extractUrls("robot, scout, research example dot com for me");
  assert.deepEqual(urls, ["https://example.com/"]);
});

test("extractUrls returns nothing for a topic with no sources", () => {
  assert.deepEqual(extractUrls("research plumbers in London Ontario"), []);
});

test("extractUrls catches the bare-domain form STT produces", () => {
  // Observed live from the app's own STT leg, 2026-11-15.
  assert.deepEqual(extractUrls("Robot, Scout, ResearchExample.com"), ["https://example.com/"]);
  assert.deepEqual(extractUrls("check the docs at platform.openai.com please"), ["https://platform.openai.com/"]);
});

test("isPrivateIp covers loopback, RFC1918, and link-local", () => {
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("10.1.2.3"), true);
  assert.equal(isPrivateIp("172.16.0.5"), true);
  assert.equal(isPrivateIp("172.32.0.5"), false);
  assert.equal(isPrivateIp("192.168.1.1"), true);
  assert.equal(isPrivateIp("169.254.1.1"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("::1"), true);
});

test("assertPublicUrl refuses local and credentialed URLs", async () => {
  await assert.rejects(() => assertPublicUrl("http://127.0.0.1:4178/api"), /refused/);
  await assert.rejects(() => assertPublicUrl("http://localhost:8766/health"), /refused/);
  await assert.rejects(() => assertPublicUrl("https://user:pass@example.com/"), /credentials/);
  await assert.rejects(() => assertPublicUrl("file:///etc/passwd"), /http/);
  const ok = await assertPublicUrl("https://example.com/page", async () => [{ address: "93.184.216.34" }]);
  assert.equal(ok.hostname, "example.com");
  await assert.rejects(
    () => assertPublicUrl("https://sneaky.example.com/", async () => [{ address: "192.168.0.9" }]),
    /private address/,
  );
});

test("htmlToText strips markup and keeps the title", () => {
  const { title, text } = htmlToText("<html><head><title>Hi &amp; Bye</title><style>x{}</style></head><body><h1>Head</h1><p>One&nbsp;two</p><script>evil()</script></body></html>");
  assert.equal(title, "Hi & Bye");
  assert.match(text, /Head/);
  assert.match(text, /One two/);
  assert.doesNotMatch(text, /evil/);
});

test("fetchPage returns text for a good page and an honest failure for a bad one", async () => {
  const lookup = async () => [{ address: "93.184.216.34" }];
  const good = await fetchPage("https://example.com/", {
    lookup,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/html" },
      arrayBuffer: async () => new TextEncoder().encode("<title>T</title><p>Body text</p>").buffer,
    }),
  });
  assert.equal(good.ok, true);
  assert.match(good.text, /Body text/);
  const bad = await fetchPage("https://example.com/missing", {
    lookup,
    fetchImpl: async () => ({ ok: false, status: 404, headers: { get: () => "text/html" }, arrayBuffer: async () => new ArrayBuffer(0) }),
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /404/);
});

test("composeBrief always cites sources, including failures", () => {
  const brief = composeBrief({
    topic: "plumbers",
    summary: "Two firms found.",
    pages: [
      { ok: true, url: "https://a.example.com", title: "A" },
      { ok: false, url: "https://b.example.com", error: "HTTP 404" },
    ],
  });
  assert.match(brief, /A — https:\/\/a\.example\.com/);
  assert.match(brief, /FAILED to read https:\/\/b\.example\.com \(HTTP 404\)/);
});
