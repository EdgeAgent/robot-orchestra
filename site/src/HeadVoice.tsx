import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

/**
 * HeadVoice (V2, P1) — the floating head's ears and mouth.
 *
 * Push-to-talk and a wake-word loop, both feeding the SAME path:
 * mic audio -> POST /api/voice/utterance -> the app-owned voice
 * server transcribes it (Faster-Whisper) -> one conversation turn in
 * main (conversation, delegation, or the approval gate) -> the reply
 * comes back as text AND as Piper audio, played here while the head
 * shows "speaking".
 *
 * The mic is only ever live while the user has armed it (the wake
 * toggle) or is using push-to-talk — nothing here auto-starts.
 * While the wake loop is armed, new assistant replies that arrive
 * from runs finishing are also spoken (via /api/voice/speak).
 *
 * Head states are reported up through onHeadState so the companion's
 * RobotHead reflects listening / thinking / speaking / working.
 *
 * The head's level feed is wired here too (Jarvis parity, finished
 * 2026-11-30): while recording, an AnalyserNode on the mic stream
 * produces the REAL input level; while a reply plays, an AnalyserNode
 * on the playback element produces the REAL output level. Both go up
 * through onHeadLevel (0..1) into the companion RobotHead's `level`
 * prop — mic level while listening, TTS level while speaking, 0 when
 * neither. Metering is best-effort: if Web Audio is unavailable the
 * voice path still works, the head just keeps its synthetic motion.
 */

type HeadState = "idle" | "thinking" | "searching" | "listening" | "speaking" | "working" | "happy" | "error" | "sleeping";

