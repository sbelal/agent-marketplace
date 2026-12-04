# Knowledge Capture Plugin

**Knowledge Capture** is an advanced, multi-layered persistent memory plugin engineered for **Google Antigravity** and **Anthropic Claude Code**. It bridges the best practices of Git-backed institutional memory with a zero-dependency Node.js stdio **Model Context Protocol (MCP)** server, automated knowledge elicitation, proactive recall, and an interactive visual Memory Studio.

> **System Requirement:** Requires **Node.js >= 20.0.0** (LTS). Features zero-dependency SQLite FTS5 hybrid search with an automatic file-based indexing fallback.

---

## 🚀 Installation & Setup

### Step 1: Install the Plugin

#### Google Antigravity
Install using the universal cross-platform installer:
```bash
# Install to workspace (.agents/):
npx git+https://github.com/sbelal/agent-marketplace.git --plugin knowledge-capture --scope workspace

# Or install globally (~/.gemini/config/):
npx git+https://github.com/sbelal/agent-marketplace.git --plugin knowledge-capture --scope global
```

#### Claude Code
Install from the decentralized marketplace:
```bash
claude plugin marketplace add https://github.com/sbelal/agent-marketplace.git
claude plugin install knowledge-capture
```

---

### Step 2: Initialize Storage & Git Remotes (`/kc-init`)

Immediately after installing, run the initialization command in your chat session or terminal:
```text
/kc-init
```
*(Or via CLI: `node ./bin/setup.js`)*

The initialization wizard scaffolds your local directories and optionally configures your Git remotes (`settings.json`) for personal and team knowledge stores.

#### 💡 Why Run `/kc-init`? (Configured Remotes vs. Local-Only Mode)

Knowledge Capture works out-of-the-box in local-only mode, but configuring Git remotes unlocks the full power of multi-layer persistent memory:

| Capability | Configured with `/kc-init` ⭐ *(Recommended)* | Without Setup (Local-Only Default) |
| :--- | :--- | :--- |
| **Cross-Machine Sync** | ✅ Private memories sync across all your laptops and workstations via Git (`/kc-commit` & auto-pull). | ❌ Memories stay trapped on the single local machine where they were captured. |
| **Remote Agents & Cloud VMs** | ✅ Remote agent VMs clone and pull your private memory store automatically upon session start. | ⚠️ Remote agent VMs only see project workspace files; cannot access your personal memories. |
| **Team Knowledge Sharing** | ✅ Automatically pulls organization-wide conventions and platform standards from your team repo. | ❌ Team memory directory remains unlinked and empty. |
| **Team Promotion (`/kc-promote`)**| ✅ Create isolated branches (`promote/<slug>`) and open GitHub Pull Requests directly to the team store. | ❌ Promotion unavailable without a configured upstream team repository. |
| **Automatic Startup Pulls** | ✅ Non-blocking fast-forward on session start ensures you never code against outdated team standards. | ⚠️ Skipped during startup (operates in offline local mode). |

---

## 🏛️ Architecture: The 3 Storage Layers

Persistent knowledge is partitioned across three distinct tiers with strict precedence:

```text
┌─────────────────────────────────────────────────────────────┐
│ 1. Workspace Scoped (.agents/rules/memory/*.md)             │
│    Project-specific rules, domain practices, local APIs     │
└──────────────────────────────┬──────────────────────────────┘
                               │ Overrides Private & Team
┌──────────────────────────────▼──────────────────────────────┐
│ 2. Local Global Private (~/.gemini/knowledge-capture/private)│
│    Personal developer preferences, machine-local learnings   │
│    Version controlled via Git (user's private repository)   │
└──────────────────────────────┬──────────────────────────────┘
                               │ Promoted via PR / Overrides Team
┌──────────────────────────────▼──────────────────────────────┐
│ 3. Team Global (~/.gemini/knowledge-capture/team/<slug>)    │
│    Shared team standards, platform facts, conventions       │
│    Multi-team repos partitioned by slug (<org_id>-<repo>)   │
│    Synchronized via upstream Git remotes (Read-Only local)  │
└─────────────────────────────────────────────────────────────┘
```

