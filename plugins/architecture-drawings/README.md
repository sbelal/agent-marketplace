# Architecture Drawings (`architecture-drawings`)

[![Platforms: Antigravity & Claude Code](https://img.shields.io/badge/Platforms-Antigravity%20%7C%20Claude%20Code-brightgreen.svg)]()

Create, update, and validate `.drawio` architecture diagrams for AWS, Azure, and cross-cloud solutions in a consistent house style across **Google Antigravity** and **Anthropic Claude Code**.

---

## ✨ What Is Included

- **Skill (`architecture-diagram`):** Guides the agent through extracting flows, zones, security controls, observability, and open decisions; selecting a layout pattern; writing uncompressed `<mxfile host="Electron">` XML; validating; and visually inspecting a rendered PNG preview.
- **House Style Guide ([`references/style-guide.md`](./references/style-guide.md)):** Exact draw.io style strings, AWS4 family colours, Azure corner-icon zone conventions, vendor brand fills, orthogonal edge routing rules, bottom panels, and 5 layout patterns.
- **Icon Lookup & Traps ([`references/icons.md`](./references/icons.md)):** Baseline AWS4/Azure icon mappings and common stencil pitfalls.
- **Kit-of-Parts Template ([`references/template.drawio`](./references/template.drawio)):** Reference cross-cloud `.drawio` file containing every canonical cell type and edge style.
- **Validator & Icon Search ([`scripts/validate_drawio.py`](./scripts/validate_drawio.py)):** Zero-dependency Python 3 validator and `--find` CLI that reads icons directly from draw.io's `app.asar` bundle.

---

## 🚀 Setup & Enablement

### 1. Google Antigravity

Install using the cross-platform marketplace CLI:

```bash
# Install to workspace:
npx git+https://github.com/sbelal/agent-marketplace.git --plugin architecture-drawings --scope workspace

# Or install globally:
npx git+https://github.com/sbelal/agent-marketplace.git --plugin architecture-drawings --scope global
```

Or mount the entire monorepo via Source-Mode (`--source --scope global`). Restart your Antigravity IDE or CLI session to discover `/architecture-diagram`.

### 2. Claude Code

Install directly from the marketplace:

```bash
claude plugin marketplace add https://github.com/sbelal/agent-marketplace.git
claude plugin install architecture-drawings
```

Invoke via `/architecture-drawings:architecture-diagram` or natural-language prompts (e.g. *"draw an architecture diagram of..."*).

---

## 🛠️ Validator & Icon Lookup Usage

```bash
# Look up official AWS4 stencils and Azure SVG paths from draw.io's app.asar:
python3 scripts/validate_drawio.py --find "notification" "service bus" sts

# Validate one or more .drawio diagrams:
python3 scripts/validate_drawio.py path/to/diagram.drawio
```

### Requirements

- **Python 3.10+** (standard library only; no `pip` packages required). On Windows, use `python` or `py -3` if `python3` is not on `PATH`.
- **draw.io desktop app (optional):** Enables `--find`, AWS4/Azure icon existence and aspect-ratio verification, and PNG preview rendering. Override the archive location with `DRAWIO_ASAR=/path/to/app.asar` or `--asar <path>`. Without draw.io installed, all XML and layout structural checks still run.
