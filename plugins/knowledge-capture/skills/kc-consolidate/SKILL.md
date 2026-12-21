---
name: kc-consolidate
description: Execute a comprehensive memory audit and consolidation pass combining deterministic drift/contradiction detection, multi-vector dream clustering, broken link repair, staleness refresh, and always_load governance. Triggered by /kc-consolidate [scope|domain] [threshold] [--audit-only] or requests like "check memory drift", "detect contradictory rules", "dream consolidation", or "consolidate memories".
user-invocable: true
---

# Consolidate, Drift Audit & Dream Memory (`/kc-consolidate`)

This skill pairs deterministic MCP analysis (`detect_contradictions_and_drift` and `dream_memory_consolidation`) with host-agent semantic adjudication and synthesis to resolve codebase drift, adjudicate contradictions, merge fragmented clusters, repair broken graph links, and optimize `always_load` allocations.

## Workflow

### 1. Identify Scope, Mode & Baseline Statistics
Parse optional arguments from `/kc-consolidate [scope|domain] [threshold] [--audit-only]`:
- **Scope / Layer:** `private` (default write target, resolved via `get_layer_statistics().paths.private`), `workspace` (`.agents/rules/memory/`), `team` (read-only locally via `manage_team_repositories({ action: 'list' })`; updated via `/kc-promote`), or a specific **`domain`** filter (e.g., `kubernetes`, `terraform`, `go`).
- **Similarity Threshold (Optional):** Finite cosine similarity threshold in `[0.0, 1.0]` (default: `0.65`).
- **Audit-Only Mode (`--audit-only`):** When passed explicitly—or when the user only requests a drift/contradiction health check—report verified findings without proposing or executing mutations.

Call `get_layer_statistics` (and `get_memory_summary(layer="all", format="compact")` when `totalActive <= 50`) to inspect active domain counts, staleness counts, and `alwaysLoad` usage.

### 2. Run Deterministic Drift, Overlap & Dream Clustering Engines
Invoke both deterministic MCP audit tools (passing optional `domain` and `threshold`):

1. **`detect_contradictions_and_drift({ domain, threshold })`** — surfaces deterministic facts:
   - **`drifts`:** `staleness_drift` (>180 days), `missing_verification`, `invalid_verification`, `dangling_override_drift`, `broken_related_link`, `referenced_file_missing`, and `runtime_engine_drift` (Node version mismatch against `package.json` / `.nvmrc`).
   - **`overlapping_pairs`:** Unshadowed memory pairs with high vector similarity and no explicit `overrides:`, accompanied by exact `trigger_similarity`, `content_similarity`, and `embedding_provider`.
2. **`dream_memory_consolidation({ domain, threshold })`** — surfaces deterministic clustering and telemetry:
   - **`embeddingProvider` & `thresholdUsed`:** Exact vector provider (`onnx-384`, `heuristic-128`, or `heuristic-384`) and threshold applied.
   - **`clusters`:** Same-layer writable clusters (`memberSlugs`, `members` with `byteLength`, `verified`, `alwaysLoad`, `trigger`, exact `similarityStats`, `preserveAlwaysLoad`, `related`, `overrides`).
   - **`alwaysLoadRecommendations`:** Telemetry-driven `promote`, `demote`, and `overCapDomains` recommendations enforcing hard caps (`20`/domain, `10` for `general`).

### 3. Host-Agent Semantic Adjudication & Consolidation Synthesis
For every `overlapping_pair` and `cluster`, load full entry bodies via `get_memory_content(slugs=[...])` and evaluate across all 5 audit dimensions:

1. **Fragmented / Overlapping Clusters (`MERGE & REPURPOSE`):**
   - For same-layer writable clusters covering tightly coupled facets of one concept, author a cohesive consolidated `targetSlug`, expanded one-line `description:` trigger, and deduplicated Markdown body (`# Title`, `## Why`, `## How to apply`).