1. **Workspace Scoped Layer (`.agents/rules/memory/`):** Highest precedence. Scoped to the active repository.
2. **Local Global Private Layer (`~/.gemini/knowledge-capture/private/`):** Middle precedence. Machine-local preferences, debugging solutions, and draft patterns. Overrides Team memory on identical topics (`overrides: <slug>`).
3. **Team Global Layer (`~/.gemini/knowledge-capture/team/<slug>/`):** Baseline precedence. Verified conventions and architectural decisions shared team-wide across one or more team repositories (e.g. `core`, `platform`, `infra`). Slugs are auto-derived as `<org_id>-<repo_slug>` or `<account_id>-<repo_slug>` from Git URLs. Read-only locally; changes are contributed via branches and Pull Requests.

---

## 🛠️ Model Context Protocol (MCP) Server

The plugin includes a lightweight, zero-dependency Node.js stdio **Model Context Protocol (MCP)** server (`mcp-server/index.js`) providing side-effect-free query tools and state commands complying with Command-Query Separation (CQS). Powered by a **workspace-partitioned SQLite FTS5 engine** with automatic zero-dependency **file-based fallback**:

| Tool | Purpose | Parameters |
| :--- | :--- | :--- |
| **`get_memory_summary`** | Scans memory files across layers, parses YAML frontmatters, shadows lower-tier overridden rules (`Workspace > Private > Team`), and outputs Markdown tables or compact index cards (~15 tokens/rule). | `layer` (*optional*: `"all"`, `"workspace"`, `"private"`, `"team"`), `domain` (*optional*), `query` (*optional*), `format` (*optional*: `"standard"`, `"compact"`) |
| **`search_memories`** | Multi-Vector hybrid semantic retrieval combining workspace-partitioned SQLite FTS5 BM25 with multi-facet dense embeddings (fused via Reciprocal Rank Fusion). Pure read query complying with CQS. | `query` (*required* string), `limit` (*optional* number, default 5), `mode` (*optional*: `"hybrid"`, `"multi_vector"`, `"lexical"`), `format` (*optional*: `"compact"`, `"full"`) |
| **`get_layer_statistics`** | Returns memory entry counts per layer, active domain breakdown, stale entry counts (`verified` > 180 days or missing), multi-team repository status, and uncommitted changes. | *None* |
| **`get_memory_content`** | Retrieves full markdown content, frontmatter, and resolved **1-Hop Related Memories Graph** (or multi-hop spanning tree when `depth > 1`) for one or more memory slugs. | `layer` (*optional*), `slug` (*optional* string), `slugs` (*optional* `string[]`), `depth` (*optional* number) |
| **`get_memory_spanning_tree`** | GraphRAG Multi-Hop Spanning Tree Recall traversing `related` and `overrides` edges with cycle detection. | `slug` (*required*), `depth` (*optional* 1–3), `maxNodes` (*optional*) |
| **`get_memory_graph`** | Returns referentially validated node-and-link graph dataset with broken link isolation for D3/SVG canvas rendering. | *None* |
| **`get_memory_graph_neighbors`** | Retrieves bi-directional graph neighbors (outgoing links and incoming backlinks) for a memory slug. | `slug` (*required*), `depth` (*optional*) |
| **`proactive_memory_probe`** | Zero-turn pre-flight probe evaluating user prompts against memory triggers in < 5ms to surface immediate guidance cards. | `query` (*required* string), `threshold` (*optional* number), `limit` (*optional* number), `workspaceRoot` (*optional*) |
| **`mine_git_history_memories`** | Tacit knowledge archeology scanning Git commits, reverts, and bug fixes for undocumented gotchas. | `workspaceRoot` (*optional*), `maxCommits` (*optional* number), `limit` (*optional* number) |
| **`save_memory_entry`** | Creates or updates a Workspace/Private memory file with YAML frontmatter validation and automatic `oldSlug` reference re-wiring. | `layer` (*required*), `slug` (*required*), `description` (*required*), `oldSlug`, `title`, `why`, `howToApply`, `body`, `type`, `domain`, `verified`, `related`, `overrides` |
| **`merge_memory_entries`** | Consolidates 2+ fragmented memories into one target slug, removing source files and re-wiring incoming references. | `layer` (*required*), `targetSlug` (*required*), `sourceSlugs` (*required* `string[]`), `description` (*required*), `title`, `why`, `howToApply`, `body`, `type`, `domain`, `verified`, `related`, `overrides` |
| **`delete_memory_entry`** | Deletes a Workspace or Private memory file and cleans dangling references across remaining files. | `layer` (*required*), `slug` (*required*) |
| **`sync_memory_layer`** | Executes fast-forward `git pull --ff-only` safely on configured Private and active Team repositories. | `layer` (*optional*: `"all"`, `"private"`, `"team"`, or `<team-slug>`) |
| **`prepare_team_promotion`** | Stages sanitized memory content on an isolated `promote/<date>-<slug>` branch in a Team repository for PR creation. | `slug` (*required*), `teamSlug` (*optional*), `content` (*optional*), `frontmatter` (*optional*) |
| **`ingest_team_adr`** | Ingests an Architecture Decision Record markdown file into Workspace, Private, or Team memory storage. | `adrPath` (*required*), `targetLayer` (*optional*), `teamSlug` (*optional*) |
| **`bootstrap_workspace_memories`** | Scans repository ADRs, CI workflows, linters, Dockerfiles, and documentation to discover and propose initial Workspace memory rules on day one. | `workspaceRoot` (*optional*) |
| **`generate_knowledge_graph_html`** | Generates the Bidirectional Memory Studio: a complete interactive standalone HTML canvas visualizer with D3.js force physics, Connect Mode, Quick Edit Drawer, and Staged Patch export. | `workspaceRoot` (*optional*) |
| **`render_visual_memory_studio`** | Platform-adaptive studio launcher generating an in-chat Generative UI artifact in Antigravity or starting the HTTP persistence server in Claude Code / browser mode. | `workspaceRoot` (*optional*), `mode` (*optional*: `"auto"`, `"in_chat"`, `"browser"`), `compact` (*optional* boolean), `port` (*optional* number), `strictPort` (*optional* boolean), `autoOpen` (*optional* boolean) |
| **`auto_elicit_session_knowledge`** | Audits uncommitted working tree diffs, transcripts, commands, and errors to propose session-end memory candidates. | `workspaceRoot`, `transcript`, `userFeedback`, `recentCommands`, `errorLogs` (*all optional*) |
| **`detect_contradictions_and_drift`** | Audits active memories for semantic contradictions and codebase drift (missing files, runtime mismatches, staleness). | `workspaceRoot` (*optional*), `domain` (*optional*), `threshold` (*optional*) |
| **`record_memory_efficacy`** | Records verification feedback and efficacy telemetry (`test_pass`, `test_fail`, `applied`, `apply`, `recall`) scoped to the memory partition. | `slug` (*required*), `feedbackType` (*required*), `workspaceRoot` (*optional*), `layer` (*optional*), `teamSlug` (*optional*), `details` (*optional* object) |
| **`correlate_test_efficacy`** | Closed-loop test verification hook correlating command exit codes and output with recently applied/recalled memories. | `exitCode` (*required* number), `command`, `stdout`, `stderr`, `slugs`, `workspaceRoot` (*optional*) |
| **`manage_team_repositories`** | Manages multi-team knowledge repositories by slug. Supports registering, activating, deactivating, removing, and pulling team repos. | `action` (*required*: `"list"`, `"add"`, `"activate"`, `"deactivate"`, `"remove"`, `"sync"`), `slug`, `url`, `name`, `cleanDisk` |
| **`apply_memory_patch`** | Atomically updates memory frontmatters and directional graph links (`related:`, `overrides:`) on disk from a Memory Studio patch, then re-synchronizes SQLite. | `patch` (*required* object) |
| **`audit_team_conflicts`** | Audits Private overrides vs active Team repositories for divergence conflicts with 3-way diff summaries. | `workspaceRoot` (*optional*) |
| **`resolve_team_conflict`** | Resolves a detected team memory divergence using `"adopt_team"`, `"keep_private"`, or `"merge_both"` and refreshes the SQLite index. | `slug` (*required*), `resolution` (*required*), `privateSlug`, `privatePath`, `mergedContent`, `mergedFrontmatter` |
| **`dream_memory_consolidation`** | Clusters semantically overlapping memories across layers to propose defragmentation and synthesis consolidations. | `domain`, `threshold`, `workspaceRoot` (*all optional*) |

