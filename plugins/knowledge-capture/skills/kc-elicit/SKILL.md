---
name: kc-elicit
description: Audit uncommitted working tree diffs, modified files, and live session context on the host agent to elicit and propose durable session-end memory candidates before context loss or session wrap-up. Triggered by /kc-elicit or requests like "elicit session memories" or "wrap up session knowledge".
user-invocable: true
---

# Skill: Session-End Knowledge Elicitation (`/kc-elicit`)

This skill performs host-agent semantic elicitation over uncommitted working-tree diffs, zero-code debugging breakthroughs, and user preferences ("ways of working") before a session concludes or conversation context is compacted.

---

## Workflow

### 1. Gather Deterministic Workspace & Memory State
1. Inspect active working-tree changes directly via `git status --short` and `git diff --stat` (or `git diff` on key changed files).
2. Review the current session conversation for durable user corrections, workflow preferences, and zero-code tool/environment breakthroughs.
3. Cross-check existing guidelines via `get_memory_summary(layer="all", format="compact")` (or `search_memories` when `totalActive > 50`) to prioritize **Full-Envelope Repurposing** (`EXTEND` / `REPURPOSE-SLUG` / `MERGE`) over creating fragmented duplicates.

### 2. Present Elicitation Review to Developer
Synthesize only high-value, repo-grounded or session-verified proposals (never generic boilerplate):

```markdown
### 💡 Session-End Knowledge Elicitation Review

| Action | Target Slug (Old -> New) | Layer | Domain | Type | Proposed Trigger Description |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `CREATE` | `<kebab-case-slug>` | `workspace` | `<domain>` | `convention` | When ... |
| `EXTEND` | `<existing-slug>` | `private` | `<domain>` | `tool-gotcha` | When ... |
```

**Mandatory Halt:** Ask the developer:
> *"Would you like to persist any of these session memory candidates into Workspace (`.agents/rules/memory/`) or Private storage?"*
> Wait for explicit approval before writing or modifying any memory file.

### 3. Persist Approved Memories via MCP Tool
Upon developer confirmation:
1. Call `save_memory_entry` (with explicit `layer`, `slug`, `type`, `domain`, `description`, `title`, `why`, `howToApply`) or `merge_memory_entries` for each approved item.
2. Confirm persistence and remind the developer to run `/kc-commit` (for Private memory) or stage `.agents/rules/memory/` (for Workspace memory).
