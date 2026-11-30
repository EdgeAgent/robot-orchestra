const HOST = "ai.robotheads.orchestra";
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "orchestra-scan-site",
      title: "Scan this site with Robot Orchestra…",
      contexts: ["page"],
    });
    // Single-page scan-to-Brain: right-click → side panel → bounded
    // single-page scan → preview → explicit confirm. Nothing is scanned
    // or saved until the user clicks this, then confirms the preview.
    chrome.contextMenus.create({
      id: "orchestra-scan-page-to-brain",
      title: "Scan page to Brain…",
      contexts: ["page"],
    });
  });
  if (chrome.sidePanel?.setPanelBehavior) {
    void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id || !/^https?:/i.test(tab.url || "")) return;
  if (info.menuItemId === "orchestra-scan-site") {
    void chrome.storage.session.set({
      pendingScan: { tabId: tab.id, url: tab.url, title: tab.title || "" },
    }).then(() => chrome.sidePanel.open({ tabId: tab.id }));
    return;
  }
  if (info.menuItemId === "orchestra-scan-page-to-brain") {
    void chrome.storage.session.set({
      pendingScanToBrain: { tabId: tab.id, url: tab.url, title: tab.title || "" },
    }).then(() => chrome.sidePanel.open({ tabId: tab.id }));
  }
});
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (
    !["browser-ping", "browser-context", "copilot-task"].includes(message?.type)
  )
    return;
  chrome.runtime.sendNativeMessage(HOST, message, (response) => {
    const error = chrome.runtime.lastError;
    sendResponse(
      error
        ? { ok: false, error: error.message }
        : response || { ok: false, error: "Desktop app did not respond." },
    );
  });
  return true;
});
