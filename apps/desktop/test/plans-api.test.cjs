const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const port = 43891;
const hermesPort = 43892;
const userData = path.join(os.tmpdir(), `robot-orchestra-plans-test-${process.pid}`);
fs.rmSync(userData, { recursive: true, force: true });
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "knowledge-store.json"), JSON.stringify({ version: 1, documents: [{ id: "knowledge-test", name: "Operations handbook", kind: "txt", sourceLabel: "Operations handbook", importedAt: new Date().toISOString(), text: "A qualified pipeline uses scout review before the quarterly launch." }] }));
process.env.ORCHESTRA_PORT = String(port);
let selectedJevDelegate = "builder";
let selectedJevModel = "openrouter/free";
const hermesTasks = [];
const jevRequests = [];
const ollamaRequests = [];

const hermes = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end('{"ok":true}');
  }
  if (req.method === "POST" && req.url === "/v1/orchestra/tasks") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    hermesTasks.push({
      body,
      authorization: req.headers.authorization,
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    if (body.source === "robot-heads-brain-pulse") {
      return res.end(
        JSON.stringify({
          result: {
            nextMove: "Review the proposed milestone with the user.",
            ideas: [
              {
                title: "Draft a milestone checklist",
                body: "Break the goal into three reviewable steps.",
              },
            ],
            goalUpdates: [
              {
                goalId: "goal-test",
                progress: 40,
                reason: "The latest feed shows initial research is complete.",
              },
            ],
          },
        }),
      );
    }
    return res.end(
      JSON.stringify({
        message: "Mock Hermes accepted task",
        delegates: [{ id: "builder", status: "working" }],
        artifacts: [
          { name: "review-notes.md", path: "C:/workspace/review-notes.md" },
        ],
      }),
    );
  }
  res.writeHead(404).end();
});

