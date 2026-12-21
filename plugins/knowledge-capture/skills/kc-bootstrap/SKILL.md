---
name: kc-bootstrap
description: Discover repository conventions, tooling constraints, and historical bug-fix/revert gotchas via deterministic governance file inventory and optional Git commit signal mining, inspect discovered files or commits on the host agent, and propose grounded persistent memories. Triggered by /kc-bootstrap [files|history|all] [maxCommits] or requests like "bootstrap memories", "scan repo for conventions", "mine git history", "find past gotchas in commits", or "knowledge archeology".
user-invocable: true
---

# Skill: Repository Knowledge Bootstrapping & History Discovery (`/kc-bootstrap`)

This skill combines deterministic MCP discovery scanners (`bootstrap_workspace_memories` and `mine_git_history_memories`) with host-agent file and commit diff inspection to propose grounded, verified memories from repository governance files and Git history.

---

## Workflow

### 1. Identify Discovery Mode & Pre-Scan Existing Memories
Parse optional arguments from `/kc-bootstrap [files|history|all] [maxCommits]`:
- **`files` *(default)*:** Scans institutional configuration and documentation files (`ADRs`, CI/CD workflows, linters, Docker/Kubernetes configs, runtime specs, contribution guides).
- **`history`:** Mines repository Git commit history for reverts, bug fixes, hotfixes, workarounds, and resource/concurrency lessons (`maxCommits` integer `1..500`, default `100`).
- **`all`:** Runs both static governance file discovery and Git commit history mining in one onboarding pass.

Pre-scan existing guidelines via `get_memory_summary(layer="all", format="compact")` (or `search_memories` when `totalActive > 50`) to avoid proposing rules already codified in memory.

### 2. Run Deterministic Discovery Scanners
- **If mode is `files` or `all`:** Call **`bootstrap_workspace_memories()`**. It returns a deterministic inventory:
  - `discoveredArtifacts`: relative `path`, `category` (`adr`, `ci-cd`, `linter`, `runtime`, `container`, `docs`), `suggestedDomain`, `sizeBytes`, and extracted `heading` (for Markdown files).
  - `existingWorkspaceSlugs`: slugs already stored in `.agents/rules/memory/`.
- **If mode is `history` or `all`:** Call **`mine_git_history_memories({ maxCommits, limit: 10 })`** (valid bounds: `maxCommits` `1..500`, `limit` `1..50`). It returns ranked commit signal records (`hash`, `shortHash`, `author`, `date`, `subject`, `body`, `matchedSignals`, `signalScore`).

### 3. Inspect Discovered Artifacts & Commits on Host Agent
1. **Static Files:** Read relevant discovered files directly to extract actual repo-specific commands, compiler flags, CI gates, runtime constraints, and architectural boundaries. Never invent generic textbook advice.
2. **Git History Commits:** For top-signal commits, inspect actual changes via `git show --stat <hash>` (and targeted diff hunks) to verify the true root cause and durable prevention rule.
3. Assign accurate `layer` (`workspace` for repo-specific conventions; `workspace` or `private` for cross-repo historical gotchas), `slug`, `domain`, `type` (`convention` | `tool-gotcha` | `platform-fact`), optional `always_load`, one-line trigger `description`, `why`, and actionable `howToApply`.

### 4. Present Standardized Candidate Approval Table & Halt
Present grounded proposals in chat:

```markdown
### 🚀 Discovered Repository Knowledge Candidates

| Action | Layer | Target Slug (Old -> New) | Domain | Always-Load | Updated Trigger / Rationale | Source / Related |
| :--- | :---: | :--- | :---: | :---: | :--- | :--- |
| `CREATE` | `workspace` | `<slug>` | `<domain>` | `false` | When ... | `<artifact-path or shortHash>` |
| `EXTEND` | `workspace` | `<existing-slug>` | `<domain>` | `true` | **New Trigger:** When ... | `<artifact-path or shortHash>` |
```

**Mandatory Halt:** Wait for explicit developer authorization before writing any memory files to disk.

### 5. Persist Approved Candidates via MCP Tool
Upon developer confirmation:
1. For each approved candidate, call `save_memory_entry` with explicit `layer`, `slug`, `type`, `domain`, `always_load`, `description`, `title`, `why`, `howToApply`, and `verified`.
2. Confirm persisted memories and remind the developer to commit `.agents/rules/memory/` to Git (for Workspace memories) or run `/kc-commit` (for Private memories).