---

## 🔄 Lifecycle Hooks (`SessionStart` & `SessionEnd`)

1. **`SessionStart` (`bin/session-start.js` & `bin/claude-rules.js`):**
   - Reads `settings.json`.
   - Executes non-blocking `git pull --ff-only` on configured private and active team remotes with strict network/SSH guards (`timeout: 4000` ms per repo with a 7s overall pull budget, `GIT_TERMINAL_PROMPT=0`, `GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=3"`).
   - Alerts if a Team clone is on a promotion branch or behind upstream, or if entries are stale (`verified` > 180 days).
   - Audits the Private layer for uncommitted Git modifications.
   - Injects memory counts per layer, active domain breakdown, and operational recall/capture directives into session context (with `bin/claude-rules.js` injecting `rules/AGENTS.md` on Claude Code within its separate 10,000-char stdout budget).

2. **`SessionEnd` Sentinel (`bin/session-end.js`):**
   - Fires exclusively upon session wrap-up / termination (mapped to `SessionEnd` to eliminate alert fatigue during normal user interrupts).
   - Audits uncommitted workspace modifications.
   - If files were changed without new memory recorded, injects an auto-elicitation reminder prompting the agent to preserve tacit decisions via `/kc-elicit` or `save_memory_entry`.

---

## ⚡ Unified Skills & Slash Commands