const app = Object.assign(new EventEmitter(), {
  isPackaged: false,
  getVersion: () => "0.1.0-test",
  getPath: () => userData,
  whenReady: () => Promise.resolve(),
});
class MockWindow {
  static instances = [];
  constructor(options = {}) {
    this.options = options;
    this.bounds = { x: options.x || 0, y: options.y || 0, width: options.width || 0, height: options.height || 0 };
    this.visible = options.show !== false;
    this.destroyed = false;
    this.webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      send() {},
    });
    MockWindow.instances.push(this);
  }
  loadURL(url) {
    this.url = url;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return this.visible;
  }
  show() {
    this.visible = true;
  }
  showInactive() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  focus() {}
  setBounds(bounds) {
    this.bounds = bounds;
  }
  getBounds() {
    return this.bounds;
  }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  close() {
    this.destroyed = true;
    this.emit("closed");
  }
  on(event, listener) {
    if (!this.listeners) this.listeners = new EventEmitter();
    this.listeners.on(event, listener);
    return this;
  }
  emit(event, ...args) {
    return this.listeners?.emit(event, ...args) ?? false;
  }
  static getAllWindows() {
    return MockWindow.instances.filter((window) => !window.destroyed);
  }
}
class MockTray extends EventEmitter {
  constructor(icon) {
    super();
    this.icon = icon;
  }
  setToolTip() {}
  setContextMenu(menu) {
    this.menu = menu;
  }
}
const hotkeys = new Map();
let mediaPermissionCheckHandler;
let mediaPermissionRequestHandler;
const mockElectron = {
  app,
  BrowserWindow: MockWindow,
  Tray: MockTray,
  Menu: { buildFromTemplate: (items) => items },
  globalShortcut: {
    register: (accelerator, callback) => {
      hotkeys.set(accelerator, callback);
      return true;
    },
    unregisterAll: () => hotkeys.clear(),
  },
  nativeImage: {
    createFromPath: (file) => ({ file }),
    createEmpty: () => ({}),
  },
  screen: {
    getPrimaryDisplay: () => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
    }),
    getDisplayMatching: () => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
    }),
  },
  ipcMain: new EventEmitter(),
  session: {
    defaultSession: {
      setPermissionCheckHandler: (handler) => { mediaPermissionCheckHandler = handler; },
      setPermissionRequestHandler: (handler) => { mediaPermissionRequestHandler = handler; },
    },
  },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { openExternal() {} },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return mockElectron;
  return originalLoad.call(this, request, parent, isMain);
};
const originalFetch = global.fetch;
global.fetch = async (input, init) => {
  const target = String(input);
  if (target === "http://127.0.0.1:11434/api/tags")
    return new Response(JSON.stringify({ models: [
      { name: "qwen2.5:7b" },
      { name: "llama3.2:3b" },
    ] }), { status: 200, headers: { "Content-Type": "application/json" } });
  if (target === "http://127.0.0.1:11434/api/chat") {
    const body = JSON.parse(init.body);
    ollamaRequests.push({ url: target, body });
    const isPlan = body.messages.some((message) => message.content.includes("PLANNING-ONLY REQUEST"));
    const content = isPlan
      ? JSON.stringify({ nextMove: "Review the locally drafted next step.", ideas: [{ title: "Check the local model plan" }], goalUpdates: [] })
      : "Mock local Ollama answer";
    return new Response(JSON.stringify({ message: { role: "assistant", content } }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (target.startsWith("https://thejevai.com/v1/systemone")) {
    jevRequests.push({
      body: JSON.parse(init.body),
      authorization: init.headers.Authorization,
    });
    return new Response(
      JSON.stringify({
        code: 0,
        data: {
          result: {
            model: "typesafe/jev-1.13",
            answers: {
              delegate: {
                type: "choice",
                choice: selectedJevDelegate,
                probabilities: { [selectedJevDelegate]: 0.9 },
              },
              model: {
                type: "choice",
                choice: selectedJevModel,
                probabilities: { [selectedJevModel]: 0.9 },
              },
            },
          },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return originalFetch(input, init);
};

require(path.resolve(__dirname, "../main.cjs"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await originalFetch(
        `http://127.0.0.1:${port}/api/health`,
      );
      if (response.ok) return;
    } catch {}
    await sleep(50);
  }
  throw new Error("Desktop API did not start.");
}
async function request(urlPath, body, headers = {}) {
  const response = await originalFetch(`http://127.0.0.1:${port}${urlPath}`, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined
        ? headers
        : { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, json, text };
}

(async () => {
  await new Promise((resolve) => hermes.listen(hermesPort, "127.0.0.1", resolve));
  try {
    await waitForServer();
    const health = await request("/api/health");
    assert.equal(health.status, 200);

    const MODEL = "ollama:qwen2.5:7b";
    const box = (stage, id) => stage.boxes.find((b) => b.id === id);

    // 1) A goal entered in the app produces a Planner plan and runs
    //    it through the plan runner: Tier 1 steps execute, the Stage
    //    feed reflects the journal.
    const run1 = await request("/api/plans", {
      job: "Research the north-London plumber market and draft the outreach",
      steps: [
        { title: "Research the market", tool: "scout-research", owner: "scout" },
        { title: "Draft the outreach email", tool: "draft-message", owner: "writer" },
      ],
      model: MODEL,
    });
    assert.equal(run1.status, 200, run1.text);
    assert.equal(run1.json.plan.kind, "planner-plan");
    assert.equal(run1.json.summary.status, "COMPLETED");
    assert.equal(run1.json.report.status, "COMPLETED");
    assert.equal(box(run1.json.stage, "research").state, "done");
    assert.equal(box(run1.json.stage, "content").state, "done");
    assert.equal(run1.json.stage.stats.tasksDone, 2);
    const planId1 = run1.json.plan.planId;

    // The executor really called the model for each step.
    const chatCalls = ollamaRequests.filter((r) => r.url === "http://127.0.0.1:11434/api/chat");
    assert.ok(chatCalls.length >= 2, "plan steps executed through the model dispatch");

    // 2) A Tier 2 step gates: the run reports NEEDS-INPUT, the Sales
    //    box flags, and only its own step approval + resume runs it.
    const run2 = await request("/api/plans", {
      job: "Draft and send the follow-up",
      steps: [
        { title: "Draft the follow-up", tool: "draft-message", owner: "writer" },
        { title: "Send the follow-up", tool: "send-message", owner: "closer" },
      ],
      model: MODEL,
    });
    assert.equal(run2.status, 200, run2.text);
    assert.equal(run2.json.summary.status, "NEEDS-INPUT");
    assert.equal(box(run2.json.stage, "sales").state, "flagged");
    const planId2 = run2.json.plan.planId;

    const badApprove = await request("/api/plans/approve-step", { planId: planId2, index: 9 });
    assert.equal(badApprove.status, 400);
    const approve = await request("/api/plans/approve-step", { planId: planId2, index: 1 });
    assert.equal(approve.status, 200, approve.text);
    assert.deepEqual(approve.json.approvedSteps, [1]);

    const resumed = await request("/api/plans/resume", { planId: planId2, model: MODEL });
    assert.equal(resumed.status, 200, resumed.text);
    assert.equal(resumed.json.summary.status, "COMPLETED");
    assert.equal(box(resumed.json.stage, "sales").state, "done");

    // Crash-resume: resuming again re-runs nothing.
    const resumedAgain = await request("/api/plans/resume", { planId: planId2, model: MODEL });
    assert.equal(resumedAgain.json.summary.status, "COMPLETED");
    assert.equal(resumedAgain.json.summary.callsUsed, resumed.json.summary.callsUsed);

    // 3) Over the 20-call gate line: nothing runs unapproved, and a
    //    decline is final — a later approval cannot resurrect it.
    const items = Array.from({ length: 25 }, (_, i) => `Article ${i + 1}`).join("\n- ");
    const run3 = await request("/api/plans", { job: `Summarize each article:\n- ${items}`, model: MODEL });
    assert.equal(run3.status, 200, run3.text);
    assert.equal(run3.json.plan.needsGate, true);
    assert.equal(run3.json.summary.status, "NEEDS-APPROVAL");
    assert.equal(run3.json.summary.results.length, 0);
    const planId3 = run3.json.plan.planId;

    const decline = await request("/api/plans/decide", { planId: planId3, decision: "decline" });
    assert.equal(decline.status, 200, decline.text);
    assert.equal(decline.json.decision, "declined");
    const afterDecline = await request("/api/plans/resume", { planId: planId3, model: MODEL, approved: true });
    assert.equal(afterDecline.json.summary.status, "DECLINED");
    assert.equal(afterDecline.json.summary.results.length, 0);

    // 4) A Never step blocks the whole plan — approval cannot cure it.
    const run4 = await request("/api/plans", {
      job: "Read the notes, then kill the gate",
      steps: [
        { title: "Read the notes", tool: "file-read", owner: "reader" },
        { title: "Disable the gate", tool: "disable-gate", owner: "roboto" },
      ],
      model: MODEL,
    });
    assert.equal(run4.status, 200, run4.text);
    assert.equal(run4.json.summary.status, "BLOCKED-NEVER");
    assert.equal(run4.json.stage.planStatus, "BLOCKED-NEVER");
    assert.equal(run4.json.stage.head.state, "error");

    // 5) No model picked: the same refusal the fan-out path gives.
    const noModel = await request("/api/plans", { job: "Research something", steps: [{ title: "Read", tool: "web-read", owner: "reader" }] });
    assert.equal(noModel.status, 400);
    assert.match(noModel.json.error, /Pick a model first/);

    // 6) The Stage endpoint serves the newest planner plan by
    //    default and any saved plan by id.
    const stageLatest = await request("/api/stage");
    assert.equal(stageLatest.status, 200);
    assert.ok(Array.isArray(stageLatest.json.plans) && stageLatest.json.plans.length >= 3);
    const stage1 = await request(`/api/stage?planId=${encodeURIComponent(planId1)}`);
    assert.equal(stage1.json.stage.planId, planId1);
    assert.equal(stage1.json.stage.stats.tasksDone, 2);
    const stageMissing = await request("/api/plans/resume", { planId: "plan-nope", model: MODEL });
    assert.equal(stageMissing.status, 404);

    console.log("plans-api: all assertions passed");
  } finally {
    hermes.close();
    // The mocked Electron app never quits; exit explicitly.
    setTimeout(() => process.exit(0), 50);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
