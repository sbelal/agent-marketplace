---
name: kc-dream
description: Execute automated "Memory Dreaming" & Consolidation to discover overlapping or fragmented memories via deterministic vector clustering and telemetry recommendations, then synthesize unified master architectural guidelines on the host agent. Triggered by /kc-dream [domain|threshold].
user-invocable: true
---

# Memory Dreaming & Consolidation (`/kc-dream`)

This skill pairs deterministic multi-vector clustering from the MCP server with host-agent semantic synthesis to consolidate overlapping rules, optimize `always_load` allocations, and eliminate memory fragmentation.

## Workflow

### 1. Identify Scope & Clustering Parameters
Determine the dream scope and optional threshold from user input (`/kc-dream [domain] [threshold]`):
- **Domain Filter (Optional):** Restricts clustering to a single domain (e.g., `kubernetes`, `terraform`, `go`, `ci-cd`).
- **Similarity Threshold (Optional):** Finite cosine similarity threshold in `[0.0, 1.0]` (default: `0.65`).

### 2. Run Deterministic Clustering & Telemetry Audit (`dream_memory_consolidation`)
Invoke the MCP tool:
```json
{
  "name": "dream_memory_consolidation",
  "arguments": {
    "domain": "<optional-domain>",
    "threshold": 0.65
  }
}
```

The MCP tool returns strictly deterministic facts:
1. **`embeddingProvider` & `thresholdUsed`:** Exact vector provider (`onnx-384`, `heuristic-128`, or `heuristic-384`) and threshold applied.
2. **`clusters`:** Same-layer writable clusters containing `memberSlugs`, `members` (with `byteLength`, `verified`, `alwaysLoad`, `trigger`), exact `similarityStats` (`minTriggerSim`, `maxTriggerSim`, `maxContentSim`), `preserveAlwaysLoad`, `related`, and `overrides`.
3. **`alwaysLoadRecommendations`:** Usage and verified/unverified efficacy telemetry recommendations (`promote`, `demote`, `overCapDomains`) respecting hard caps (`20`/domain, `10` for `general`).

### 3. Synthesize Master Proposals on Host Agent
For each discovered cluster:
1. Load full bodies of all `memberSlugs` via `get_memory_content(slugs=cluster.memberSlugs)`.
2. Author a coherent consolidated `targetSlug`, expanded one-line `description` trigger, and deduplicated Markdown body (`# Title`, `## Why`, `## How to apply`) on the host agent.
3. Present the proposed consolidations and `alwaysLoadRecommendations` clearly in a review table.

### 4. Await User Confirmation & Apply
Ask the user:
> *"Do you approve consolidating these memory clusters and applying the `always_load` updates?"*

Upon user approval:
1. For same-layer writable clusters (`workspace` or `private`), execute `merge_memory_entries(layer, targetSlug, sourceSlugs, type, domain, description, body, always_load, related, overrides)`.
2. For `always_load` promotions/demotions, update entries via `save_memory_entry` with explicit `type` and `domain`.
3. Verify index state via `get_layer_statistics` or `search_memories`.
