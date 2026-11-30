"use strict";
/**
 * Robot Orchestra — voice control layer, v1.
 *
 * This is the missing layer Kevin asked for, built on top of what already
 * exists: the floating RobotHead, the Brain, direct Ollama, and Hermes /
 * OpenRouter delegation. It does NOT replace the Hugging Face live-voice
 * panel — that stays as the manual Talk-button fallback until this layer
 * passes its tests.
 *
 * Design rules, from the reference pack:
 *  - Voice controls EVERYTHING. Screens are for watching, voice is for
 *    controlling. If a feature cannot be done by talking to the head, it
 *    is not done.
 *  - Main chat head = main agent (Boss). It delegates, it does not just chat.
 *  - The Orchestra app = its own desktop environment. Agents open browsers
 *    and apps inside their own sandbox desktops, not on the main Windows
 *    desktop.
 *  - Mouth movement is amplitude bobbing, NOT phoneme lip-sync. The head
 *    state `speaking` + a moving mouth is explicitly good enough.
 *  - Approvals are immutable: send / ship / pay / delete / touch a main
 *    account always pause and ask, by voice, exact action named. No learned
 *    rule, no agent, no model can skip that gate.
 *  - No keys, passwords, or wallet data are ever spoken, logged, or stored
 *    by this module. STT / TTS endpoints default to loopback only.
 *
 * This module is pure logic on purpose: no Electron, no mic, no network.
 * The Electron main process wires it to a mic (Moonshine / Faster-Whisper),
 * a TTS voice (Piper), and the RobotHead state. That keeps it testable with
 * plain `node --test`, which is how it is tested in test/voice-control.test.cjs.
 */

const DEFAULT_CONFIG = Object.freeze({
  // Any word Kevin wants. Change this one line, no rebuild, no retraining
  // for the transcription-trigger method (see containsWakeWord).
  wakeWord: "robot",
  // Placeholder for both. "openrouter" = Hermes delegation, free models.
  // "ollama" = direct local inference. Swap in config, nothing else changes.
  modelGateway: "openrouter",
  // Agent names are config, not hard-coded. Role names route cleaner than
  // numbers once there are more than three screens, but numbers work too.
  agents: Object.freeze([
    // Role names first, numbers as aliases. "Outreach, do it" and
    // "Agent 1, do it" route to the same screen, role name wins in speech.
    // Voice screen roles. These are job roles, NOT the Hermes specialist
    // team (Scout / Builder / Reviewer). Mapping: Outreach and Research
    // screens are Scout-led work, Builder is Builder work, and Reviewer is
    // not a voice screen -- Reviewer is the approval gate that runs before
    // any ship. "scout" is accepted as an alias for the Research screen.
    Object.freeze({ id: "agent-1", names: ["outreach", "agent 1", "agent one"] }),
    Object.freeze({ id: "agent-2", names: ["research", "scout", "agent 2", "agent two"] }),
    Object.freeze({ id: "agent-3", names: ["builder", "agent 3", "agent three"] }),
  ]),
  // Local-only voice endpoints. Never point these at a remote wss:// you
  // do not trust, and never start the mic on launch.
  // Moonshine/Piper voice server, moved to 8766 so it never collides
  // with the Hugging Face realtime panel on ws://127.0.0.1:8765/v1/realtime.
  sttEndpoint: "http://127.0.0.1:8766/stt",
  ttsEndpoint: "http://127.0.0.1:8766/tts",
  voiceEnabled: false,
});

const RISKY_VERBS = [
  "send",
  "ship",
  "publish",
  "pay",
  "delete",
  "remove",
  "buy",
  "charge",
  "transfer",
];

function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function configWith(overrides) {
  const next = { ...DEFAULT_CONFIG, ...(overrides || {}) };
  if (overrides && overrides.agents) next.agents = overrides.agents;
  return next;
}

/**
 * Instant any-word wake detection, no training.
 * Run a tiny STT continuously and trigger when the transcript contains the
 * configured wake word. Trade-off: slightly more CPU than a trained
 * openWakeWord model, but any word works immediately, no samples needed.
 * The trained-model path (openWakeWord) is the later, lower-CPU option.
 */
/**
 * Validate a user-chosen wake word (Settings → Voice). One to three
 * words, letters/numbers/spaces/hyphens, max 40 chars — anything the
 * transcription trigger can reliably match. Returns the cleaned word
 * or null when invalid.
 */
