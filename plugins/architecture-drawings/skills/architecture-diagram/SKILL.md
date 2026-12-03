---
name: architecture-diagram
version: 1.0.0
description: >
  Use this skill to create or update a draw.io (.drawio) architecture diagram of an AWS, Azure or
  cross-cloud solution in the Cloud Platform house style: official AWS4 and Azure icons, zones for
  accounts/VPCs/subscriptions/VNets, colour-coded flow legs and a legend. Triggers on "draw a
  diagram of", "create an architecture diagram", "diagram this design/SDR/ADR/Confluence page",
  or a request to make a .drawio file. Do not trigger for non-architecture charts (data
  visualisations, Gantt charts, org charts), Mermaid or PlantUML requests, or Figma/FigJam work.
argument-hint: "What to draw (a Confluence URL, a note or a description), and optionally where to save the .drawio file"
allowed-tools: Bash, Read, Write, Edit, Glob, Grep
user-invocable: true
---

# Skill: Architecture diagram (draw.io)

Turn a design (an SDR, ADR, Confluence page, note or conversation) into a `.drawio` architecture diagram in the team's house style. The output should be rough but clean: the flow is easy to follow, nothing overlaps, and every cloud component has its official icon.

> **Plugin script & reference location (`<plugin-root>`):** Bundled files live in this plugin's `references/` and `scripts/` directories. In Claude Code, `<plugin-root>` is `${CLAUDE_PLUGIN_ROOT}` (Claude Code substitutes the absolute install path). If `${CLAUDE_PLUGIN_ROOT}` appears literally (unsubstituted, e.g. in Antigravity), `<plugin-root>` is the `architecture-drawings/` plugin directory itself (two levels above this `SKILL.md`, i.e. `../../`). Always quote paths. On Windows, use `python` or `py -3` if `python3` is not on `PATH`.

Read these before writing any XML:
- `${CLAUDE_PLUGIN_ROOT}/references/style-guide.md` ([style-guide.md](../../references/style-guide.md)): the exact style strings, palette, zones, edges, panels and layout patterns.
- `${CLAUDE_PLUGIN_ROOT}/references/icons.md` ([icons.md](../../references/icons.md)): how to look icons up with `--find`, a short baseline, and the known traps.
- `${CLAUDE_PLUGIN_ROOT}/references/template.drawio` ([template.drawio](../../references/template.drawio)): a **kit of parts**. It is one cross-cloud diagram that shows every element type correctly styled and wired. Copy its cells and styles; do not copy its layout. Most diagrams will look nothing like it: AWS-only, Azure-only, hub and spoke, pipelines, top-to-bottom. The layout comes from the source design and the layout patterns in the style guide.

## Core rule: AWS and Azure are treated the same

Every AWS **and** Azure component is drawn with its official icon and labelled underneath. AWS uses AWS4 resource icons; Azure uses the official Microsoft Azure architecture icons bundled with draw.io (`img/lib/azure2/...`). A blue box labelled "Azure Load Balancer" is a defect. Azure zones (subscription, resource group, VNet, subnet, AKS) mirror AWS groups: a dashed container with the matching official icon in its top-left corner. Plain boxes are only for things that have no official cloud icon: vendors (in their brand colour) and generic components such as our own services or Envoy (in neutral grey), placed inside the zone they run in.

## Workflow

### 1. Gather the content

- Read the source. Fetch Confluence pages with the Atlassian tools; read local notes directly.
- Extract:
  - the **main flow**, hop by hop, with protocol, port and any per-hop detail (e.g. "HTTPS, cert not validated");
  - the **zones** each component lives in: account, VPC, service network, subscription, VNet, cluster;
  - the **controls** on the path: firewalls, auth policies, certificates, DNS rules;
  - **observability**: logs, metrics, where they land;
  - **open decisions**, **out-of-scope** items and **measured figures**.
