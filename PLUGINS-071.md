# Robot Orchestra — Plugins & Install-from-GitHub Spec
**Directed by Kevin 2026-11-11 ~01:12 EST ("plugins and add-ons… a place where you could put a repo from GitHub and it installs it"). Status: SPEC — 0.8 planning line, item #4 (the ecosystem layer). Does NOT reopen 0.7.1 scope.**

## The idea in one line
Robot Orchestra becomes a platform: anyone (starting with Kevin) can package capabilities as a **plugin**, and a user installs one by **pasting a GitHub repo link** — RO fetches it, reads its manifest, shows exactly what it wants, and installs only after approval.

## What a plugin can add (five kinds, one manifest)
A plugin is a folder with `robot-orchestra.plugin.json` at its root. The manifest declares which kinds it carries:
1. **Skills pack** — new agent skills (prompt/tool definitions in RO's existing Skills system; the app already has a Skills screen and per-agent skills — plugins feed it).
2. **Scores pack** — pre-built Reusable Scores (0.7.1 format) that land in the user's Score library.
3. **Agent template** — a pre-configured specialist (name, role, brain/model routing, skill list) added to "YOUR ORCHESTRA".
4. **Council persona** — a new seat for Council Mode (0.8): a viewpoint + scoring history slot.
5. **Tool backend** — executable code (heaviest kind): a worker/executor the Composer can route to. AO integration is the reference design for this kind — the AO backend ships as the first tool-backend plugin, not as core surgery.

## Install-from-GitHub flow (the feature Kevin asked for)
1. **Paste a repo URL** into the Plugins screen (or a repo file path for local installs).
2. RO **clones it into a quarantine folder** (pinned to the exact commit shown on screen — no silent updates, ever).
3. RO reads the manifest and shows an **install card**: plugin name, author, version, kinds included, and the **permission list in plain words** (see below). No manifest = no install, full stop.
4. **Approval gate:** nothing installs without the user's explicit approval of that exact card — same doctrine as everything else in RO.
5. Install = move from quarantine into `plugins/<id>/`, register its contents (skills appear in Skills, Scores in the library, templates in the roster), journal the install like a run (receipt: repo, commit, manifest hash, permissions granted).
6. **Disable / uninstall** at any time; uninstall removes registrations, keeps the journal receipt.
7. **Updates** are a fresh install card showing the diff (version, commit, permission changes). A permission increase re-gates. Never auto-update.

## Permissions (declared in the manifest, enforced, shown before install)
- `files: none | sandbox | workdir` — where its code may read/write (sandbox = its own contained folder only).
- `network: none | loopback | internet` — internet must say which hosts, listed on the card.
- `models: none | local | routed` — whether it may call models, and whose budget it spends (counts against the run budget like anything else).
- `desktop: none` in v1 — **plugins never get desktop-control permissions.** No exceptions in the plugin system; desktop actions stay with core agents under the existing gates.
- Data-only plugins (kinds 1–4 with no executable code) are **Tier 1 — safe by construction** and can be installed with a light card. Executable plugins (kind 5, or any plugin carrying code) are **Tier 2** — full card, sandbox-only file access at most, first run supervised (watchable screen, pause/takeover like any agent).

## Why this order (MVP)
- **Phase 1 — data packs:** Skills packs, Scores packs, agent templates, Council personas installed from GitHub. No code execution = the whole feature ships without a new attack surface. This alone makes RO extensible and gives Kevin a reason to run an official "Edge Agency plugins" repo.
- **Phase 2 — tool backends:** executable plugins behind Tier 2, with AO as the first one (validates the pattern on something Kevin already wants).

## Fit with the rest of 0.8
- Council Mode stays the headline; personas-as-plugins make Council extensible without core changes.
- AO arrives AS a plugin (Phase 2) instead of a core rewrite — cheaper and reversible.
- VibeVoice unaffected (interface layer).
- Everything rides 0.7.1 rails: Composer routing, results schema, journals as receipts, budgets, gates.

## Proof gates before this is called "in"
1. Install a data pack from a real GitHub repo end-to-end on Kevin's Windows machine; contents appear and work.
2. A repo with no manifest / a hostile manifest (permission escalation, path escapes in file lists) is refused with a plain reason.
3. Uninstall leaves zero registrations behind; the journal receipt remains.
4. A Tier 2 plugin's code attempts an out-of-sandbox write in test and is contained + reported.

## Out of scope
No plugin store/marketplace UI in v1 (install-by-link only; a curated registry can come later). No paid plugins, no signing infrastructure in v1 (commit-pin + manifest hash is the integrity story, stated honestly). No plugin may bypass a gate, a budget, or the sandbox — a plugin that tries is removed, not argued with.

*Open decisions for Kevin: (1) confirm Phase 1 / Phase 2 split; (2) whether the official plugins repo lives under EdgeAgent on GitHub; (3) whether "plugin" is the user-facing word or "add-on" (Kevin used both).*