function validateWakeWord(value) {
  const word = String(value || "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!word || word.length > 40) return null;
  if (!/^[a-z0-9][a-z0-9 -]*[a-z0-9]$|^[a-z0-9]$/.test(word)) return null;
  if (word.split(" ").length > 3) return null;
  return word;
}

function containsWakeWord(transcript, wakeWord) {
  const haystack = normalizeText(transcript);
  const needle = normalizeText(wakeWord || DEFAULT_CONFIG.wakeWord);
  if (!haystack || !needle) return false;
  return haystack.split(" ").join(" ").includes(needle);
}

/**
 * Strip a leading wake-word greeting ("Robot, …" / "hey roboto — …")
 * from a spoken command's job text. The wake word wakes Roboto; it is
 * not part of the job. Only a wake phrase at the very start is removed
 * — a wake word used mid-sentence as a real word stays.
 */
function stripWakeGreeting(rawJob, wakeWord) {
  const wake = normalizeText(wakeWord || DEFAULT_CONFIG.wakeWord);
  const job = String(rawJob || "");
  if (!wake) return job;
  const esc = wake
    .split(" ")
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\s,.:;\\-]+");
  return job
    .replace(new RegExp(`^\\s*${esc}(?=[\\s,.:;\\-]|$)`, "i"), "")
    .replace(/^[\s,.:;\-]+/, "")
    .trim();
}

/**
 * Route a spoken command to an agent, or to the Boss.
 * Name-first = direct. No name = Boss picks by job keyword.
 * Returns { agentId, job, raw } where agentId is "boss" when unnamed.
 */
function routeCommand(command, config) {
  const cfg = configWith(config);
  const raw = String(command || "");
  const text = normalizeText(raw);
  // Name anywhere in the sentence, not just at the start. Polite fillers
  // ("please", "can you", "hey") are stripped for matching only; the
  // original job text is kept for the approval prompt.
  const stripped = text.replace(/^(please|hey|ok|okay|can you|could you)\s+/, "");
  for (const agent of cfg.agents) {
    // When two of an agent's names both appear ("Scout, research …"),
    // the one spoken FIRST is the address; the later one is job content
    // and stays in the job text.
    let best = null;
    for (const name of agent.names) {
      const needle = normalizeText(name);
      const re = new RegExp(`\\b${needle.replace(/\s+/g, "\\s+")}\\b`);
      const m = stripped.match(re);
      if (m && (!best || m.index < best.index)) best = { name, index: m.index };
    }
    if (best) {
      const name = best.name;
      // Deterministic job: original command minus the wake-word
      // greeting and the addressed name phrase (and any "Agent N"
      // prefix), preserving word order for the approval prompt.
      const jobClean = stripWakeGreeting(raw, cfg.wakeWord)
        .replace(new RegExp(name, "i"), "")
        .replace(/\bagent\s*\d+\b/gi, "")
        .replace(/\s{2,}/g, " ")
        .replace(/^[\s,.:\-]+/, "").replace(/[\s,.:\-]+$/, "").trim();
      return { agentId: agent.id, agentName: name, job: jobClean || stripWakeGreeting(raw, cfg.wakeWord) || raw, raw };
    }
  }
  // Boss picks by job type when no agent is named. The job text still
  // drops the wake-word greeting; `raw` keeps the full transcript.
  const jobNoWake = stripWakeGreeting(raw, cfg.wakeWord) || raw;
  if (/\b(outreach|email|leads?|dm)\b/.test(text)) return { agentId: "agent-1", agentName: "outreach", job: jobNoWake, raw };
  if (/\b(research|competitor|market|compare|scout)\b/.test(text)) return { agentId: "agent-2", agentName: "research", job: jobNoWake, raw };
  if (/\b(build|demo|site|code|page)\b/.test(text)) return { agentId: "agent-3", agentName: "builder", job: jobNoWake, raw };
  return { agentId: "boss", agentName: "boss", job: jobNoWake, raw };
}

function targetPattern() {
  return "(agent \\d+|agent-\\d+|outreach|research|scout|builder)";
}

