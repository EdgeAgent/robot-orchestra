<p align="center">
  <img src="assets/banner.png" alt="Robot Orchestra — the floating head that puts your agents to work" width="100%" />
</p>

# Robot Orchestra

<p align="center">
  <img src="site/public/robot-orchestra-social.jpg" alt="Robot Orchestra — a desktop copilot for your agents" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/EdgeAgent/robot-orchestra/releases/latest"><img alt="Latest Robot Orchestra release" src="https://img.shields.io/github/v/release/EdgeAgent/robot-orchestra?style=flat-square&color=8c7bff&label=latest%20release" /></a>
  <img alt="Windows x64 installer build verified" src="https://img.shields.io/badge/Windows%20x64-installer%20build%20verified-32b6a1?style=flat-square&logo=windows" />
  <a href="https://github.com/EdgeAgent/robot-orchestra/releases/latest"><img alt="GitHub downloads" src="https://img.shields.io/github/downloads/EdgeAgent/robot-orchestra/total?style=flat-square&color=32b6a1&label=downloads" /></a>
  <a href="https://github.com/EdgeAgent/robot-orchestra/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/EdgeAgent/robot-orchestra?style=flat-square&color=32b6a1" /></a>
  <img alt="Windows 10 and 11 · x64" src="https://img.shields.io/badge/Windows-10%20%2F%2011%20%C2%B7%20x64-3978f6?style=flat-square&logo=windows" />
  <a href="https://www.npmjs.com/package/robot-heads"><img alt="npm package" src="https://img.shields.io/npm/v/robot-heads?style=flat-square&color=cb3837" /></a>
  <a href="https://github.com/EdgeAgent/robot-orchestra/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/EdgeAgent/robot-orchestra?style=flat-square&color=f4bd50" /></a>
  <img alt="Tests: 256 passing" src="https://img.shields.io/badge/tests-256%20passing-brightgreen?style=flat-square" />
  <img alt="Version 2.1.0" src="https://img.shields.io/badge/version-2.1.0-blue?style=flat-square" />
</p>

<p align="center">
  <strong>Roboto — the floating head on your desktop that puts your agents to work.</strong><br />
  Talk to the head: it delegates to agents on their own watchable sandbox screens, remembers what it has done, and stops for your yes before anything sends, ships, pays, or deletes. Local-first — the bridge stays on your own machine.<br />
  <em>Same repo, second product: <a href="#robot-heads-react-library">Robot Heads</a>, the animated robot-avatar library for React.</em>
</p>

<p align="center">
  <img src="site/public/robot-orchestra-head.png" alt="The actual minimized floating Robot Orchestra head — blue shell, lavender trim, LED-matrix face, idle" width="320" /><br />
  <em>The actual floating head — this is the real RobotHead from the app, minimized, idle. Drag it anywhere, tap Ctrl+1 to chat.</em>
</p>

<p align="center">
  <img src="site/public/robot-orchestra-companion.png" alt="Floating Robot Orchestra chat head — expanded chat dock with Chat, Tasks, Feed, Ideas, Goals and Artifacts" width="320" /><br />
  <em>Tap Ctrl+1 and it expands into this chat dock — Chat, Tasks, Feed, Ideas, Goals and Artifacts.</em>
</p>

<p align="center">
  <a href="apps/desktop/README.md"><strong>Windows install & setup</strong></a> ·
  <a href="https://github.com/EdgeAgent/robot-orchestra/releases/latest"><strong>Download the free app</strong></a> ·
  <a href="https://paypal.me/edgeagent/8.99"><strong>V2 founding key — $8.99</strong></a> ·
  <a href="https://github.com/EdgeAgent/robot-orchestra/releases"><strong>All releases</strong></a> ·
  <a href="https://robot-heads.fayaz.workers.dev"><strong>Live playground</strong></a> ·
  <a href="#robot-orchestra">How it works</a> ·
  <a href="#robot-heads-react-library">React library</a>
</p>