Knowledge Capture uses a unified, skills-first architecture across Antigravity and Claude Code. Every action is backed by a native skill in `skills/`, eliminating duplicate wrappers.

### User-Facing Skills (`user-invocable: true`)
These skills appear directly in the user's slash command palette:

| Slash Command / Skill | Arguments | Description |
| :--- | :--- | :--- |
| **`/kc-init`** | None | Scaffolds directory layout, tests remote Git connectivity (`git ls-remote`), and configures multi-team repositories and private stores in `settings.json`. |
| **`/kc-bootstrap`** | None | Scans project ADRs, CI workflows, linters, Dockerfiles, and contribution guides to auto-discover and bootstrap Workspace memory rules. |
| **`/kc-elicit`** | None | Audits uncommitted workspace diffs to auto-synthesize and propose session-end memories before closing. |
| **`/kc-drift`** | `[domain]` | Runs the Semantic Contradiction & Codebase Drift Detection Engine across memories to discover conflicting directives and outdated rules. |
| **`/kc-dream`** | `[domain] [threshold]` | Clusters semantically overlapping memories using multi-vector embeddings and proposes consolidated master architectural guidelines. |
| **`/kc-studio`** | `[port]` | Launches the interactive standalone Knowledge Capture Studio in your local browser with direct 1-click browser-to-disk auto-save persistence (`POST /api/patch`). |
| **`/kc-graph`** | None | Generates the interactive Bidirectional Memory Studio HTML canvas with D3 force physics, Connect Mode (edge drawing), and Quick Edit Drawer. |
| **`/kc-status`** | None | Prints detailed health, active domain breakdown, stale entry counts (`verified` > 180 days), multi-team repository status, and uncommitted modifications across layers. |
| **`/kc-pull`** | `[team\|private\|all\|<slug>]` | Fast-forwards the local private store or configured team memory repositories from their remote upstreams. |
| **`/kc-commit`** | `[message]` | Audits private memory for sensitive credentials, validates upstream remotes, commits pending changes, and pushes to Git. |
| **`/kc-promote`** | `[slug]` | Creates an isolated branch (`promote/<date>-<slug>`), scrubs personal context, halts for developer diff inspection, and prepares a GitHub PR. |
| **`/kc-archeology`** | `[maxCommits]` | Mines Git history, revert commits, and bug fixes to discover undocumented tacit knowledge and workarounds. |
| **`/kc-consolidate`**| `[scope\|domain]` | Runs a 4-point **"Lint & Dream"** pass: merges fragmented/co-triggered slugs, prunes orphaned overrides or redundant private copies, repairs broken `related` graph links, and refreshes stale (>180d) or conflicting entries. |
| **`/kc-update`** | None | Audits upstream releases and safely executes autonomous plugin updates across source and copy install modes. |

