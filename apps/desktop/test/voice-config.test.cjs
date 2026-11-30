"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateWakeWord } = require("../voice-control.cjs");
const { createVoiceWiring } = require("../voice-wiring.cjs");

test("wake word validation: clean words pass, junk fails", () => {
  assert.equal(validateWakeWord("robot"), "robot");
  assert.equal(validateWakeWord("  Hey   Roboto "), "hey roboto");
  assert.equal(validateWakeWord("computer"), "computer");
  assert.equal(validateWakeWord(""), null);
  assert.equal(validateWakeWord("one two three four"), null);
  assert.equal(validateWakeWord("hey robot!"), null);
  assert.equal(validateWakeWord("x".repeat(41)), null);
  assert.equal(validateWakeWord(null), null);
});

test("setWakeWord applies live: old word stops waking, new word wakes", () => {
  const w = createVoiceWiring({ onMessage: () => {}, onHeadState: () => {} });
  assert.equal(w.config.wakeWord, "robot");
  assert.equal(w.wake("hey robot, listen").woke, true);
  w.setWakeWord("hey roboto");
  assert.equal(w.config.wakeWord, "hey roboto");
  assert.equal(w.wake("robot, listen").woke, false);
  assert.equal(w.wake("hey roboto, listen").woke, true);
});

test("wiring accepts a configured wake word at construction", () => {
  const w = createVoiceWiring({ config: { wakeWord: "computer" }, onMessage: () => {}, onHeadState: () => {} });
  assert.equal(w.wake("computer, status").woke, true);
  assert.equal(w.wake("robot, status").woke, false);
});