> **Windows app:** Download the latest per-user Windows x64 installer from [GitHub Releases](https://github.com/EdgeAgent/robot-orchestra/releases/latest). Run the setup wizard, choose **Install**, and finish to launch; no administrator access is needed. The installer is unsigned, so Windows may show a SmartScreen warning. Chrome/Edge still require the separate one-time unpacked-extension step while store listings are pending. The app does not bundle Hermes or grant desktop-control permissions.

## The Jarvis core is inside — new in 2.1.0

Robot Orchestra now runs on the actual **Jarvis** assistant core — the same build Edge Agency runs as its own assistant — vendored into the app unmodified, not reimplemented:

- **The Brain** — capability routing and task plans, with **repeat-back confirmation**: Roboto says the job back to you before anything runs.
- **The Gate** — consequential actions (send, ship, pay, delete) land in a real approval queue. Approve or reject by voice, in the app, or from your paired phone; a rejected action can never execute, and the phone bridge's `/say` returns the real gate id and panel.
- **Grounded memory** — a MemoryBox store on your machine: Roboto answers from stored facts with their sources, or says it doesn't know. It does not improvise.
- **Scheduling from speech** — "remind me tomorrow at 9" is repeated back, confirmed, and booked as a real scheduled item.
- **Hands-free voice** — Parakeet ears and a Kokoro mouth, with barge-in: talk over a reply and it stops and listens. Your real mic level and the reply's playback level drive the head's face — silence reads as silence.
- **A real auto-updater** — new in 2.1.0. (Releases before 2.1.0 have no updater; their owners update by downloading the new installer once — see Honest status.)

## What it does

| Capability | What happens |
|---|---|
| **Floating copilot** | Roboto floats on your desktop; **Ctrl+1** opens the chat dock — Chat, Tasks, Feed, Ideas, Goals, Artifacts. |
| **Voice control** | Talk to the head and delegate by name or role ("Outreach, draft…"); watch each agent work live on its own sandbox screen, or take a screen over. |
| **Brain + Knowledge** | A persistent next move, saved goals, and a local library of your business files — search stays on your machine; excerpts go to a model only when you tick the box. |
| **Explicit site scans** | Bounded same-origin scans in Chrome/Edge, previewed first, included in a task only when you choose. Nothing is monitored passively. |
| **Your models** | Local Ollama for direct inference on your PC, or zero-price OpenRouter models delegated through your own local Hermes adapter. Loopback only. |
| **The gate, always** | Send / ship / pay / delete pauses and asks — by voice, in the app, or from your phone. No agent or learned rule can skip it. |

## Free vs V2

The free app stays free. V2 is a premium layer on top, unlocked with a founding key.

| | **Free** — the public app | **V2** — founding key |
|---|---|---|
| **Price** | $0 | **$8.99 one time** — the first 100 keys are the founding cohort; after that, V2 moves to $4.99/month |
| **The app** | Everything in the 0.7.x line: floating head, chat dock, Brain, Knowledge library, site scans, voice control + sandbox screens | Everything in Free, plus the premium layer below |
| **Scout** | — | Give Roboto a research job; it reads the pages itself and files a brief in the Brain, sources cited |
| **Council Mode (light)** | — | Bigger jobs deliberated by a council of agents, with a Finance Director watching budget limits — the gate still has the final word |
| **Premium voices** | Standard Piper voice | Kokoro voices for Roboto's spoken replies |
| **Also in V2** | — | Packs (a finished job becomes a shareable Markdown + CSV pack), Watchers (scheduled Scout runs), Scores in the app |
| **Updates** | New releases are free downloads | All updates for a year included; the unlock itself never expires |
| **How you get it** | [GitHub Releases](https://github.com/EdgeAgent/robot-orchestra/releases/latest) | Not a public download — pay at [paypal.me/edgeagent/8.99](https://paypal.me/edgeagent/8.99) and the installer + your key are delivered by email |

Scout, Council Mode and the premium voice conversation are the three V2 features behind the license gate. Everything else is free.

## Honest status

- **Public release: 0.7.2** on GitHub Releases; the downloads badge above counts every release.
- **2.1.0 (this branch)** — the Jarvis-core build — is complete and verified: jarvis-core 8/8 (including two live end-to-end runs of the real Brain: grounded memory recall, and a request taken through repeat-back → gate → approved execution), voice-all 45/45, jarvis-parity 8/8, stage 10/10, head-level 7/7, local-api and plans PASS, typecheck and build clean. **Its Windows installer has not been built yet** — the installer build runs on a Windows machine; until it ships, 2.1.0 is source-only, and pre-2.1.0 installs (which have no updater) will need that one manual download.
- **V2 keys sold so far: 0 of the 100 founding keys.** The counter moves only when a payment is verified.
- **Installers are unsigned** for now (signing is in progress), so Windows SmartScreen warns on first run — "More info" → "Run anyway".
- Wake-word *detection* in the app is the renderer's implementation; the Jarvis core receives the same configured wake word. The core's presence frame model is vendored, but the on-screen head renders from the app's own state model plus the real level feed.

## Robot Orchestra

Robot Orchestra is a local-first Windows companion for connecting the character UI to **your** agent stack. Keep the full orchestra dashboard open, or drag the robot head anywhere on your desktop and tap **Ctrl+1** to open its compact copilot. The chat dock has six labeled sections: Chat, Tasks, Feed, Ideas, Goals and Artifacts. Tasks shows persisted task handoffs and returned updates; choosing **Continue** only drafts a follow-up and never reruns work automatically. A Brain workspace keeps a persistent next move, saved goals, model/cadence controls, activity signals and artifact references; planning is suggestions-only. Choose a local Ollama model for direct inference on this PC, or an OpenRouter zero-price model for tasks delegated through Hermes. In Chrome/Edge, explicitly scan a bounded number of same-origin pages, preview the extracted text, then choose whether to include it in a task. The optional Hugging Face live-voice panel streams audio only after you enable the mic, then sends the spoken task through the selected task model. The desktop bridge accepts only loopback service URLs.

The Brain also includes a **local Knowledge library** for PDF, DOCX, XLSX/XLSM, text, CSV and related business files. Imported text is stored in the Windows per-user app-data folder. Search stays local; relevant excerpts are sent only to the selected model when **Use local Knowledge** is checked. A previously shared browser page can be saved to the Brain only via the explicit **Save shared page to Brain** action—there is no passive browser-history monitoring. The same rule applies to right-click **Scan page to Brain…**: it scans just that one page (same origin, GET only, robots.txt checked, 800 KB / 6,000 characters), shows you a preview first, and only adds it to the Brain after you confirm — a page already in the Brain is reported instead of being added again, and Cancel saves nothing.

<p align="center">
  <img src="site/public/robot-orchestra-brain.png" alt="Robot Orchestra Brain workspace with next move, ideas, goals, planning cadence, work feed and artifact shelf" width="100%" />
</p>

<p align="center">
  <em>Persistent Brain, with a six-section floating companion.</em><br />
  <img src="site/public/robot-orchestra-companion.png" alt="Floating Robot Orchestra chat head with Chat, Tasks, Feed, Ideas, Goals and Artifacts dock" width="320" />
</p>

## Voice control + multi-screen sandbox — new in this release

The floating head is the main agent. Voice is the control layer, screens are for watching.

- **Talk to it:** say any wake word you choose (default: "robot"), then talk normally. The head listens, thinks, and talks back — mouth moving, lights, smile — no lip-sync needed, and the mic never auto-starts.
- **Delegate by name or role:** "Outreach, draft outreach for London plumbers" goes to Agent 1. "Research, research competitors" goes to Agent 2. "Agent 1", "Agent 2", "Agent 3" still work as aliases, and the name can appear anywhere in the sentence ("please ask Outreach to…"). "Scout" is an alias for the Research screen. Voice screen roles are job roles, not the Hermes specialist team: Outreach/Research screens are Scout-led work, Builder is Builder work, and Reviewer is not a voice screen — Reviewer is the approval gate before any ship. No name? The Boss picks by job.
- **Watch live / take over:** each agent gets its own sandbox screen inside Orchestra's own desktop environment — its own browser, its own terminal, its own log, its own live view (noVNC, loopback only). A voice job now actually starts its sandbox in main.cjs and the screen gets its loopback noVNC URL; if the stream is not ready, that agent pauses instead of running blind. Say "Show Outreach" to pop that screen up, "Show all agents" to see them all, "Stop Research" to stop just that one, and "Take over Agent 1" to take split-screen control of that screen. The Voice control panel in the UI (site/src/VoiceControlPanel.tsx) has a visible Enable voice toggle — voice is off until you tap it, and the mic never auto-starts. Click-to-listen: click the robot head itself to start listening (that click is the consent), click again to stop, and click the head while a reply is unheard to hear it again without re-running the job — see apps/desktop/head-click.cjs.
- **Approval gate, always:** send, ship, pay, or delete pauses and asks you by voice, with the exact job spoken back. Say "yes" to approve, "no" to cancel. No agent, no model, no learned rule can skip it.
- **Sandbox host:** on Windows, agents run inside WSL2 (Hyper-V fallback), not on your main desktop. Agent 1 → `http://127.0.0.1:6081/vnc.html`, Agent 2 → `6082`, and so on. If a stream fails, that agent pauses — it never runs blind.
- **Local voice server:** Parakeet for speech-to-text and Kokoro for speech output in the 2.x line (Faster-Whisper and Piper remain the disclosed fallbacks), on `http://127.0.0.1:8766` only (HTTP /stt + /tts). Port 8765 stays with the Hugging Face realtime panel (`ws://127.0.0.1:8765/v1/realtime`) — the two servers must never share a port. No audio ever leaves your machine. Run `apps/desktop/scripts/setup-wsl2-sandbox.ps1` as Administrator to set up the WSL2 host, then start the voice server in WSL2. The mic loop (`apps/desktop/voice-mic-loop.cjs`) feeds transcripts into `/api/voice/command` and speaks replies back; it only runs after you enable voice.
- **Try it without a mic:** `node apps/desktop/demo-m1.cjs` runs the M1 rehearsal — one agent, one screen, plus the parallel killer demo (Outreach drafts + Research in parallel, batch approval) — with no sends, ever.
- **Free-model guard:** jobs stay narrow, retry once, then escalate to you. No endless loops, no faked success.

Full reference pack: [`docs/voice-multi-screen-reference.md`](docs/voice-multi-screen-reference.md). Audit (bugs found, live risks, what the live run needs): [`apps/desktop/AUDIT.md`](apps/desktop/AUDIT.md).

> **Status:** superseded by the **Honest status** section at the top of this README — the current build is 2.1.0 with the Jarvis core inside, all suites green; the remaining step is the Windows installer build. The live run on a Windows PC — real mic, real WSL2 sandbox stream — is still the final proof step for the voice + sandbox layer, and it needs the setup above.

## Architecture map

The map shows the local Electron/React app, browser Native Messaging bridge, persistent Brain and Knowledge stores, direct Ollama route, Hermes/OpenRouter delegation, optional speech server, and the explicit browser-context handoff boundary.

<p align="center"><a href="docs/robot-orchestra-architecture.mmd"><img src="site/public/robot-orchestra-architecture.png" alt="Robot Orchestra architecture map: local desktop, browser bridge, Brain, Knowledge, Ollama and Hermes model routes, optional speech server, and explicit context sharing" width="100%" /></a></p>

The editable Mermaid source is [`docs/robot-orchestra-architecture.mmd`](docs/robot-orchestra-architecture.mmd).

### Quick start on Windows

1. Download the latest **Robot-Orchestra-Setup-\<version\>-x64.exe** from [Latest Releases](https://github.com/EdgeAgent/robot-orchestra/releases/latest), open it, follow the setup wizard, and click **Install**. On the finish page, leave **Launch Robot Orchestra** selected and click **Finish**. It installs for your Windows account without administrator rights. If a release asset is temporarily unavailable, use the [build-from-source instructions](apps/desktop/README.md#build-from-source-maintainers).
2. In Chrome or Edge, go to `chrome://extensions` or `edge://extensions`, enable **Developer mode**, and choose **Load unpacked**. Select the installed `resources/browser-extension` folder.
3. For specialist delegation, connect your Hermes adapter at a `localhost` URL and use **Test connection**. Direct Ollama chat works without Hermes.
4. Click the Robot Orchestra toolbar icon to open the browser side panel. Choose **Scan this site** if you want a bounded crawl (10/25/50 pages), review its text preview, and tick **Include this scan in my next message** only when you want to send that excerpt to the selected model. Or share one page / selected text directly.

### Local Ollama and free OpenRouter models

Install [Ollama for Windows](https://ollama.com/download/windows) on the same PC, start it, and download a model you choose with `ollama pull <model-name>`. In the Brain or floating chat, click **Local** / **Detect local Ollama** to find installed models, then select one. Robot Orchestra calls only `http://127.0.0.1:11434`; it does not upload prompts to a model host or require an Ollama API key. Ollama tasks and planning run directly and do **not** use Hermes, Scout, Builder or Reviewer. Model licenses, resource needs and speed depend on the model and hardware.

For delegated tasks, click **Free** / **Load OpenRouter free** and choose `openrouter/free` or a model listed at zero token price. That choice uses your loopback Hermes adapter and its configured provider; free model availability, provider limits and model access can change. Llama appears in its own OpenRouter group only when the live catalog lists a Llama model with both prompt and completion prices at zero. On 2026-10-19, the current catalog listed no zero-price Llama variant; an installed local Llama can instead be selected from the Ollama group after detection. The selected task model is shared between the dashboard and floating chat. Browser-page and Knowledge excerpts remain opt-in in either route.

### Optional Hugging Face live voice

The companion's **HF Live Voice** panel connects to the open-source [Hugging Face speech-to-speech realtime server](https://github.com/huggingface/speech-to-speech). Follow the [Windows setup](apps/desktop/README.md#optional-hugging-face-live-voice), leave its local `speech-to-speech serve` process running, connect to the default loopback endpoint, and click **Talk** each time you want the microphone on. The speech server handles audio; the recognized task then follows your selected Ollama or Hermes/OpenRouter route. Browser and Knowledge context still follow their existing unchecked-by-default controls. No Hugging Face inference token is needed for the upstream local model server. Model downloads and inference happen on your PC by default, but the upstream Windows pipeline can need substantial GPU memory; CPU fallback may be slow.

The microphone is never started on launch or connection. Raw audio is sent directly to the configured voice endpoint and isn't saved by Robot Orchestra. The default endpoint is local; only use a remote `wss://` endpoint you trust. The model server is optional and is not bundled with the Windows installer.

**That's the setup boundary:** desktop app install is a normal Windows installer; browsers require the separate developer-mode step because the extension is not yet published to the Chrome Web Store or Edge Add-ons. See the [step-by-step installation and troubleshooting guide](apps/desktop/README.md).

### What it does—and doesn't

- **Coordinator + specialists:** example Hermes, Scout, Builder and Reviewer roles; connect your own compatible local Hermes adapter.
- **Floating desktop copilot:** drag the always-on-top character, pop open the compact chat with **Ctrl+1**, and switch between Chat, Tasks, Feed, Ideas, Goals and Artifacts without reopening the dashboard.
- **Brain planner:** save goals, review the next move, track task/scan outcomes and artifact references, choose a local Ollama model or a zero-price OpenRouter model, and opt into 15/30/60-minute planning check-ins. Planning is suggestions-only and carries no browser context or specialist delegates; local planning calls Ollama directly, while OpenRouter planning goes through Hermes with no-tools/no-delegates flags.
- **Local Knowledge library:** import supported business files, search extracted text locally, and explicitly attach relevant snippets to a copilot task. Saving a shared page is user-click only; Robot Orchestra does not watch browsing history.
- **Explicit website scans:** Chrome/Edge asks for per-origin permission only after you click scan; reads at most 50 HTML pages, stays on the original site, does GET only, checks `robots.txt`, and limits each page to 800 KB and extracted text to 12,000 characters sent with an explicitly selected scan. Same-origin reads may use your signed-in browser session. Nothing is sent to a model until you check the handoff option and press **Send task**; the Brain model setting selects direct Ollama or Hermes.
- **Agent handoff:** OpenRouter task models go to your local Hermes coordinator with Scout, Builder and Reviewer offered as specialist delegates; real delegation depends on your Hermes adapter. Ollama mode is direct inference and does not delegate.
- **Live voice (optional):** Hugging Face's OpenAI-Realtime-compatible speech server handles speech recognition and speech output; the recognized task uses the selected Ollama or Hermes/OpenRouter route. Microphone permission is restricted to audio from the app's own loopback renderer. The speech server is installed and run separately.
- **Voice control + multi-screen sandbox (new):** talk to the head, delegate by role ("Outreach", "Research", "Builder") or Agent number, watch each agent live on its own WSL2 sandbox screen, and approve sends/ships/pays/deletes by voice. See the section above.
- **Browser side panel:** explicitly share one page or choose a same-origin 10/25/50-page scan. Per-origin host permission is requested on click; `robots.txt`, `noindex`/`nofollow`, a no-redirect origin lock, byte/depth/time caps, and a separate preview/attach step bound the crawl. Page GETs may use the browser's existing session; nothing is sent to a model until you opt into the scan and submit a task.
- **OpenRouter:** discover zero-price models for Hermes delegation. Free model availability and provider limits may change. Ollama is a separate direct-local route.
- **Optional Jev routing:** ask Jev to choose one agent/model from supplied allowlists. Jev uses its own API key.
- **Your permissions remain yours:** the Brain sends planning-only/no-tools/no-delegates flags to your configured adapter and never auto-submits recommendations, but cannot enforce policies inside that adapter. Verify your Hermes adapter honors those flags. Robot Orchestra does not grant desktop-control tools or approve actions.

## Robot Heads React library

Animated, glossy TV-headed robot avatars with LED-matrix faces, four shapes, springy antennas, and expressive states. Drawn on a 2D canvas: **no WebGL and no runtime dependencies**.

```bash
npm install robot-heads
```

React 18 or newer is a peer dependency. See the [component quick start](#quick-start), [all shapes and states](#shapes), and the [live playground](https://robot-heads.fayaz.workers.dev).

## Install

```bash
npm install robot-heads
```

React 18 or newer is a peer dependency.

## Quick start

```tsx
import { RobotHead } from "robot-heads";

function Agent({ status }: { status: "idle" | "thinking" | "speaking" }) {
  return <RobotHead state={status} size={160} />;
}
```

## Shapes

One head, four outlines. Every shape carries the same screen, ears, antenna, screws and back panel, and moves the same way.

```tsx
<RobotHead shape="rectangle" />  {/* the classic TV (default) */}
<RobotHead shape="square" />
<RobotHead shape="circle" />     {/* a porthole */}
<RobotHead shape="hexagon" />    {/* a nut, flat on top */}
```

The list is exported as `robotHeadShapes`.

## States

Each state has its own face on the screen, its own motion and its own antenna light. Switching states plays a short glitch and cross-fade, and the head eases into its new pose.

| State       | Screen                                           | Motion                                              |
| ----------- | ------------------------------------------------ | --------------------------------------------------- |
| `idle`      | block eyes that blink and glance                 | looks around, hops now and then                     |
| `thinking`  | heavy-lidded eyes looking up, three pulsing dots | head tilted up, switching sides; amber light pulses |
| `searching` | darting eyes, a beam sweeping the whole screen   | head sweeps side to side; cyan beacon               |
| `listening` | alert eyes over a live equaliser                 | head cocked, small nods; steady green light         |
| `speaking`  | a mouth that moves with the words                | bobs as it talks                                    |
| `working`   | focused eyes looking down, a progress bar        | busy bobbing, a hop with a spin now and then        |
| `happy`     | `^ ^` eyes and a smile                           | bouncy hops                                         |
| `error`     | red `X X` eyes                                   | shakes its head; red light blinks                   |
| `sleeping`  | closed eyes and rising z's                       | head drooped, slow breathing; light off             |

The list is exported as `robotHeadStates`.

## Props

```tsx
<RobotHead
  shape="rectangle" // rectangle, square, circle or hexagon
  state="idle" // what it is doing (above)
  size={160} // px, the box the robot rests in (below)
  color="#2b49a3" // the shell
  trimColor="#93a6c8" // the ears and the antenna's collar
  screenColor="#e8f2ff" // the LEDs
  speed={1} // multiplier on every animation
  paused={false} // hold the state's still pose
  interactive // follow the pointer, hop and spin on a click
  antenna // the antenna's stem and light; off, the knob stays
  floorShadow // the soft shadow under the head
  seed={0.3} // 0–1, desyncs blinks and glances in a row of heads
/>
```

Any other attribute (`className`, `style`, `onClick`, `aria-label`, …) goes on the element, and a `ref` reaches the `<canvas>` inside it.

## Sizing and layout

`size` is the robot itself: the element is a `size` × `size` box with the robot at rest centred in it, filling it, antenna included. It lines up with text, sits in a flex row, and centres like an icon or an avatar would.

Its motion is not part of that box. Hops, the antenna's glow and the floor's shadow draw past its edges — like a CSS `box-shadow`, they overflow without taking any room in your layout, and only the box takes clicks. So margins, flex and grid treat it as exactly `size` × `size`; the one thing to watch is a parent with `overflow: hidden` right round it, which would cut off a hop.

## Behaviour

- **Pointer play.** With `interactive` on (the default), the head and eyes follow a nearby pointer, and a click makes it hop with a full spin and a happy face.
- **Small sizes.** For avatars in a list, `antenna={false}` drops the antenna's stem and its light, keeping the knob on top, so the head itself fills more of the box (the square, circle and hexagon grow; the wide rectangle is already as big as its width allows).
- **Reduced motion.** With `prefers-reduced-motion: reduce`, or `paused`, the still pose of the state is drawn instead of the animation.
- **Accessible by default.** The canvas has `role="img"` and an `aria-label` naming the state ("Robot, thinking"); pass your own `aria-label` to override it.
- **Cheap to run many.** Every head on the page shares one animation loop, which sleeps while the tab is hidden, and heads of the same shape and size share their baked textures.

## How it is drawn

The head is real geometry: a shell with a rolled edge — its outline a convex polygon of corner centres grown by a corner radius, so one builder makes every shape — lathed knob ears and an antenna collar, built once as quad meshes. Each frame it is turned with the pose and projected, back faces are culled, and every quad is lit by a small studio model: a key light, a fill, a sky dome, a softbox and the key's window caught as clear-coat reflections with Fresnel, a cool back light rimming the silhouette, and a filmic tone curve.

The flat front and back are plates drawn in their own plane with baked relief: the lip rolling into the screen hole, the rubber gasket, the shadow the lip casts onto the glass, screws, and vents on the back. The glass sits a little behind the bezel, so it slides against it as the head turns. The LED matrix covers the whole screen, the face centred on it; the LEDs are drawn crisp, then bloomed from a one-pixel-per-LED image scaled up smooth. The antenna is a damped spring that whips when the head hops, lands or tilts, topped with a frosted bulb lit from inside.

## Development

The repo is a pnpm workspace: the library at the root, the playground in `site/` — a React app on [Vite](https://vite.dev) served by a [Cloudflare Worker](https://developers.cloudflare.com/workers/). The playground runs on the library's source, so edits hot-reload there.

```bash
pnpm install
pnpm run dev       # the playground
pnpm run build     # the library, to dist/
pnpm run typecheck
pnpm run deploy    # build and deploy the playground Worker
```

```
src/            the library
  RobotHead.tsx   the component
  tv/             the TV head: geometry, lighting, faces, motion, renderer
site/           the playground (Vite + Cloudflare Worker)
```

## License

[MIT](LICENSE) © [Fayaz Ahmed](https://x.com/fayazara)

The playground is set in [Open Runde](https://github.com/lauridskern/open-runde) by Laurids Kern, under the SIL Open Font License 1.1 (`site/public/fonts/OFL.txt`). The font is not part of the npm package.
