---
name: syran-status
description: Inspect the live MCP liveness, installed version, registered deterministic tools, and hook-budget checks of the Syran Logic Officer plugin.
user-invocable: true
---

# Syran Persona Status Inspection

This procedure audits the live runtime health of the `syran-logic` MCP server and its deterministic filesystem checks across Antigravity and Claude Code.

---

## Execution Workflow

1. **Query MCP Tool:**
   - Call `syran_get_status()` via the `syran-logic` MCP server.

2. **Present Verified Operational Report:**
   Render strictly the verified fields returned by `syran_get_status()` without fabricating uncomputed claims or using contractions:
   ```markdown
   ### 🖖 Syran Logic Officer Runtime Status

   - **Server:** `syran-logic`
   - **Liveness (`ok`):** [Affirmative / Negative]
   - **Version:** `[version]` (from `plugin.json`)
   - **Node Runtime:** `[node_version]`
   - **Active MCP Tools:** `[active_tools]`
   - **Manifest Check (`plugin.json`):** exists=`[exists]`, valid_json=`[valid_json]`
   - **Directives Check (`rules/AGENTS.md`):** `[char_count]` / `[hook_char_limit]` chars (`within_hook_budget`: `[within_hook_budget]`)

   Standing by for your command, Captain.
   ```