- Don't invent facts. If the source doesn't say something (e.g. which account hosts a component), label it `TBD` or leave it off, and list it in the report as not shown.

### 2. Decide where it goes

- Use the path the user gave you. If they didn't give one, save it next to the source notes, or ask if there's no obvious place.
- Name the file `<Topic> - <View>.drawio`, e.g. `Lattice + ALB - AWS to Azure Sync Path.drawio`.
- If the file already exists, look at it and confirm with the user before overwriting. Prefer editing it in place.
- If the target folder already has `.drawio` files, open one and keep the new diagram consistent with it. For a diagram set, use the same leg colours across every diagram.

### 3. Plan the layout before writing

- Pick a layout pattern from the style guide that fits the design: linear path, hub and spoke, event pipeline, top-to-bottom layers, or nested zones. Combine patterns if the design needs it. Only draw the clouds and vendors that are actually in the design.
- Number the flow legs and give each a colour from the style guide, in order: blue, green, orange, purple. Red is kept for security controls and grey for logs and observability.
- Line up the main-flow icon centres along the pattern's main axis.
- Work out the coordinates on paper. Remember that children of a container are positioned relative to it.
- Look up every icon you haven't used before:
  ```bash
  python3 "<plugin-root>/scripts/validate_drawio.py" --find <term> [<term> ...]
  ```
  The search covers AWS4 stencils and Azure icons. It prints the fill colour for AWS icons and the width and height for Azure icons. Never guess an icon name.

### 4. Write the XML

Build the diagram from the parts in `references/template.drawio`: the root cells, title block, icons, zones, edges and panels, laid out by your plan. Delete any part the design doesn't need. Set the subtitle (`source · ticket · scope · status`) and always finish with the legend. The legend's colours must match the edge colours exactly, and its "How it works" paragraph walks the main flow in plain words. Put open decisions in the green note panel and out-of-scope items in the grey panel.

### 5. Validate

```bash
python3 "<plugin-root>/scripts/validate_drawio.py" "<file>.drawio"
```

The validator checks:
- the XML is well-formed and has a single uncompressed diagram;
- cell ids are unique, every parent and every edge source and target exists, and every vertex has geometry;
- every AWS4 icon name and Azure icon path exists in the installed draw.io;
- no two icons overlap.

It also warns about:
- Azure components drawn as blue boxes;
- distorted Azure icons;
- boxes on top of icons, and icons on zone titles;
- icon labels spilling over zone borders;
- children outside their container;
- edge colours missing from the legend;
- a drawing larger than its page.

Fix every `ERROR`. Fix every `WARN` too, unless it's a deliberate choice you can explain in the report. The validator finds draw.io automatically (macOS, Windows, Linux), or you can point it at the bundle with `DRAWIO_ASAR` or `--asar`. If draw.io isn't installed, the structural checks still run; say in the report that icon names weren't checked.

### 6. Render and look

Export a preview to a scratch or temp directory, never next to the diagram unless the user asked for one, and view it:

```bash
# macOS
/Applications/draw.io.app/Contents/MacOS/draw.io -x -f png -s 1.5 -o "<scratch>/preview.png" "<file>.drawio"
# Windows: "C:\Program Files\draw.io\draw.io.exe" (or "%LOCALAPPDATA%\Programs\draw.io\draw.io.exe") -x -f png -s 1.5 -o ...   Linux: drawio -x -f png ...
```

Read the PNG and fix:
- labels crossing edges, or edges cut through an icon's own label;
- edge labels sitting on zone borders, or colliding with each other (move them along the edge; see "Edges" in the style guide);
- edges crossing more than necessary, or hugging a container border;
- icons sitting on a zone's title;
- a broken or blank icon;
- large dead space.

Then validate and render again, until it's clean. If draw.io isn't installed, skip this step and say so.

### 7. Report

Give the file path and a short summary of what's on the diagram: zones left to right, legs and their colours, and where decisions and controls appear. List anything you left off or marked TBD because the source didn't say.