---

## 🖥️ User-Invokable CLI Scripts & Flags

For automation, headless CI runs, or terminal workflows:

- **`node ./bin/studio.js`**: Standalone interactive Memory Studio web server with direct browser auto-save:
  - `--port, -p <number>`: Port to bind (default: `4242`, auto-increments if port is busy).
  - `--host, -h <string>`: Host to bind (default: `127.0.0.1`).
  - `--workspace, -w <path>`: Workspace directory root (default: current working directory).
  - `--no-open`: Skip automatic browser launch (useful for remote sessions or headless automation).
  - `--strict-port`: Fail immediately instead of scanning next available port.
- **`node ./bin/setup.js`**: Setup & initialization utility:
  - `--private-url <url>`: Configure personal private memory repository URL.
  - `--team-repo-url <url>`: Configure team shared repository URL (auto-derives slug as `<org_id>-<repo_slug>` if omitted).
  - `--team-repo-slug <slug>`: Explicit slug identifier for the team repository.
  - `--activate-team <slug>`: Activate an existing team repository.
  - `--deactivate-team <slug>`: Deactivate an existing team repository.
  - `--remove-team <slug>`: Remove a team repository configuration.
  - `--embedding-engine <onnx|heuristic>`: Configure semantic vector embedding engine (`onnx` 384-d or `heuristic` 128-d).
  - `--no-install`: Skip automatic dependency installation.
- **`node ./bin/status.js [--workspace <path>] [--json]`**: Prints formatted memory statistics, domain breakdowns, and Git health (or machine-readable JSON with `--json`).
- **`node ./bin/pull.js [--workspace <path>] [team|private|all|<slug>]`**: Fast-forwards local Git clones from remote upstreams.
- **`npm run sync-manifests [-- --check]`** *(from monorepo root)*: Synchronizes plugin manifests and validates zero configuration drift across Antigravity and Claude Code.

---

## 🎨 Interactive Memory Studio Architecture (Standalone CLI & Direct Browser Saving)

Knowledge Capture offers a **zero-friction, standalone visual studio experience** via `node ./bin/studio.js` (or `/kc-studio`):

### ⚡ Zero-Friction Direct Browser Persistence (Standalone CLI Mode)
When running `node ./bin/studio.js`:
- **Native Zero-Dependency Server:** Spawns a lightweight local HTTP server powered by Node.js built-in `node:http`. The MCP server remains a pure, lean `stdio` process without background daemons.
- **Direct 1-Click Save:** When you edit node properties in the Quick Edit Drawer (domain, type, trigger description, verified date) or draw connections in Connect Mode, the UI activates the **"💾 Save to Disk"** button.
- **Real-Time Endpoint (`POST /api/patch`):** Clicking "Save to Disk" fires a JSON patch request directly to the local server. The server invokes `applyMemoryPatch()` to atomically mutate markdown files on disk (`atomicWriteFileSync`) and triggers an immediate SQLite FTS5 re-index (`syncSqliteIndex()`) with instant visual toast feedback.
- **Real-Time Graph Endpoint (`GET /api/graph`):** Exposes live graph datasets for developer tools and extensions.

