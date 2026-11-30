"use strict";
/**
 * Head level feed (2026-11-30): the on-screen head's listening
 * equaliser and speaking mouth must follow the REAL audio level when
 * one is wired in (RobotHead `level` prop -> sim -> FaceParams.level),
 * and keep their synthetic animation when it is not.
 *
 * The painters live in the robot-heads package as TypeScript
 * (src/tv/faces.ts, no runtime imports), so this test transpiles that
 * one file with the repo's own TypeScript and paints real frames.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

function loadFaces() {
  const repoRoot = path.join(__dirname, "..", "..", "..");
  const ts = require(require.resolve("typescript", { paths: [repoRoot] }));
  const file = path.join(repoRoot, "src", "tv", "faces.ts");
  const src = fs.readFileSync(file, "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: "faces.ts",
  }).outputText;
  const m = new Module(file, null);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(out, file);
  return m.exports;
}

const { FACES, makeGrid, clampLevel } = loadFaces();
const BASE = { lookX: 0, lookY: 0, blink: 0, time: 1.3, side: 1, seed: 0.37 };
const cell = (g, c, r) => g.v[r * g.cols + c];
// The listening equaliser band / speaking mouth band, in face coords.
const bandSum = (g, c0, c1, r0, r1) => {
  let s = 0;
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) s += cell(g, c, r);
  return s;
};

test("clampLevel: garbage reads as silence, real values clamp to 0..1", () => {
  assert.equal(clampLevel(undefined), 0);
  assert.equal(clampLevel(NaN), 0);
  assert.equal(clampLevel(-0.5), 0);
  assert.equal(clampLevel(2), 1);
  assert.equal(clampLevel(0.5), 0.5);
});

test("listening with a wired level of 0: the equaliser is flat (real silence)", () => {
  const g = makeGrid(22, 14);
  FACES.listening(g, { ...BASE, level: 0 });
  assert.equal(bandSum(g, 5, 16, 9, 12), 0);
});

test("listening with a wired level of 1: centre bars full height, edges short", () => {
  const g = makeGrid(22, 14);
  FACES.listening(g, { ...BASE, level: 1 });
  assert.ok(cell(g, 10, 9) > 0, "centre bar reaches the top row");
  assert.ok(cell(g, 5, 12) > 0, "edge bar still shows its base");
  assert.equal(cell(g, 5, 11), 0, "edge bar stays short");
});

test("listening with no level wired: synthetic equaliser still animates", () => {
  const g = makeGrid(22, 14);
  FACES.listening(g, { ...BASE });
  assert.ok(bandSum(g, 5, 16, 9, 12) > 0);
});

test("speaking with a wired level of 0: mouth is the closed 1-row line", () => {
  const g = makeGrid(22, 14);
  FACES.speaking(g, { ...BASE, level: 0 });
  assert.ok(cell(g, 10, 11) > 0, "mouth line present");
  assert.equal(bandSum(g, 7, 14, 10, 10), 0, "nothing above the line");
  assert.equal(bandSum(g, 7, 14, 12, 12), 0, "nothing below the line");
});

test("speaking with a wired level of 1: centre of the mouth opens 3 rows", () => {
  const g = makeGrid(22, 14);
  FACES.speaking(g, { ...BASE, level: 1 });
  assert.ok(cell(g, 10, 10) > 0 && cell(g, 10, 11) > 0 && cell(g, 10, 12) > 0);
  assert.equal(cell(g, 7, 10), 0, "mouth edge stays narrower than the centre");
});

test("speaking with no level wired: synthetic mouth still animates", () => {
  const g = makeGrid(22, 14);
  FACES.speaking(g, { ...BASE });
  assert.ok(bandSum(g, 7, 14, 10, 12) > 0);
});
