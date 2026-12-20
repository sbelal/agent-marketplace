---
name: kc-drift
description: Run the deterministic Codebase Drift & Overlapping-Pair Audit across Workspace, Private, and Team memory layers, then adjudicate semantic contradictions on the host agent. Triggered by /kc-drift or requests like "check memory drift" or "detect contradictory rules".
user-invocable: true
---

# Skill: Codebase Drift & Semantic Contradiction Audit (`/kc-drift`)

This skill pairs deterministic filesystem, frontmatter, and vector-overlap checks from the MCP server with host-agent semantic contradiction adjudication.

---

## Workflow

### 1. Execute Deterministic Drift & Overlap Audit (`detect_contradictions_and_drift`)
Call the MCP tool **`detect_contradictions_and_drift()`**:
- Optionally pass `domain` (e.g., `domain="kubernetes"`) and/or `threshold` (in `[0.0, 1.0]`, default `0.65`).
- The MCP tool deterministically detects:
  - **Codebase & Structural Drifts (`drifts`):** `staleness_drift` (>180 days), `missing_verification`, `invalid_verification`, `dangling_override_drift`, `broken_related_link`, `referenced_file_missing`, and `runtime_engine_drift` (Node version mismatch against `package.json` / `.nvmrc`).
  - **High-Overlap Candidate Pairs (`overlapping_pairs`):** Pairs of unshadowed memories with high vector similarity and no explicit `overrides:`, accompanied by exact `trigger_similarity`, `content_similarity`, and `embedding_provider`.

### 2. Adjudicate Semantic Contradictions on Host Agent
For each entry in `overlapping_pairs`:
1. Call `get_memory_content(slugs=[pair.slug_a, pair.slug_b])` to read the complete rules.
2. Determine semantically whether the pair represents a genuine **contradiction**, a **redundant fragmentation** candidate for `/kc-consolidate`, or **complementary orthogonal rules** (no conflict).

### 3. Present Findings & Guide Remediation
Format verified drifts and confirmed semantic contradictions clearly:
- **For Confirmed Contradictions:** Propose declaring `overrides: <lower-tier-slug>` in the higher-tier memory (cross-layer) or merging via `merge_memory_entries` (same-layer).
- **For Drifts:** Propose updating or pruning obsolete memories via `save_memory_entry` or `delete_memory_entry` after explicit user confirmation.