2. **Semantic Contradictions (`DECLARE-OVERRIDE` / `MERGE`):**
   - Distinguish genuine contradictions from complementary orthogonal rules (no conflict) or redundant fragmentation.
   - For confirmed cross-layer contradictions, propose declaring `overrides: <lower-tier-slug>` in the higher-tier rule; for same-layer contradictions, propose unifying via `merge_memory_entries`.
3. **Orphaned Overrides & Redundant Private Copies (`PRUNE-REDUNDANT`):**
   - Flag `Private` entries with `dangling_override_drift` or entries already promoted identically to `Team`.
4. **Broken Graph Links, Codebase Drift & Staleness (`REWIRE-LINK` / `REFRESH` / `PRUNE`):**
   - Resolve `broken_related_link`, `referenced_file_missing`, `runtime_engine_drift`, and `staleness_drift` (>180d or missing/invalid `verified`).
5. **Always-Load Governance (`PROMOTE-ALWAYS-LOAD` / `DEMOTE-ALWAYS-LOAD`):**
   - Review `alwaysLoadRecommendations` and `get_layer_statistics().alwaysLoad` to promote high-efficacy domain invariants, demote stale/unused `always_load` rules, or merge rules when a domain approaches its cap (`20`/domain, `10` for `general`).

*(If `--audit-only` or a read-only drift check was requested, present the structured findings report and conclude without writing files.)*

### 4. Present Standardized Approval Table & Halt
Present all proposed mutations in chat before modifying any files:

```markdown
### 🧹 Memory Consolidation & Audit Plan (Scope: Private / Domain: kubernetes)

| Action | Layer | Target Slug (Old -> New) | Domain | Always-Load | Updated Trigger / Rationale | Source / Related |
| :--- | :---: | :--- | :---: | :---: | :--- | :--- |
| `MERGE` | `private` | `k8s-hpa-downscaling + k8s-hpa-cpu-targets -> k8s-hpa-scaling-governance` | `kubernetes` | `true` | **New Trigger:** When configuring HPA stabilization windows, CPU targets, or PDB scaling alignment | `k8s-hpa-downscaling.md`, `k8s-hpa-cpu-targets.md` |
| `DECLARE-OVERRIDE` | `private` | `helm-oci-auth` | `kubernetes` | `false` | Overrides conflicting Team baseline (`overrides: team-helm-oci-auth`) | `team/team-helm-oci-auth.md` |
| `REWIRE-LINK` | `private` | `eks-irsa-trust-policy` | `kubernetes` | `false` | Update broken link `k8s-hpa-downscaling` -> `k8s-hpa-scaling-governance` | `[k8s-hpa-scaling-governance]` |
| `PRUNE` | `private` | `node-v14-dns-bug` | `general` | `false` | `staleness_drift` (`verified: 2025-01-10`, >180d old; Node 14 EOL) | `private/node-v14-dns-bug.md` |
```

**Mandatory Halt:** Ask: *"Do you approve executing these consolidation and audit actions?"*
Wait for explicit developer confirmation before modifying or deleting any memory file.

### 5. Execute Approved Operations via MCP Tools
Upon developer confirmation:
1. **For Merges:** Call `merge_memory_entries(layer, targetSlug, sourceSlugs, title, why, howToApply, type, domain, always_load, description, related, overrides)` (atomically writes target, removes source files, and re-wires incoming references).
2. **For Pruning / Deletions:** Call `delete_memory_entry(layer, slug)` (removes file and cleans dangling references).
3. **For Refreshes, Link Rewrites, Overrides, or `always_load` Updates:** Call `save_memory_entry(...)` with explicit `type`, `domain`, `always_load`, and refreshed `verified: YYYY-MM-DD`.
4. Verify updated index state via `get_layer_statistics` and remind the developer:
   - **Private layer:** Run `/kc-commit` to review, commit, and push changes.
   - **Workspace layer:** Stage and commit `.agents/rules/memory/` in Git.
   - **Team layer:** Stage changes via `/kc-promote` on an isolated `promote/<date>-<slug>` branch.