### 🌐 Standalone Canvas Artifact (Offline / Webview Mode)
When running `/kc-graph` or calling `generate_knowledge_graph_html`:
- Outputs a self-contained `.html` artifact that runs 100% client-side in the browser or IDE preview pane via `file://`.
- In offline file mode, changes can be exported via the **"Patch JSON"** review modal and applied via the `apply_memory_patch` MCP tool.

### Autonomous Agent-Only Skills (`user-invocable: false`)
These skills are hidden from the user's slash command palette and run autonomously during agent execution:

- **`kc-capture` (Full-Envelope Repurposing & Co-Triggered Defragmentation):**
  - Always runs a mandatory `get_memory_summary(layer="all")` pre-scan before proposing candidates.
  - Prioritizes **Full-Envelope Repurposing** (`EXTEND` / `REPURPOSE-SLUG` / `MERGE`) over creating fragmented sibling files or blindly appending body paragraphs—evolving the **slug** (`old-slug -> new-slug`), expanding the **trigger description** (`description:`), and synthesizing the **Markdown body** together.
  - Performs **Co-Triggered Fragmentation Detection** during candidate determination: if 2+ memories from the same `domain` or layer were recalled together during the session (or address tightly coupled facets of one concept in the index), proposes merging them (`MERGE`) into a single unified guide with an expanded trigger description.
  - Automatically re-wires `related: [...]` and `overrides:` references across `Workspace` and `Private` when renaming/merging a slug (or sets `overrides: <team-slug>` in `Private` when expanding a read-only `Team` rule).
- **`kc-recall` (Domain Filtering & 1-Hop Graph Traversal):**
  - Consults `get_memory_summary` (with optional `domain` and `query` filters) before complex tasks and traverses the 1-hop `Related Memories Available` footer returned by `get_memory_content` with zero mid-task token overhead.

---

## 📝 Memory File Schema

Every memory entry remains a flat `<slug>.md` file within its layer directory (preserving deterministic `overrides` and `related` resolution). Existing `.md` files without `domain` or `related` remain 100% backward-compatible and default to `domain: "general"` and `related: []`.

```markdown
---
name: k8s-hpa-scaling-governance
type: platform-fact
domain: kubernetes
description: When configuring horizontal pod autoscalers, stabilization windows, or PodDisruptionBudget scaling alignment
verified: 2026-11-01
overrides: team-hpa-default
related: [k8s-pdb-configuration, helm-values-schema]
---

# Kubernetes HPA Scaling & Stabilization Governance

Prevent pod thrashing during intermittent traffic spikes by specifying a stabilization window and aligning replica floors with PodDisruptionBudgets.

## Why
Default Kubernetes HPA behaviors scale down replicas rapidly after brief traffic lulls, causing subsequent spikes to hit unready pods or violate PDB budgets during node drains.

## How to apply
In your Helm values or Deployment manifest:
```yaml
behavior:
  scaleDown:
    stabilizationWindowSeconds: 300
```

---

## 🔒 Privacy & Security Controls

1. **Mandatory Approval on Capture:** Claude/Antigravity will NEVER write memory candidates to disk without explicit developer confirmation in chat.
2. **Local Review Before Promotion:** Team memory changes are staged on a branch (`promote/<date>-<slug>`). The agent stops and gives the developer a local `git diff` command to inspect before opening a PR.
3. **Automated Sanitization:** Promotion scrubs usernames, machine paths (`C:\Users\...`), ticket IDs, and first-person phrasing.
4. **Credential Audit on Commit:** `/kc-commit` checks the diff for tokens, private keys, and passwords before staging or pushing.