function isScreenCommand(command) {
  const text = normalizeText(command);
  const cleaned = text.replace(/^(please|hey|ok|okay|can you|could you)\s+/, "");
  if (/^show all agents/.test(cleaned) || /^show me all agents/.test(cleaned)) return { type: "show-all" };
  let m = cleaned.match(new RegExp(`^(show me|show|open) ${targetPattern()}`));
  if (m) return { type: "show", target: m[2] };
  m = cleaned.match(new RegExp(`^(take over|takeover|take control of) ${targetPattern()}`));
  if (m) return { type: "takeover", target: m[2] };
  m = cleaned.match(new RegExp(`^stop ${targetPattern()}`));
  if (m) return { type: "stop", target: m[1] };
  if (/^stop everything/.test(cleaned)) return { type: "stop", target: "everything" };
  m = cleaned.match(new RegExp(`^pause ${targetPattern()}`));
  if (m) return { type: "pause", target: m[1] };
  if (/^continue/.test(cleaned) || /^resume/.test(cleaned)) return { type: "continue" };
  return null;
}

/**
 * Approval gate. Returns true only when the job MUST pause and ask Kevin,
 * by voice, with the exact action named, before it runs.
 */
function needsApproval(job) {
  const text = normalizeText(job);
  if (/\b(send|ship|publish|pay|delete|buy)\b/.test(text)) return true;
  return RISKY_VERBS.some((verb) => new RegExp(`\\b${verb}\\b`).test(text));
}

/**
 * Head state machine. Wire these states straight onto RobotHead's existing
 * states — do not invent a new head.
 * idle -> listening -> thinking -> speaking -> idle, with working/searching
 * while an agent runs, happy on success, error on failure, sleeping when idle.
 */
function headStateFor(event) {
  const map = {
    "wake": "listening",
    "listening": "listening",
    "transcript-confirmed": "thinking",
    "routing": "thinking",
    "agent-working": "working",
    "agent-searching": "searching",
    "speaking": "speaking",
    "job-done": "happy",
    "job-failed": "error",
    "blocked-needs-approval": "thinking",
    "idle-timeout": "sleeping",
    "stop": "idle",
  };
  return map[event] || "idle";
}

/**
 * Speaking animation: amplitude bobbing, not lip-sync.
 * `level` is 0..1 audio amplitude. Returns a mouth openness 0..1 that the
 * renderer can drive every frame. No phoneme model, no lip matching — that
 * is explicitly out of scope, per Kevin.
 */
function mouthOpennessForAmplitude(level) {
  const v = Math.max(0, Math.min(1, Number(level) || 0));
  // Simple ease so quiet speech still visibly moves the mouth.
  return Math.round((0.25 + 0.75 * v) * 100) / 100;
}

function confirmPrompt(command) {
  return `You said: ${String(command || "").trim()} — correct?`;
}

/**
 * V2: repair a SPOKEN list into the written job form the Composer
 * routes as FAN-OUT. Speech-to-text drops the colon and the line
 * breaks, so "write a tagline for each of these: apples, bananas, …"
 * arrives as one flat sentence and would compose as a SINGLE job.
 * When the text carries a fan-out cue ("for each of these", "for
 * each", "one per item") followed by a comma series of 5+ short
 * items, rebuild it as "instruction:\n- item\n- item…". Returns null
 * when the shape doesn't match — the text is then used exactly as
 * spoken. The Composer itself is untouched (0.7.1 semantics kept);
 * this repair lives in the voice path, where the punctuation was
 * lost. The raw transcript is always what the conversation shows.
 */
function spokenListToJob(text) {
  const raw = String(text || "").trim();
  const cue = raw.match(/\b(for each of (these|those)|for each|one per item|each of (these|those))\b/i);
  if (!cue) return null;
  const head = raw.slice(0, cue.index + cue[0].length).trim();
  const rest = raw.slice(cue.index + cue[0].length).replace(/^[\s:.\-]+/, "");
  if (!rest || !rest.includes(",")) return null;
  const items = rest
    .split(/,\s*|\s+and\s+/i)
    .map((s) => s.trim().replace(/[.\s]+$/, ""))
    .filter(Boolean);
  if (items.length < 5) return null;
  if (items.some((i) => i.split(/\s+/).length > 8)) return null;
  return `${head}:\n${items.map((i) => `- ${i}`).join("\n")}`;
}

module.exports = {
  DEFAULT_CONFIG,
  configWith,
  containsWakeWord,
  validateWakeWord,
  routeCommand,
  stripWakeGreeting,
  isScreenCommand,
  needsApproval,
  headStateFor,
  mouthOpennessForAmplitude,
  confirmPrompt,
  normalizeText,
  spokenListToJob,
};
