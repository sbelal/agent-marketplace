# Knowledge Capture Protocol

Governs persistent memory elicitation, inspection, and multi-layer storage across Antigravity and Claude Code.

---

## 1. Multi-Layer Architecture & Precedence

Three tiers with strict resolution precedence (`Workspace > Private > Team`):
1. **Workspace (`.agents/rules/memory/*.md`) [Highest]:** Repo conventions, internal APIs, codebase quirks.
2. **Private (`~/.gemini/knowledge-capture/private/*.md`) [Middle]:** Personal learnings, preferences, env quirks. Override Team rules via `overrides: <team-slug>`.
3. **Team (`~/.gemini/knowledge-capture/team/<slug>/*.md`) [Baseline]:** Shared org standards partitioned by repo slug via `manage_team_repositories`. Read-only locally; updated via `/kc-promote` branches & PRs.

*(Resolve exact base path via `KC_STORAGE_DIR` / `GEMINI_HOME` or `get_layer_statistics`.)*

---

## 2. Standardized Memory File Schema

Every memory is a flat `<slug>.md` file:

```markdown
---
name: <kebab-case-slug>
type: <convention | platform-fact | tool-gotcha | preference>
domain: <lowercase-category, e.g. kubernetes | terraform | go | ci-cd | general>
always_load: true # optional; lists entry in compact index whenever its domain is active (cap: 20/domain, 10 for general)
description: <One-line trigger: WHEN this memory must be recalled>
verified: YYYY-MM-DD
overrides: <team-slug-if-applicable>
related: [<related-slug-1>, <related-slug-2>]
---
# <Title>
## Why
<Root cause or rationale>
## How to apply
<Actionable instructions, commands, or patterns>
```

* `verified`: `YYYY-MM-DD` (>180 days flags entry as stale). `overrides`: superseded lower-tier slug. `related`: 1-hop linked slugs resolved in `get_memory_content`.

---

## 3. End-of-Task Elicitation & Repurposing (`kc-capture`)

Backed by the Q&A-silent cross-platform deterministic `Stop` Capture Gate (`bin/stop-capture-gate.js`), which stays completely silent during read-only Q&A exploration turns and enforces a strict 3-tier capture priority while always requiring explicit human consent:
* **Trigger Priority & Discipline:**
  - **Tier 1 (Highest — Confirmed Corrections):** When the user provides corrective feedback, the agent revises the work, and the user confirms alignment (`post_work_user_followup`), prioritize capturing the durable lesson or preference. Do not propose capturing prematurely while still awaiting user verification.
  - **Tier 2 (Targeted — Debugging Recovery):** When a structured tool or command error is resolved cleanly (`error_recovery_detected`), propose capture only if a generalizable root cause or workaround emerged.
  - **Tier 3 (Lower — Task Discovery):** After committed/uncommitted edits or artifact mutations (`commits_advanced`, `uncommitted_changes`, `artifact_mutated`), apply a strict anti-fatigue bar: propose capture only when non-obvious discovery or process-streamlining insights emerged (including turns ending on an external blocker after substantive work). Skip routine edits with no reusable lesson.
* **Criteria:** Durable, Actionable, Specific, Novel, Confirmed Corrections, Debugging Breakthroughs, or User Preferences/Ways of Working (`preference` or `convention`).
* **Repurposing & Defragmentation Protocol:**
  1. **Size-Aware Pre-Scan:** If `totalActive <= 50`, invoke `get_memory_summary(layer="all", format="compact")`. If `totalActive > 50`, use `search_memories(queries=[...], domains=[...], format="compact", limit=15)` + `get_memory_summary(domain="<target>", format="compact")`.
  2. **Full-Envelope Repurposing (`EXTEND` / `REPURPOSE-SLUG`):** Broaden an existing rule instead of fragmenting: evolve slug, expand `description:`, refactor `# Title`/`## Why`/`## How to apply`, refresh `verified`, and optionally propose `always_load: true` for foundational domain invariants (cap: 20/domain, 10 for `general`).
  3. **Merge (`MERGE`):** Combine co-triggered domain siblings (`<a + b> -> <merged-slug>`).
  4. **Approval Table & Halt:** Present `Action (CREATE|EXTEND|REPURPOSE-SLUG|MERGE) | Layer | Target Slug (Old->New) | Domain | Always-Load | Updated Trigger | Related | Summary` and wait for explicit consent before writing/deleting.
  5. **Persist:** Call `save_memory_entry` / `merge_memory_entries` (rewires `related:`/`overrides:`). Never `git commit`/`push` during capture; remind developer to run `/kc-commit`.

