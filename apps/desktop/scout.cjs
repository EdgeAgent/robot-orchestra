"use strict";
/**
 * Robot Orchestra — Scout research (V2, P5).
 *
 * Scout is the research agent: given a topic and pages to read, it
 * fetches the pages (bounded), and main.cjs turns the extracts into a
 * written brief that lands in the Brain and the conversation.
 *
 * Bounds and honesty rules:
 *  - Sources are only ever URLs the user named (typed, or spoken in
 *    the "example dot com" form) or passed explicitly. Scout does not
 *    crawl: no link following, no search-engine invention.
 *  - At most MAX_PAGES pages, each at most MAX_BYTES, with a hard
 *    timeout. Redirects are followed by fetch itself, capped by the
 *    byte bound.
 *  - Public web only: loopback, private, and link-local hosts are
 *    refused (the app must never become a probe of the user's own
 *    network), as are URLs carrying credentials.
 *  - A page that fails is reported as failed in the brief's source
 *    list — never silently dropped, never summarized from memory.
 */
const dns = require("node:dns").promises;
const net = require("node:net");

const MAX_PAGES = 5;
const MAX_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 10000;
const MAX_EXTRACT_CHARS = 12000;

/** URLs written plainly in the text (http/https). */
function writtenUrls(text) {
  const found = [];
  const re = /https?:\/\/[^\s<>"')\]]+/gi;
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    found.push(m[0].replace(/[.,;!?]+$/, ""));
  }
  return found;
}

const SPOKEN_TLDS = ["com", "org", "net", "io", "ca", "co", "dev", "ai"];

/**
 * Bare domains with no scheme and no "dot" spoken: STT engines often
 * render "example dot com" as "Example.com" (observed live:
 * "ResearchExample.com"). A word.TLD token from the known TLD list
 * counts as a named source.
 */
function bareDomainUrls(text) {
  const found = [];
  const re = new RegExp(`\\b([a-zA-Z0-9][a-zA-Z0-9\\-]*(?:\\.[a-zA-Z0-9][a-zA-Z0-9\\-]*)*\\.(?:${SPOKEN_TLDS.join("|")}))\\b`, "gi");
  let m;
  while ((m = re.exec(String(text || ""))) !== null) {
    let host = m[1];
    // STT glue repair: "ResearchExample.com" is the recognizer
    // merging the verb into the domain. When the first label carries
    // a lowercase->uppercase hump, the domain starts at the last
    // hump. (A domain spoken on its own arrives unglued and is
    // handled by spokenUrls/writtenUrls instead.)
    const firstLabel = host.split(".")[0];
    const hump = [...firstLabel.matchAll(/[a-z][A-Z]/g)].pop();
    if (hump) host = host.slice(hump.index + 1);
    found.push(`https://${host.toLowerCase()}`);
  }
  return found;
}

/** URLs spoken the way people say them: "example dot com". */
function spokenUrls(text) {
  const found = [];
  const re = new RegExp(`\\b([a-z0-9][a-z0-9\\-]*(?:\\s+(?:dot|\\.)\\s*[a-z0-9\\-]+)*)\\s+(?:dot|\\.)\\s*(${SPOKEN_TLDS.join("|")})\\b`, "gi");
  let m;
  const raw = String(text || "");
  while ((m = re.exec(raw)) !== null) {
    const host = `${m[1].replace(/\s+(?:dot|\.)\s*/gi, ".").replace(/\s+/g, "")}.${m[2]}`.toLowerCase();
    if (host.includes("..")) continue;
    found.push(`https://${host}`);
  }
  return found;
}

/** All source URLs named in a job text, deduped, capped. */
function extractUrls(text) {
  const seen = new Set();
  const hostsSeen = new Set();
  const out = [];
  const push = (u, isBare) => {
    try {
      const parsed = new URL(u);
      // A bare domain that merely restates a host already named with
      // a scheme/path adds nothing — skip it.
      if (isBare && hostsSeen.has(parsed.hostname) && parsed.pathname === "/") return;
      if (!seen.has(parsed.href)) {
        seen.add(parsed.href);
        hostsSeen.add(parsed.hostname);
        out.push(parsed.href);
      }
    } catch { /* not a URL after all */ }
  };
  for (const u of writtenUrls(text)) push(u, false);
  for (const u of spokenUrls(text)) push(u, false);
  for (const u of bareDomainUrls(text)) push(u, true);
  return out.slice(0, MAX_PAGES);
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT shared address space
    // Deliberately NOT refused: 198.18.0.0/15 (benchmarking range).
    // No public site is hosted there on a normal network — but
    // synthetic-DNS environments (some sandboxes and egress fabrics)
    // resolve ordinary public hostnames INTO that range, and
    // refusing it would block every fetch there while buying no
    // protection on a home network, where the range is unrouted.
    return false;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    return v === "::1" || v.startsWith("fe80:") || v.startsWith("fc") || v.startsWith("fd");
  }
  return true; // unparseable: refuse
}

