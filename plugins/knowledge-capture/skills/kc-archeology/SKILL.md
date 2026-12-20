---
name: kc-archeology
description: Mine repository Git commit history, revert messages, and bug fixes via deterministic commit signal scanning, inspect commit diffs on the host agent, and propose verified memory candidates. Triggered by /kc-archeology or requests like "mine git history", "find past gotchas in commits", or "knowledge archeology".
user-invocable: true
---

# Skill: Historical Tacit Knowledge Archeology (`/kc-archeology`)

This skill combines deterministic Git log signal scanning from the MCP server with host-agent diff inspection to uncover real, verified gotchas, workarounds, and regression lessons.

---

## Workflow

### 1. Pre-Scan Existing Memories (`get_memory_summary`)
Invoke `get_memory_summary(layer="all", format="compact")` to avoid proposing rules already codified in memory.

### 2. Scan Git Commit Signals (`mine_git_history_memories`)
Call **`mine_git_history_memories(maxCommits=100, limit=10)`** (valid bounds: `maxCommits` `1..500`, `limit` `1..50`).
It returns deterministic commit records ranked by signal score (`hash`, `shortHash`, `author`, `date`, `subject`, `body`, `matchedSignals`, `signalScore`).

### 3. Inspect Top Commits & Synthesize Grounded Proposals (Host Agent)
1. For the highest-signal commits, inspect actual changes via `git show --stat <hash>` (and targeted diff hunks) to verify the real root cause and durable prevention rule.
2. Assign accurate `slug`, `domain`, `type` (`convention` | `tool-gotcha` | `platform-fact`), one-line trigger `description`, `why`, and actionable `howToApply`.

### 4. Present Approval Table & Halt
Present discovered candidates in a table (`Action | Target Slug | Domain | Type | Trigger Description | Source Commit`) and wait for explicit developer confirmation before writing files.

### 5. Persist Approved Candidates via MCP Tool
For each approved entry, call `save_memory_entry` with explicit `layer` (`workspace` or `private`), `slug`, `type`, `domain`, `description`, `title`, `why`, `howToApply`, and `verified`.
