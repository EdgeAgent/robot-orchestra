"use strict";
/**
 * Robot Orchestra — first-run voice dependency check, v1.
 *
 * Purpose: on first launch with voice enabled, tell the user EXACTLY
 * what is missing, in plain language, instead of letting voice fail
 * silently or pretending it works.
 *
 * Checks (all injectable, so tests never need a mic, WSL, or network):
 *  - voice server on http://127.0.0.1:8766 (Moonshine/Faster-Whisper + Piper; HF realtime keeps 8765)
 *  - WSL2 sandbox host (wsl --status) — needed for agent screens, NOT for voice itself
 *  - mic permission — reported by the app, never probed from here
 *
 * Fallback rule, in order:
 *  1. Voice server up -> voice control works.
 *  2. Voice server down, HF live-voice panel available -> Talk-button fallback,
 *     voice control stays OFF, no silent degradation.
 *  3. Neither -> voice stays OFF, missing list is shown, nothing is faked.
 * Nothing here auto-installs, auto-starts a mic, or touches the main desktop.
 */
function checkVoiceDeps(deps) {
  const d = deps || {};
  const missing = [];
  const voiceServerUp = d.voiceServerUp === true;
  const wslUp = d.wslUp === true;
  const micAvailable = d.micAvailable !== false; // default: unknown, not a blocker here
  const hfFallbackAvailable = d.hfFallbackAvailable === true;

  if (!voiceServerUp) {
    missing.push({
      id: "voice-server",
      what: "Voice server is not running on http://127.0.0.1:8766",
      fix: "In WSL2, start Moonshine (or Faster-Whisper) for speech-to-text and Piper for speech output, then retry. See apps/desktop/scripts/setup-wsl2-sandbox.ps1 for the host setup.",
    });
  }
  if (!wslUp) {
    missing.push({
      id: "wsl2-sandbox",
      what: "WSL2 sandbox host is not ready (agent screens need it)",
      fix: "Run apps/desktop/scripts/setup-wsl2-sandbox.ps1 as Administrator, then retry. Voice itself does not need WSL2 — only agent screens do.",
    });
  }
  if (!micAvailable) {
    missing.push({
      id: "mic",
      what: "Microphone permission is not granted to this app",
      fix: "Allow microphone access for Robot Orchestra in Windows Settings > Privacy > Microphone, then retry. The mic is never auto-started.",
    });
  }

  const voiceReady = voiceServerUp && micAvailable;
  const fallback = !voiceReady && hfFallbackAvailable ? "hf-talk-button" : null;
  return {
    ready: voiceReady && wslUp,
    voiceReady,
    sandboxReady: wslUp,
    fallback,
    missing,
    summary: missing.length === 0
      ? "Voice + sandbox ready."
      : "Voice is OFF until the missing items above are fixed. Nothing was faked.",
  };
}

module.exports = { checkVoiceDeps };
