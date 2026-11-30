// Right-click scan-to-Brain: pure planning logic, no side effects on import.
// Nothing here fetches, crawls, listens, watches browsing, or saves anything.
// A scan only starts from an explicit right-click action, a Brain save only
// happens after the user confirms a preview, and a page already in the Brain
// is reported instead of being duplicated.
//
// The single-page scan itself reuses crawler.mjs: crawlSite() with
// maxPages=1, maxDepth=0 — same-origin only, GET only, robots.txt checked,
// 800 KB per page, 6,000 characters of readable text per page. This module
// only decides preview / duplicate / confirm from that already-scanned text.

export const SCAN_TO_BRAIN_MAX_CHARS = 6000;

export function normalizeBrainPageUrl(raw) {
  try {
    const url = new URL(String(raw || ""));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password)
      return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export function buildScanToBrainPreview({ title, url, text } = {}) {
  const normalizedUrl = normalizeBrainPageUrl(url);
  if (!normalizedUrl) throw new Error("Only regular HTTP/HTTPS pages can be scanned to the Brain.");
  const cleanTitle = String(title || "").replace(/\s+/g, " ").trim().slice(0, 220) || new URL(normalizedUrl).hostname;
  const fullText = String(text || "").replace(/\s+/g, " ").trim();
  if (!fullText) throw new Error("This page has no readable text to preview.");
  const truncated = fullText.length > SCAN_TO_BRAIN_MAX_CHARS;
  const previewText = truncated ? fullText.slice(0, SCAN_TO_BRAIN_MAX_CHARS) : fullText;
  return {
    title: cleanTitle,
    url: normalizedUrl,
    previewText,
    truncated,
    characters: previewText.length,
    fullCharacters: fullText.length,
  };
}

export function findBrainDuplicate(documents, preview) {
  const docs = Array.isArray(documents) ? documents : [];
  const hostname = (() => { try { return new URL(preview.url).hostname; } catch { return ""; } })();
  return (
    docs.find((doc) => doc?.url === preview.url) ||
    docs.find(
      (doc) =>
        doc?.name === preview.title &&
        doc?.sourceLabel === hostname &&
        typeof doc?.text === "string" &&
        doc.text.includes(preview.previewText),
    ) ||
    null
  );
}

// Stage 1 — preview. Pure: returns what the user would see, saves nothing.
export function planScanToBrain({ title, url, text, documents } = {}) {
  const preview = buildScanToBrainPreview({ title, url, text });
  const duplicate = findBrainDuplicate(documents, preview);
  if (duplicate) {
    return {
      stage: "duplicate",
      preview,
      alreadyInBrain: true,
      duplicateId: duplicate.id || null,
      reason: "This page is already in the Brain, so it will not be added again.",
    };
  }
  return { stage: "preview", preview, alreadyInBrain: false, duplicateId: null, reason: null };
}

// Stage 2 — confirm. Only an explicit confirm turns a preview into a document.
// Cancel is simply: never call this function. Nothing is saved on cancel.
export function confirmScanToBrain({ preview, explicitConsent } = {}) {
  if (explicitConsent !== true)
    throw new Error("Confirming a Brain save requires an explicit confirmation.");
  if (!preview?.url || !preview?.previewText)
    throw new Error("A preview is required before a page can be saved to the Brain.");
  const normalizedUrl = normalizeBrainPageUrl(preview.url);
  if (!normalizedUrl) throw new Error("Only regular HTTP/HTTPS pages can be saved to the Brain.");
  const hostname = new URL(normalizedUrl).hostname;
  return {
    name: String(preview.title || hostname).slice(0, 180),
    kind: "web",
    sourceLabel: hostname,
    url: normalizedUrl,
    text: `${preview.title}\n${normalizedUrl}\n\n${preview.previewText}`,
    importedAt: new Date().toISOString(),
  };
}