type UtteranceResult = {
  ok?: boolean;
  transcript?: string;
  reply?: string;
  spoken?: boolean;
  audioBase64?: string | null;
  delegated?: boolean;
  needsApproval?: boolean;
  error?: string;
};

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || "");
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export default function HeadVoice({ onHeadState, onHeadLevel }: {
  onHeadState: (state: HeadState | null) => void;
  onHeadLevel?: (level: number) => void;
}) {
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [locked, setLocked] = useState(false);
  const [pttRecording, setPttRecording] = useState(false);
  const [wakeArmed, setWakeArmed] = useState(false);
  const [capturingCommand, setCapturingCommand] = useState(false);
  const [note, setNote] = useState("");
  const [lastHeard, setLastHeard] = useState("");
  const onHeadLevelRef = useRef(onHeadLevel);
  onHeadLevelRef.current = onHeadLevel;
  const lastLevelRef = useRef(0);
  const playbackCtxRef = useRef<AudioContext | null>(null);

  // Report a level only when it actually moves, so the companion head
  // re-renders at most a handful of times a second while voice is live.
  const reportLevel = useCallback((level: number) => {
    const v = Math.min(1, Math.max(0, Number(level) || 0));
    if (Math.abs(v - lastLevelRef.current) < 0.03 && v !== 0) return;
    lastLevelRef.current = v;
    onHeadLevelRef.current?.(v);
  }, []);

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const pttRef = useRef(false);
  const wakeArmedRef = useRef(false);
  const lastSpokenIdRef = useRef<string>("");

  const setHead = useCallback((state: HeadState | null) => onHeadState(state), [onHeadState]);

  useEffect(() => {
    let live = true;
    const poll = async () => {
      try {
        const status = await api<{ voiceEnabled?: boolean }>("/api/voice/status");
        if (live) setVoiceEnabled(Boolean(status.voiceEnabled));
        const license = await api<{ unlocked?: boolean }>("/api/license");
        if (live) setLocked(license.unlocked !== true);
      } catch { /* next tick */ }
    };
    void poll();
    const id = window.setInterval(poll, 2500);
    return () => { live = false; window.clearInterval(id); };
  }, []);

  const playAudio = useCallback((base64: string) => new Promise<void>((resolve) => {
    try {
      const audio = new Audio(`data:audio/wav;base64,${base64}`);
      setHead("speaking");
      // Wire the real output level: route playback through an analyser
      // and sample it while it plays. Best-effort — any Web Audio
      // failure falls back to plain playback with no meter.
      let meter: number | null = null;
      try {
        if (!playbackCtxRef.current) playbackCtxRef.current = new AudioContext();
        const ctx = playbackCtxRef.current;
        void ctx.resume().catch(() => undefined);
        const source = ctx.createMediaElementSource(audio);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        const data = new Uint8Array(analyser.fftSize);
        let smoothed = 0;
        meter = window.setInterval(() => {
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (const v of data) { const d = (v - 128) / 128; sum += d * d; }
          const rms = Math.sqrt(sum / data.length);
          smoothed = Math.max(rms * 2.4, smoothed * 0.55);
          reportLevel(smoothed);
        }, 90);
      } catch { meter = null; }
      const done = () => {
        if (meter) window.clearInterval(meter);
        reportLevel(0);
        resolve();
      };
      audio.onended = done;
      audio.onerror = done;
      void audio.play().catch(done);
    } catch { resolve(); }
  }), [setHead, reportLevel]);

  const getStream = useCallback(async () => {
    if (streamRef.current) return streamRef.current;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    streamRef.current = stream;
    return stream;
  }, []);

  const recordOnce = useCallback((maxMs: number, stopOnSilence = false) => new Promise<Blob | null>(async (resolve) => {
    try {
      const stream = await getStream();
      const recorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
      recorderRef.current = recorder;
      chunksRef.current = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      // The mic analyser runs on EVERY recording now, not just the
      // silence-stopped ones: it is the head's real input level feed.
      // Metering failure never blocks recording — levels just stay 0.
      let audioCtx: AudioContext | null = null;
      let meter: number | null = null;
      let lastLoud = Date.now();
      const startedAt = Date.now();
      try {
        audioCtx = new AudioContext();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        let smoothed = 0;
        meter = window.setInterval(() => {
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
          if (peak > 6) lastLoud = Date.now();
          smoothed = Math.max(peak / 96, smoothed * 0.55);
          reportLevel(smoothed);
          if (stopOnSilence && Date.now() - startedAt > 400 && Date.now() - lastLoud > 1500 && recorder.state === "recording") recorder.stop();
        }, 100);
      } catch { audioCtx = null; meter = null; }
      const hardStop = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, maxMs);
      recorder.onstop = () => {
        window.clearTimeout(hardStop);
        if (meter) window.clearInterval(meter);
        reportLevel(0);
        void audioCtx?.close().catch(() => undefined);
        resolve(chunksRef.current.length ? new Blob(chunksRef.current, { type: "audio/webm" }) : null);
      };
      recorder.start(250);
    } catch {
      resolve(null);
    }
  }), [getStream, reportLevel]);

  const sendUtterance = useCallback(async (blob: Blob) => {
    setHead("thinking");
    setNote("Heard you — thinking…");
    try {
      const audioBase64 = await blobToBase64(blob);
      const result = await api<UtteranceResult>("/api/voice/utterance", {
        method: "POST",
        body: JSON.stringify({ audioBase64, mimeType: "audio/webm" }),
      });
      if (result.transcript) setLastHeard(result.transcript);
      if (result.audioBase64) await playAudio(result.audioBase64);
      if (result.delegated) { setHead("working"); window.setTimeout(() => setHead(null), 6000); }
      else if (result.needsApproval) { setHead("thinking"); window.setTimeout(() => setHead(null), 6000); }
      else setHead(null);
      setNote(result.reply ? "" : (result.error || ""));
      return result;
    } catch (err) {
      setHead("error");
      setNote(err instanceof Error ? err.message : "The voice path failed.");
      window.setTimeout(() => setHead(null), 3000);
      return null;
    }
  }, [playAudio, setHead]);

  const togglePtt = useCallback(async () => {
    if (pttRef.current) {
      recorderRef.current?.stop();
      return;
    }
    if (wakeArmedRef.current) return;
    pttRef.current = true;
    setPttRecording(true);
    setHead("listening");
    setNote("Listening — tap again when you're done.");
    const blob = await recordOnce(30000);
    pttRef.current = false;
    setPttRecording(false);
    if (blob) await sendUtterance(blob);
    else { setHead(null); setNote("No audio captured — check the microphone."); }
  }, [recordOnce, sendUtterance, setHead]);

  // Wake loop: transcribe short chunks until the wake word lands,
  // then capture the command (silence-stopped) and send it as one
  // utterance. Runs until disarmed.
  useEffect(() => {
    if (!wakeArmed) return;
    let cancelled = false;
    const loop = async () => {
      while (!cancelled && wakeArmedRef.current) {
        const chunk = await recordOnce(3000);
        if (cancelled || !wakeArmedRef.current) break;
        if (!chunk) { await new Promise((r) => setTimeout(r, 600)); continue; }
        try {
          const audioBase64 = await blobToBase64(chunk);
          const heard = await api<{ text: string }>("/api/voice/transcribe", {
            method: "POST",
            body: JSON.stringify({ audioBase64, mimeType: "audio/webm" }),
          });
          if (!heard.text?.trim()) continue;
          const wake = await api<{ woke: boolean }>("/api/voice/wake", {
            method: "POST",
            body: JSON.stringify({ transcript: heard.text }),
          });
          if (!wake.woke) continue;
          setCapturingCommand(true);
          setHead("listening");
          setNote("I'm listening — what's the job?");
          const command = await recordOnce(15000, true);
          setCapturingCommand(false);
          if (command) await sendUtterance(command);
          if (!cancelled && wakeArmedRef.current) setHead("listening");
        } catch {
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    };
    void loop();
    return () => { cancelled = true; };
  }, [wakeArmed, recordOnce, sendUtterance, setHead]);

  // While armed, speak new assistant replies (e.g. a run finishing).
  useEffect(() => {
    if (!wakeArmed) return;
    let live = true;
    const id = window.setInterval(async () => {
      try {
        const data = await api<{ messages: Array<{ id: string; role: string; text: string }> }>("/api/companion/messages");
        const messages = data.messages || [];
        if (!lastSpokenIdRef.current && messages.length) {
          lastSpokenIdRef.current = messages[messages.length - 1].id;
          return;
        }
        for (const m of messages) {
          if (m.role === "assistant" && m.id > lastSpokenIdRef.current) {
            lastSpokenIdRef.current = m.id;
            const spoken = await api<{ spoken: boolean; audioBase64?: string | null }>("/api/voice/speak", {
              method: "POST",
              body: JSON.stringify({ text: m.text.slice(0, 500) }),
            });
            if (live && spoken.audioBase64) await playAudio(spoken.audioBase64);
          }
        }
      } catch { /* next tick */ }
    }, 3000);
    return () => { live = false; window.clearInterval(id); };
  }, [wakeArmed, playAudio]);

  const toggleWake = useCallback(() => {
    if (wakeArmedRef.current) {
      wakeArmedRef.current = false;
      setWakeArmed(false);
      setCapturingCommand(false);
      recorderRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setHead(null);
      setNote("");
    } else if (!pttRef.current) {
      lastSpokenIdRef.current = "";
      wakeArmedRef.current = true;
      setWakeArmed(true);
      setHead("listening");
      setNote("Wake word armed — say “Robot…”");
    }
  }, [setHead]);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  if (!voiceEnabled) return null;

  // Talking with Roboto is a V2 feature: visible, priced, locked —
  // never hidden. (Typed voice commands from 0.7.x are unaffected.)
  if (locked) {
    return (
      <section className="head-voice" aria-label="Talk to Roboto (V2)">
        <p className="head-voice-note">
          🎙 Talking with Roboto is part of V2 — one-time $8.99. Pay at{" "}
          <a href="https://paypal.me/edgeagent/8.99" target="_blank" rel="noreferrer">paypal.me/edgeagent/8.99</a>,
          get your key by email, and unlock it under Connections → License in the dashboard.
        </p>
      </section>
    );
  }

  const recording = pttRecording || capturingCommand;
  return (
    <section className="head-voice" aria-label="Talk to Roboto">
      <button type="button" className={`head-voice-ptt${recording ? " recording" : ""}`} onClick={() => void togglePtt()}>
        {recording ? "■ Stop & send" : "🎙 Talk to Roboto"}
      </button>
      <button type="button" className={`head-voice-wake${wakeArmed ? " armed" : ""}`} onClick={toggleWake} aria-pressed={wakeArmed}>
        {wakeArmed ? "Wake word: ON" : "Wake word: OFF"}
      </button>
      {(note || lastHeard) && (
        <p className="head-voice-note">
          {note}
          {lastHeard ? <span className="head-voice-heard"> Heard: “{lastHeard}”</span> : null}
        </p>
      )}
    </section>
  );
}
