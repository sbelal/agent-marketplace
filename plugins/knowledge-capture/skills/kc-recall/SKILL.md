---
name: kc-recall
description: >
  Recall relevant persistent memory guidelines, domain rules, and 1-hop related graph links.
  Use at the start of complex tasks, before the first reply, or after context compaction.
user-invocable: false
disable-slash-command: true
---

# Skill: Knowledge Recall (`kc-recall`)

Retrieve past engineering guidelines and team conventions relevant to the active task using MCP tools with minimal token overhead.

## Workflow

### 1. Size-Aware Memory Scan (`get_memory_summary` or `search_memories`)
Check the active memory count reported by `SessionStart` (or `get_layer_statistics`):
- **When `totalActive <= 50`:** Call **`get_memory_summary(layer="all", format="compact")`** for a complete, low-token compact index (~15–20 tokens/entry) with zero false negatives.
- **When `totalActive > 50` (Bounded Mode):** Do **not** dump `get_memory_summary(layer="all")`. Identify the task's domain(s) from the `Active Domains` list and call **`search_memories`** with:
  - `domains: ["<detected-domain>", ...]` — automatically lists all `always_load: true` compact cards for those domains (plus `general`).
  - `queries: ["<aspect-1>", "<aspect-2>"]` (2–3 orthogonal queries covering domain, tool/runtime, and operation) fused via Reciprocal Rank Fusion (RRF) in a single call.
  - `format: "compact"`, `limit: 12` (or up to `15`), and optional `minConfidence`.
  - If `truncated: true`, narrow with a domain-scoped `get_memory_summary(domain="<domain>", format="compact")`.

### 2. Match Active Context & Traverse 1-Hop Graph (`get_memory_content`)
Evaluate whether any candidate memory `slug` or `Trigger / Description` directly relates to the current task or problem:
- Invoke `get_memory_content` (with a single `slug` or batch `slugs: [...]`) to retrieve the full guideline body and actionable instructions.
- Inspect the `### Related Memories Available (1-Hop Graph)` footer appended at the bottom of the returned content. If a 1-hop linked memory is directly relevant to the task, fetch it via `get_memory_content` as well.
- Do not load guidelines that are unrelated to the current task.

### 3. Apply Silently
Incorporate the retrieved facts, conventions, and gotchas directly into your solution without unnecessary narration or mid-task overhead. (Any evaluation of co-triggered or fragmented memories is deferred to `kc-capture` during end-of-task candidate determination.)
