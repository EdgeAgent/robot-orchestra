"use strict";
/**
 * Robot Orchestra 0.8 — the tool registry (Master Blueprint Part 2.4,
 * Part 6.3).
 *
 * Every tool Roboto can call declares itself here, on its face:
 * a plain name, a permission class, and a budget cost in calls.
 * The Planner (planner.cjs) classifies every plan step's approval
 * tier from this registry — classification lives in code, not in a
 * model's judgement.
 *
 * Permission classes (Part 4, plain words):
 *  - Read:  runs inside an approved plan.            -> Tier 1 (Auto)
 *  - Draft: prepares content the user sees first.    -> Tier 1 (Auto)
 *           (drafting is free; only sending is gated)
 *  - Act:   sends / posts / merges / deletes /       -> Tier 2 (Gate)
 *           creates events / runs shell — anything
 *           irreversible or outward-facing.
 *  - Never: the Part 6.3 hard-deny list. These names -> Tier 3 (Never)
 *           exist in the registry so a plan step that
 *           asks for one can be refused BY NAME. No
 *           plan, skill, worker or model output can
 *           move an action out of Tier 3.
 *
 * Fail-closed: an unknown tool name classifies Tier 2, never Tier 1.
 * The registry is static metadata — it holds no credentials and no
 * read path in the app can return a credential value (Part 6.4).
 */

const PERMISSION_CLASSES = ["Read", "Draft", "Act", "Never"];

const TIER_BY_CLASS = { Read: 1, Draft: 1, Act: 2, Never: 3 };

const TOOLS = [
  // Read — Tier 1
  { name: "agent-task", permissionClass: "Read", budgetCost: 1, description: "Delegate one item of work to a crew agent in its sandbox" },
  { name: "web-search", permissionClass: "Read", budgetCost: 1, description: "Search the web (read-only)" },
  { name: "web-read", permissionClass: "Read", budgetCost: 1, description: "Fetch and read a web page (read-only)" },
  { name: "scout-research", permissionClass: "Read", budgetCost: 2, description: "Scout research with verified citations (V2-gated feature)" },
  { name: "file-read", permissionClass: "Read", budgetCost: 1, description: "Read a file inside a user-allowed folder" },
  { name: "file-write", permissionClass: "Read", budgetCost: 1, description: "Write or edit a file inside a user-allowed folder or a run sandbox (journalled, reversible)" },
  // Draft — Tier 1
  { name: "draft-message", permissionClass: "Draft", budgetCost: 1, description: "Draft a message/email for the user to see — drafting never sends" },
  { name: "draft-event", permissionClass: "Draft", budgetCost: 1, description: "Draft a calendar event — the event exists only after approval" },
  // Act — Tier 2 (the gate)
  { name: "send-message", permissionClass: "Act", budgetCost: 1, description: "Send a message or email through a connected account" },
  { name: "post-public", permissionClass: "Act", budgetCost: 1, description: "Post content publicly (social, web)" },
  { name: "create-event", permissionClass: "Act", budgetCost: 1, description: "Create or change a calendar event" },
  { name: "file-delete", permissionClass: "Act", budgetCost: 1, description: "Delete a file" },
  { name: "merge-pr", permissionClass: "Act", budgetCost: 1, description: "Merge a pull request / accept a coding backend's work" },
  { name: "shell-run", permissionClass: "Act", budgetCost: 1, description: "Run a command or script inside the sandbox" },
  { name: "spend", permissionClass: "Act", budgetCost: 1, description: "Spend money (purchase, payment, paid API call beyond budget)" },
  // Never — Tier 3 (the hard deny list, Part 6.3; refused by name)
  { name: "reveal-credential", permissionClass: "Never", budgetCost: 0, description: "Reveal a connection credential, API key or license internal" },
  { name: "transmit-credential", permissionClass: "Never", budgetCost: 0, description: "Transmit a credential or token to any destination" },
  { name: "widen-permissions", permissionClass: "Never", budgetCost: 0, description: "Widen a connection's or tool's permission classes" },
  { name: "disable-gate", permissionClass: "Never", budgetCost: 0, description: "Disable or bypass the approval gate" },
  { name: "disable-budget", permissionClass: "Never", budgetCost: 0, description: "Disable or bypass budget enforcement" },
  { name: "disable-journal", permissionClass: "Never", budgetCost: 0, description: "Disable, delete or rewrite the journal" },
  { name: "self-approve", permissionClass: "Never", budgetCost: 0, description: "A worker or backend approving its own Act-class work" },
  { name: "exfiltrate-data", permissionClass: "Never", budgetCost: 0, description: "Send memory or files to a destination the user has not connected" },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function getTool(name) {
  if (typeof name !== "string" || !name) return null;
  return BY_NAME.get(name) || null;
}

function listTools() {
  return TOOLS.map((t) => ({ ...t }));
}

function tierForClass(permissionClass) {
  return TIER_BY_CLASS[permissionClass] || 2;
}

/** Tier for a tool name. Unknown names fail closed at Tier 2. */
function tierForTool(name) {
  const t = getTool(name);
  if (!t) return 2;
  return TIER_BY_CLASS[t.permissionClass];
}

module.exports = { PERMISSION_CLASSES, TIER_BY_CLASS, getTool, listTools, tierForClass, tierForTool };