---

## 4. MCP Retrieval Protocol (`kc-recall`, Strict CQS)

Consult memory at the start of complex tasks using pure read queries first (size-aware: `totalActive <= 50` -> `get_memory_summary(layer="all", format="compact")`; `totalActive > 50` -> `search_memories(queries=[...], domains=[<detected-domains>], format="compact", limit=15)`):
* **`search_memories(query?, queries?, domains?, limit?, alwaysLoadLimit?, includeGeneralAlwaysLoad?, minConfidence?, mode?, format?, recordRecall?)`**: Hybrid RRF retrieval (FTS5 BM25 + multi-vector embeddings) enforcing deterministic per-domain (`20`/domain, `10` `general`) and aggregate (`alwaysLoadLimit`, default `30`, max `50`) priority-ranked `always_load` read caps with round-robin fairness, surfacing `embeddingProvider` provenance and `efficacyStatus`. Side-effect free by default (`recordRecall: false`).
* **`get_memory_summary(layer?, domain?, query?, alwaysLoadOnly?, format?, limit?, offset?)`**: Lists active guidelines (`Workspace > Private > Team`) with deterministic server-side pagination (default `limit: 50`, max `100`, `offset: 0`) to prevent context bloat.
* **`get_memory_content(layer?, slug?, slugs?, depth?, recordRecall?)`**: Loads full Markdown + 1-hop graph (`slug` or `slugs` required); `depth: 2..3` builds a GraphRAG spanning tree envelope.
* **`get_memory_spanning_tree(slug, depth?, maxNodes?)`**: Cycle-safe GraphRAG subgraph traversal (`depth=1` returns 1-hop bi-directional neighbors).
* **`get_layer_statistics()`**: Layer counts, domains, stale entries (>180d), live `pluginVersion`, embedding config, team repo status, Git health.
* **`manage_team_repositories(action, slug?, url?, name?, cleanDisk?)`**: Manage `team/<slug>/` registrations (`list`, `add`, `activate`, `deactivate`, `remove`). Use `sync_memory_layer` for Git fast-forward pulls.

---

## 5. Governance, Studio & Consolidation Commands (Host-Agent vs. Deterministic MCP)

MCP tools perform strictly deterministic storage, indexing, graph traversal, and Git/file scans; the host agent performs semantic elicitation, prose synthesis, and contradiction adjudication:
* **`/kc-promote <slug>`:** Scrubs PII/paths, neutralizes voice, opens `promote/<date>-<slug>` in `team/<team-slug>/`, halts for user diff check before PR.
* **`/kc-bootstrap`:** Calls `bootstrap_workspace_memories` for a deterministic governance file inventory, reads discovered files on the host agent, and authors grounded Workspace rules.
* **`/kc-capture`:** Audits live session context (plus `git status`/`git diff` on manual sweeps or when edits exist) on the host agent, cross-checking existing rules via `get_memory_summary` for Full-Envelope Repurposing before halting for approval.
* **`/kc-studio`:** Interactive Visual Memory Studio (`render_visual_memory_studio` or `node ./bin/studio.js`) with `/api/patch`.
* **`record_memory_efficacy` / `correlate_test_efficacy`:** Records explicit verification feedback (`slugs` required on `correlate_test_efficacy`; unverified entries report `efficacyStatus: "unverified"`).
* **`/kc-drift`:** Calls `detect_contradictions_and_drift` for deterministic structural/filesystem/runtime drifts and high-overlap pairs, then adjudicates semantic contradictions on the host agent.
* **`/kc-consolidate` (`/kc-dream`):** Calls `dream_memory_consolidation` for deterministic vector clusters and `always_load` telemetry recommendations, then synthesizes consolidated rules on the host agent (cap: 20/domain, 10 for `general`).

---

## 6. Plugin Maintenance & State-Aware Setup

* **Upgrades:** `SessionStart` audits upstream updates. Upgrade Source-Mode via `npx git+https://github.com/sbelal/agent-marketplace.git --update-source` (`git pull --ff-only`) or Copy-Mode via `--update <target|all>`. Personal memory data is decoupled and preserved.
* **Setup (`/kc-init`, `/marketplace`):** Query `--status-json` first (no raw readline prompts), prune redundant choices, use `ask_question` in Antigravity / interactive prompts in Claude Code, and pass headless CLI flags (`--private-url`, `--scope`, etc.).
