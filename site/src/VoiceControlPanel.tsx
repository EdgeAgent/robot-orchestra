import { useEffect, useRef, useState } from "react";
import { RobotHead, type RobotHeadState } from "robot-heads";

/**
 * Robot Orchestra — voice control panel (split-screen control).
 *
 * This is the visible on/off toggle the voice layer was missing.
 * Mic NEVER auto-starts: voice stays off until Kevin taps "Enable voice",
 * and the mic only listens after he taps "Listen". Tapping "Listen" again
 * stops it. Typed commands work as a fallback when no mic / STT server
 * is available, so voice control is testable without Windows hardware.
 *
 * Routes, all loopback-only:
 *  - Electron: window.orchestraDesktop.voiceCommand / voiceWake
 *  - Browser / HTTP: POST /api/voice/command, /api/voice/enable,
 *    GET /api/voice/screens
 * Speak-back: browser speechSynthesis (local) when available; the text
 * reply is always shown on screen, never faked as spoken.
 * Approval gate: risky jobs still pause in voice-wiring.cjs and wait for
 * a voice/text "yes" or "no" — this panel never bypasses that gate.
 */
type Screen = { id: string; job: string; status: string; liveViewUrl?: string | null; lastLog?: string };

export function VoiceControlPanel() {
  const [enabled, setEnabled] = useState(false);
  const [listening, setListening] = useState(false);
  const [command, setCommand] = useState("");
  const [reply, setReply] = useState("");
  const [screens, setScreens] = useState<Screen[]>([]);
  const [wakeWord, setWakeWord] = useState("robot");
  const [wakeSaved, setWakeSaved] = useState("");
  const [error, setError] = useState("");
  // Click-to-listen / click-to-hear state for the head itself.
  // Mirrors apps/desktop/head-click.cjs: voice off until the first head
  // click (that click IS the consent, mic never auto-starts), listening
  // click stops, idle click with an unheard reply replays it, and replay
  // never sends a command or answers an approval.
  const [headState, setHeadState] = useState<RobotHeadState>("idle");
  // Presentation only: the panel starts collapsed so chat stays the
  // primary area. Expanding it changes nothing — same head, buttons,
  // form, screens, and approval gate as before.
  const [hearPending, setHearPending] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const recognitionRef = useRef<InstanceType<NonNullable<Window["SpeechRecognition"]>> | null>(null);

  async function refreshScreens() {
    try {
      const r = await fetch("/api/voice/screens");
      if (r.ok) { const j = await r.json(); setScreens(j.screens || []); }
    } catch { /* dashboard may not be running; screens stay as last known */ }
  }
  useEffect(() => { void refreshScreens(); }, []);
  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch("/api/voice/config");
        if (r.ok) { const j = await r.json(); if (j.wakeWord) setWakeWord(String(j.wakeWord)); }
      } catch { /* keep the default shown */ }
    })();
  }, []);

  async function saveWakeWord() {
    setWakeSaved("");
    try {
      const r = await fetch("/api/voice/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wakeWord }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.wakeWord) { setWakeWord(String(j.wakeWord)); setWakeSaved(`Roboto now listens for “${j.wakeWord}”.`); }
      else setWakeSaved(String(j.error || "That wake word was not accepted."));
    } catch { setWakeSaved("Could not reach the app to save the wake word."); }
  }

  function speak(text: string) {
    setReply(text);
    // Every spoken reply becomes hearable: the next idle head click
    // replays it instead of starting to listen.
    setHearPending(true);
    setHeadState("speaking");
    try {
      const synth = window.speechSynthesis;
      if (synth) { synth.cancel(); synth.speak(new SpeechSynthesisUtterance(text)); }
    } catch { /* text reply is still shown */ }
  }

  async function sendCommand(text: string) {
    const cmd = text.trim();
    if (!cmd) return;
    setError("");
    try {
      const desk = window.orchestraDesktop;
      if (desk?.voiceCommand) {
        desk.voiceCommand(cmd);
        speak(`Sent to the Boss: ${cmd}`);
      } else {
        const r = await fetch("/api/voice/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command: cmd }) });
        const j = await r.json();
        speak(j.prompt || j.error || `Done: ${cmd}`);
      }
      setCommand("");
      await refreshScreens();
    } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
  }

  async function toggleEnabled(next: boolean) {
    setEnabled(next);
    try { await fetch("/api/voice/enable", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: next }) }); } catch { /* Electron IPC path still works */ }
    if (!next) stopListening();
  }

  function stopListening() {
    setListening(false);
    setHeadState("idle");
    try { recognitionRef.current?.stop(); } catch { /* ignore */ }
  }

  function hearAgain() {
    // Click-to-hear: replay the stored reply, never send a command and
    // never answer a pending approval. This is the same rule as
    // head-click.cjs hear().
    if (!reply) { setError("Nothing spoken yet to hear again."); return; }
    setHearPending(false);
    setHeadState("speaking");
    try {
      const synth = window.speechSynthesis;
      if (synth) { synth.cancel(); synth.speak(new SpeechSynthesisUtterance(reply)); }
    } catch { /* reply text is still shown */ }
  }

  function clickHead() {
    // The head IS the primary control. See head-click.cjs for the rules.
    if (listening) { stopListening(); return; }
    if (hearPending && reply) { hearAgain(); return; }
    // First click: enable voice (consent) + start listening.
    const wasEnabled = enabled;
    if (!wasEnabled) { void toggleEnabled(true); }
    toggleListen(true);
  }

  function toggleListen(forceEnabled = false) {
    if (listening) { stopListening(); return; }
    if (!enabled && !forceEnabled) { setError("Enable voice first — mic never auto-starts."); return; }
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) { setError("No browser mic recognition here — type the command instead, it goes through the same approval gate."); return; }
    try {
      const rec = new Ctor();
      rec.continuous = false; rec.interimResults = false;
      rec.onresult = (e: never) => {
        const ev = e as unknown as { results: { transcript: string }[][] };
        const transcript = ev.results?.[0]?.[0]?.transcript || "";
        if (transcript) void sendCommand(transcript);
        stopListening();
      };
      rec.onerror = () => stopListening();
      recognitionRef.current = rec;
      rec.start(); setListening(true); setHeadState("listening");
    } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
  }

  return (
    <section className="voice-control-panel" aria-label="Robot Orchestra voice control">
      <button type="button" className="voice-control-toggle" onClick={() => setPanelOpen((v) => !v)} aria-expanded={panelOpen}>
        <span>Voice control — split-screen</span><small>Click the head to listen · approval gate still applies</small><i>{panelOpen ? "▴" : "▾"}</i>
      </button>
      {panelOpen && (<div className="voice-control-body">
      <h3>Voice control — split-screen</h3>
      <p>Voice is off until you click the head. Mic never auto-starts. Risky jobs still pause for a voice “yes”.</p>
      <div>
        <button
          type="button"
          onClick={clickHead}
          title={listening ? "Click the head to stop listening" : hearPending ? "Click the head to hear the reply again" : "Click the head to start listening"}
          aria-label={listening ? "Click the robot head to stop listening" : hearPending ? "Click the robot head to hear the reply again" : "Click the robot head to start listening"}
          aria-pressed={listening}
        >
          <RobotHead size={72} state={headState} color="#4056a3" trimColor="#93a6c8" interactive={false} />
          <span>{listening ? "Listening — click head to stop" : hearPending ? "Click head to hear again" : "Click head to listen"}</span>
        </button>
        {reply && (
          <button type="button" onClick={hearAgain}>
            Hear reply again
          </button>
        )}
      </div>
      <div>
        <button type="button" onClick={() => void toggleEnabled(!enabled)} aria-pressed={enabled}>
          {enabled ? "Disable voice" : "Enable voice"}
        </button>
        <button type="button" onClick={() => toggleListen()} disabled={!enabled}>
          {listening ? "Stop listening" : "Listen"}
        </button>
      </div>
      <div className="voice-wake-row">
        <label htmlFor="voice-wake-word">Wake word</label>
        <input id="voice-wake-word" value={wakeWord} onChange={(e) => setWakeWord(e.target.value)} placeholder="robot" maxLength={40} />
        <button type="button" onClick={() => void saveWakeWord()}>Save wake word</button>
        <small>Say this word to get Roboto's attention. One to three words, letters and numbers only — saved on this machine and applied immediately.</small>
        {wakeSaved && <small role="status">{wakeSaved}</small>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void sendCommand(command); }}>
        <label htmlFor="voice-command">Say / type a command</label>
        <input id="voice-command" value={command} onChange={(e) => setCommand(e.target.value)} placeholder='Try: "Outreach, draft outreach for London plumbers" or "Take over Agent 1"' />
        <button type="submit" disabled={!enabled}>Send to Boss</button>
      </form>
      {reply && <p role="status">{reply}</p>}
      {error && <p role="alert">{error}</p>}
      <h4>Agent screens</h4>
      {screens.length === 0 ? <p>No agents are running right now.</p> : (
        <ul>
          {screens.map((s) => (
            <li key={s.id}>
              <strong>{s.id}</strong> — {s.status} on {s.job || "no job"}
              {s.liveViewUrl && <> · <a href={s.liveViewUrl} target="_blank" rel="noreferrer">Watch live screen</a></>}
              <button type="button" onClick={() => void sendCommand(`Take over ${s.id}`)}>Take over</button>
              <button type="button" onClick={() => void sendCommand(`Show ${s.id}`)}>Show</button>
              <button type="button" onClick={() => void sendCommand(`Stop ${s.id}`)}>Stop</button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" onClick={() => void refreshScreens()}>Refresh screens</button>
      </div>)}
    </section>
  );
}
