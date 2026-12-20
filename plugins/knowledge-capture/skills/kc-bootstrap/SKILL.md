---
name: kc-bootstrap
description: Scan repository ADRs, CI/CD workflows, linters, Docker/Kubernetes configs, and contribution guidelines via deterministic file inventory, read the discovered files on the host agent, and propose grounded Workspace-scoped persistent memories. Triggered by /kc-bootstrap or requests like "bootstrap memories" or "scan repo for conventions".
user-invocable: true
---

# Skill: Repository Knowledge Bootstrapping (`/kc-bootstrap`)

This skill discovers institutional configuration and documentation files in the current workspace, inspects their real contents on the host agent, and proposes accurate **Workspace** layer memories (`.agents/rules/memory/*.md`).

---

## Workflow

### 1. Discover Governance & Tooling Inventory (`bootstrap_workspace_memories`)
Call the MCP tool **`bootstrap_workspace_memories()`**. It returns a pure deterministic inventory:
- `discoveredArtifacts`: relative `path`, `category` (`adr`, `ci-cd`, `linter`, `runtime`, `container`, `docs`), `suggestedDomain`, `sizeBytes`, and extracted `heading` (for Markdown files).
- `existingWorkspaceSlugs`: slugs already stored in `.agents/rules/memory/`.

### 2. Read Discovered Files & Author Grounded Proposals (Host Agent)
1. Inspect the relevant discovered files directly (using file-reading tools) to extract actual repo-specific commands, compiler flags, CI gates, runtime constraints, and architectural boundaries. Never invent generic textbook advice.
2. Cross-check against `get_memory_summary(layer="workspace")` to avoid duplicating existing workspace rules.

### 3. Present Candidate Approval Table & Halt
Present the grounded proposals in chat:

```markdown
### 🚀 Discovered Repository Conventions for Workspace Bootstrapping

| Action | Target Slug | Domain | Type | Trigger Description | Source Artifact |
| :--- | :--- | :---: | :---: | :--- | :--- |
| `BOOTSTRAP-CREATE` | `<slug>` | `<domain>` | `<type>` | When ... | `<path>` |
```

**Mandatory Halt:** Wait for explicit developer authorization before writing any memory files to disk.

### 4. Persist Approved Candidates via MCP Tool
Upon developer confirmation:
1. For each approved candidate, call `save_memory_entry` with explicit `layer="workspace"`, `slug`, `type`, `domain`, `description`, `title`, `why`, and `howToApply`.
2. Confirm created memories in `.agents/rules/memory/` and remind the developer to commit them to Git for team sharing.
