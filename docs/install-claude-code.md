# Claude Code Plugin Installation & Management Guide

This guide details how to add this repository as a decentralized marketplace and install plugins within Claude Code.

---

## 🚀 Quickstart: Adding the Marketplace

Claude Code supports decentralized marketplaces out of the box. Add this repository to Claude Code's plugin manager:

```bash
claude plugin marketplace add https://github.com/sbelal/agent-marketplace.git
```

Verify that the marketplace was registered:
```bash
claude plugin marketplace list
```

---

## 📦 Installing Plugins

Once the marketplace is registered, you can install any catalog plugin by its identifier:

```bash
# Install Knowledge Capture memory system:
claude plugin install knowledge-capture

# Install Syran Logic Officer persona:
claude plugin install syran-persona

# Install Architecture Drawings (draw.io):
claude plugin install architecture-drawings
```

### Enabling and Disabling Plugins

By default, newly installed plugins are enabled. To manage their state:

```bash
# Disable a plugin:
claude plugin disable knowledge-capture

# Enable a plugin:
claude plugin enable knowledge-capture

# List installed plugins and statuses:
claude plugin list
```

---

## 🔄 Updating Plugins

To keep your plugins up to date with the latest features and fixes:

### 1. Update the Marketplace Catalog:
```bash
claude plugin marketplace update agent-marketplace
```

### 2. Update Installed Plugins:
```bash
# Update a specific plugin:
claude plugin update knowledge-capture

# Update all installed plugins:
claude plugin update --all
```

### 3. Autonomous In-Session Update:
Inside a Claude Code session, when an update is available you will see a startup notice:
`> 🚀 Plugin Update Available`
Simply ask Claude in chat:
> **"Update knowledge-capture"** OR **"Update all plugins"** (or run **`/kc-update`**)
The agent will execute the update command automatically.

---


## 🗑️ Uninstallation

To completely remove a plugin from Claude Code:

```bash
claude plugin uninstall knowledge-capture
```

To remove the marketplace registry:
```bash
claude plugin marketplace remove agent-marketplace
```

---

## 💡 Claude Code Commands & Skills

> **Note:** Claude Code namespaces plugin skills by plugin name, so commands are invoked as `/<plugin>:<skill>` (for example `/knowledge-capture:kc-status`). Skill text and Antigravity use the short form (`/kc-status`); treat the two as equivalent.

### Knowledge Capture (`knowledge-capture`)
- `/knowledge-capture:kc-status`: Inspects memory counts, layer health, uncommitted entries, and Git sync status.
- `/knowledge-capture:kc-init`: Configures personal and team storage repositories.
- `/knowledge-capture:kc-capture`: Captures and elicits durable session learnings (auditing uncommitted diffs when invoked manually or when edits exist) with Full-Envelope Repurposing.
- `/knowledge-capture:kc-commit`: Stages and commits private memory entries.
- `/knowledge-capture:kc-promote`: Promotes a private memory candidate to the team Git branch.
- `/knowledge-capture:kc-consolidate`: Deduplicates overlapping entries and optimizes guidelines.
- `/knowledge-capture:kc-pull`: Synchronizes upstream team memories.
*Automatic lifecycle triggers: `kc-capture` also runs autonomously via the `Stop` Capture Gate, while `kc-recall` (`user-invocable: false`) operates in the background via the MCP server.*

### Syran: The Logic Officer (`syran-persona`)
- **Automatic Persona Injection:** The plugin's `SessionStart` hook (`hooks/hooks.json`) automatically injects the Syran persona directives into starting context upon launch.
- `/syran-persona:syran-consult`: Formally analyzes an architectural dilemma, code change, or proposition using host-agent semantic auditing plus deterministic Bayesian and Pareto trade-off engines.
- `/syran-persona:syran-status`: Reports live MCP server liveness, version, registered tools, and hook-budget checks.
- `/syran-persona:syran-clean-repos`: Cleans merged local branches, switches repositories to `main`/`master`, and pulls latest changes.
- **MCP Server Tools (`syran-logic`):** Strictly deterministic tools: `syran_get_status`, `syran_evaluate_probability`, and `syran_evaluate_tradeoffs`.

### Architecture Drawings (`architecture-drawings`)
- `/architecture-drawings:architecture-diagram`: Creates or updates AWS, Azure, and cross-cloud `.drawio` architecture diagrams in the house style, using `references/style-guide.md`, `references/icons.md`, `references/template.drawio`, and `scripts/validate_drawio.py`.