/**
 * SSRF guard: only public http(s) hosts, no credentials, and the
 * host must not resolve to a private/loopback address.
 */
async function assertPublicUrl(rawUrl, lookup = dns.lookup) {
  let url;
  try { url = new URL(String(rawUrl)); } catch { throw new Error("not a valid URL"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("only http(s) pages can be read");
  if (url.username || url.password) throw new Error("URLs with credentials are refused");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("local hosts are refused");
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("private or loopback hosts are refused");
    return url;
  }
  const records = await lookup(host, { all: true }).catch(() => []);
  if (!records.length) throw new Error(`host does not resolve: ${host}`);
  for (const r of records) {
    if (isPrivateIp(r.address)) throw new Error(`host resolves to a private address: ${host}`);
  }
  return url;
}

/** Crude but honest HTML -> readable text + title. */
function htmlToText(html) {
  const raw = String(html || "");
  const titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, " ").trim()) : "";
  const body = raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decodeEntities(body).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return { title, text: text.slice(0, MAX_EXTRACT_CHARS) };
}

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) || 32));
}

/**
 * Fetch one page within the bounds. Never throws: a failure comes
 * back as { ok: false, error } so the brief can cite it honestly.
 */
async function fetchPage(rawUrl, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  try {
    const url = await assertPublicUrl(rawUrl, deps.lookup);
    const res = await fetchImpl(url.href, {
      signal: AbortSignal.timeout(deps.timeoutMs || FETCH_TIMEOUT_MS),
      redirect: "follow",
      headers: { "User-Agent": "RobotOrchestra-Scout/2.0 (local research agent)" },
    });
    if (!res.ok) return { ok: false, url: url.href, error: `HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > (deps.maxBytes || MAX_BYTES)) {
      return { ok: false, url: url.href, error: `page larger than the ${(deps.maxBytes || MAX_BYTES) / 1024}KB read bound` };
    }
    const contentType = String(res.headers?.get?.("content-type") || "");
    const asText = buf.toString("utf8");
    if (contentType.includes("html") || /^\s*</.test(asText)) {
      const { title, text } = htmlToText(asText);
      if (!text) return { ok: false, url: url.href, error: "page had no readable text" };
      return { ok: true, url: url.href, title, text };
    }
    const text = asText.replace(/\s+/g, " ").trim().slice(0, MAX_EXTRACT_CHARS);
    if (!text) return { ok: false, url: url.href, error: "page had no readable text" };
    return { ok: true, url: url.href, title: "", text };
  } catch (err) {
    return { ok: false, url: String(rawUrl), error: String(err.message || err) };
  }
}

/** Fetch all sources (sequentially, bounded). */
async function fetchPages(urls, deps = {}) {
  const pages = [];
  for (const u of (urls || []).slice(0, MAX_PAGES)) {
    pages.push(await fetchPage(u, deps));
  }
  return pages;
}

/**
 * The brief document, formatted for the Brain. The model-written
 * summary is passed in; the source list is mechanical — every page
 * Scout read (or failed to read) is cited, always.
 */
function composeBrief({ topic, summary, pages }) {
  const lines = [
    `Scout research brief`,
    `Topic: ${topic}`,
    `Date: ${new Date().toISOString()}`,
    "",
    summary || "(no summary produced)",
    "",
    "Sources read by Scout:",
  ];
  for (const p of pages || []) {
    lines.push(p.ok ? `- ${p.title ? `${p.title} — ` : ""}${p.url}` : `- FAILED to read ${p.url} (${p.error})`);
  }
  if (!(pages || []).length) lines.push("- (none — no sources were named)");
  return lines.join("\n");
}

module.exports = {
  MAX_PAGES,
  MAX_BYTES,
  extractUrls,
  writtenUrls,
  spokenUrls,
  bareDomainUrls,
  assertPublicUrl,
  isPrivateIp,
  htmlToText,
  fetchPage,
  fetchPages,
  composeBrief,
};
