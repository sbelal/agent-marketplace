import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getKnowledgeGraphData } from './graph-service.js';

function resolveKcPluginVersion() {
  try {
    const pluginJsonPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin.json');
    const data = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
    if (data && data.version) return data.version;
  } catch {}
  return '2.2.0';
}
const KC_PLUGIN_VERSION = resolveKcPluginVersion();

function loadVendoredD3Studio() {
  const vendorPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'd3-studio.min.js');
  return fs.readFileSync(vendorPath, 'utf8').replace(/<\/script/gi, '<\\/script');
}
const VENDOR_D3_STUDIO = loadVendoredD3Studio();

function safeJsonForHtmlScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Generates a self-contained, interactive HTML canvas artifact
 * featuring D3 force simulation, domain clusters, staleness alerts, and bidirectional inspector drawer.
 */
export function generateKnowledgeGraphHtml(workspaceRoot = process.cwd(), options = {}) {
  const graphData = options.graphData || getKnowledgeGraphData(workspaceRoot);
  const dataJson = safeJsonForHtmlScript(graphData);
  const isCompact = Boolean(options.compact);
  const serverUrlJson = safeJsonForHtmlScript(options.serverUrl || '');
  const studioTokenJson = safeJsonForHtmlScript(options.studioToken || '');
  const versionJson = safeJsonForHtmlScript(KC_PLUGIN_VERSION);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Knowledge Capture Graph Visualizer & Memory Studio</title>
  <script>${VENDOR_D3_STUDIO}</script>
  <style>
    :root {
      --bg: var(--background, #0f172a);
      --card-bg: var(--card, #1e293b);
      --border: var(--border, #334155);
      --card-border: var(--card-border, #334155);
      --text: var(--foreground, #f8fafc);
      --text-muted: var(--muted-foreground, #94a3b8);
      --workspace-color: #a855f7;
      --private-color: #3b82f6;
      --team-color: #10b981;
      --stale-color: #ef4444;
      --accent: var(--primary, #38bdf8);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
      overflow: hidden;
      height: ${isCompact ? '420px' : '100vh'};
      max-height: ${isCompact ? '420px' : '100vh'};
      width: 100vw;
      display: flex;
    }

    #controls {
      position: absolute;
      top: 16px;
      left: 16px;
      z-index: 10;
      background: rgba(30, 41, 59, 0.85);
      backdrop-filter: blur(8px);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
      width: 340px;
      max-height: ${isCompact ? '388px' : 'calc(100vh - 32px)'};
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5);
    }

    h1 { font-size: 16px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; }
    .studio-pill { font-size: 11px; padding: 2px 6px; border-radius: 4px; background: #3b82f6; color: #fff; font-weight: normal; }
    .metrics { font-size: 11px; color: var(--text-muted); display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
    .metric-badge { background: #0f172a; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border); }
    .metric-badge strong { color: var(--text); }

    input#search {
      background: #0f172a;
      border: 1px solid var(--border);
      color: var(--text);
      padding: 8px 12px;
      border-radius: 6px;
      font-size: 13px;
      outline: none;
      width: 100%;
    }
    input#search:focus { border-color: var(--accent); }

    .domain-filters {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      max-height: 80px;
      overflow-y: auto;
    }
    .chip {
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 12px;
      background: #334155;
      color: var(--text-muted);
      cursor: pointer;
      user-select: none;
      transition: all 0.2s;
    }
    .chip.active {
      background: var(--accent);
      color: #0f172a;
      font-weight: 600;
    }

    .studio-bar {
      display: flex;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--border);
    }
    .studio-btn {
      flex: 1;
      font-size: 12px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: #1e293b;
      color: var(--text);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: all 0.2s;
    }
    .studio-btn:hover { background: #334155; }
    .studio-btn.active {
      background: #0284c7;
      border-color: #38bdf8;
      color: #fff;
    }
    .badge-count {
      background: #ef4444;
      color: #fff;
      font-size: 10px;
      border-radius: 10px;
      padding: 1px 5px;
      margin-left: 4px;
    }

    #legend {
      display: flex;
      gap: 12px;
      font-size: 11px;
      color: var(--text-muted);
    }
    .legend-item { display: flex; align-items: center; gap: 4px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; }

    #graph-container {
      flex: 1;
      height: 100%;
      position: relative;
    }
    svg { width: 100%; height: 100%; }

    #inspector {
      position: absolute;
      top: 16px;
      right: -380px;
      z-index: 10;
      background: rgba(30, 41, 59, 0.95);
      backdrop-filter: blur(8px);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px;
      width: 360px;
      max-height: ${isCompact ? '388px' : 'calc(100vh - 32px)'};
      overflow-y: auto;
      box-shadow: -10px 0 25px -5px rgba(0, 0, 0, 0.5);
      transition: right 0.3s ease;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    #inspector.open { right: 16px; }

    .drawer-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 1px solid var(--border);
      padding-bottom: 10px;
    }
    .close-btn {
      background: none;
      border: none;
      color: var(--text-muted);
      cursor: pointer;
      font-size: 18px;
    }
    .close-btn:hover { color: var(--text); }

    .inspector-field { display: flex; flex-direction: column; gap: 4px; }
    .inspector-label { font-size: 11px; text-transform: uppercase; color: var(--text-muted); font-weight: 600; }
    .inspector-value { font-size: 13px; color: var(--text); }
    .inspector-input {
      background: #0f172a;
      border: 1px solid var(--border);
      color: var(--text);
      padding: 6px 10px;
      border-radius: 4px;
      font-size: 12px;
      font-family: inherit;
    }
    .inspector-textarea {
      background: #0f172a;
      border: 1px solid var(--border);
      color: var(--text);
      padding: 6px 10px;
      border-radius: 4px;
      font-size: 12px;
      font-family: monospace;
      resize: vertical;
      min-height: 60px;
    }

    .link { stroke-opacity: 0.6; stroke-width: 1.5px; }
    .link-related { stroke: #64748b; stroke-dasharray: 4,4; }
    .link-overrides { stroke: #f59e0b; }
    .link-staged { stroke: #38bdf8; stroke-width: 2.5px; stroke-dasharray: 6,3; }

    .node { cursor: pointer; stroke-width: 2px; }
    .node:hover { stroke: #fff; }
    .node-stale { stroke: var(--stale-color) !important; stroke-width: 3px !important; animation: pulse 2s infinite; }
    .node-selected { stroke: #38bdf8 !important; stroke-width: 4px !important; }
    .node-connect-source { stroke: #22c55e !important; stroke-width: 4px !important; }

    .node-label {
      font-size: 10px;
      fill: var(--text-muted);
      pointer-events: none;
      text-anchor: middle;
      font-family: monospace;
    }

    @keyframes pulse {
      0% { stroke-opacity: 1; stroke-width: 2px; }
      50% { stroke-opacity: 0.4; stroke-width: 5px; }
      100% { stroke-opacity: 1; stroke-width: 2px; }
    }

    #patch-modal {
      display: none;
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0,0,0,0.7);
      z-index: 100;
      align-items: center;
      justify-content: center;
    }
    #patch-modal.open { display: flex; }
    .modal-box {
      background: #1e293b;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 24px;
      width: 550px;
      max-width: 90vw;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    pre#patch-code {
      background: #0f172a;
      padding: 12px;
      border-radius: 6px;
      font-family: monospace;
      font-size: 11px;
      color: #38bdf8;
      max-height: 250px;
      overflow: auto;
    }
  </style>
</head>
<body>
  <div id="controls">
    <h1>
      <span>🧠 Memory Studio</span>
      <span class="studio-pill">Interactive</span>
    </h1>
    <div class="metrics">
      <div class="metric-badge">Nodes: <strong id="m-nodes">0</strong></div>
      <div class="metric-badge">Links: <strong id="m-links">0</strong></div>
      <div class="metric-badge">Stale Rules: <strong id="m-stale" style="color:var(--stale-color);">0</strong></div>
      <div class="metric-badge">Efficacy Score: <strong id="m-efficacy" style="color:#10b981;">1.0</strong></div>
    </div>
    
    <input type="text" id="search" placeholder="Search slugs, triggers, rules...">
    <div class="domain-filters" id="domains"></div>

    <div class="studio-bar">
      <button class="studio-btn" id="btn-connect-mode" title="Toggle edge drawing mode: click source then target to link">
        <span>🔗 Connect Mode</span>
      </button>
      <select id="connect-type-select" class="inspector-input" style="flex:0 0 auto; width:86px; font-size:11px; padding:4px 6px;" title="Relationship type created in Connect Mode">
        <option value="related">related</option>
        <option value="overrides">overrides</option>
      </select>
      <button class="studio-btn" id="btn-save-disk" style="display:none; background:#0284c7; color:#fff; font-weight:600;" title="Save staged changes directly to disk via Standalone Studio">
        <span>💾 Save to Disk</span>
        <span class="badge-count" id="pending-count-save" style="display:none;">0</span>
      </button>
      <button class="studio-btn" id="btn-export-patch" title="Review and export staged modifications">
        <span id="export-btn-label">📋 Export Patch</span>
        <span class="badge-count" id="pending-count" style="display:none;">0</span>
      </button>
    </div>
    <div id="toast" style="display:none; padding:8px 12px; border-radius:6px; font-size:12px; margin-top:4px;"></div>

    <div id="legend">
      <div class="legend-item"><div class="dot" style="background:var(--workspace-color)"></div>Workspace</div>
      <div class="legend-item"><div class="dot" style="background:var(--private-color)"></div>Private</div>
      <div class="legend-item"><div class="dot" style="background:var(--team-color)"></div>Team</div>
    </div>
  </div>

  <div id="graph-container">
    <svg id="canvas"></svg>
  </div>

  <div id="inspector">
    <div class="drawer-header">
      <div>
        <h2 id="ins-slug" style="font-size:15px; font-weight:600;">Node Details</h2>
        <span id="ins-layer" style="font-size:11px; text-transform:uppercase; font-weight:600;"></span>
      </div>
      <button class="close-btn" id="ins-close">&times;</button>
    </div>

    <div id="ins-readonly-banner" style="display:none; font-size:11px; padding:6px 10px; border-radius:6px; background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.4); color:#34d399;">
      🔒 Team layer is read-only locally. Override in Private/Workspace or promote via <code>/kc-promote</code>.
    </div>

    <div class="inspector-field">
      <span class="inspector-label">Domain</span>
      <input type="text" id="edit-domain" class="inspector-input">
    </div>

    <div class="inspector-field">
      <span class="inspector-label">Type</span>
      <select id="edit-type" class="inspector-input">
        <option value="convention">convention</option>
        <option value="platform-fact">platform-fact</option>
        <option value="tool-gotcha">tool-gotcha</option>
        <option value="preference">preference</option>
      </select>
    </div>

    <div class="inspector-field">
      <span class="inspector-label">Trigger Condition (WHEN to recall)</span>
      <textarea id="edit-trigger" class="inspector-textarea"></textarea>
    </div>

    <div class="inspector-field">
      <span class="inspector-label">Verified Date</span>
      <div style="display:flex; gap:6px;">
        <input type="text" id="edit-verified" class="inspector-input" style="flex:1;">
        <button id="btn-bump-today" class="studio-btn" style="flex:none; padding:4px 8px; font-size:11px;">Bump to Today</button>
      </div>
    </div>

    <div class="inspector-field">
      <span class="inspector-label">Bi-Directional Graph Links</span>
      <div id="ins-links" style="font-size:12px; display:flex; flex-direction:column; gap:4px;"></div>
    </div>

    <div style="display:flex; gap:8px; margin-top:8px;">
      <button id="btn-save-node" class="studio-btn" style="background:#0284c7; color:#fff; font-weight:600;">Save Changes</button>
      <button id="btn-delink-node" class="studio-btn" style="color:#ef4444;">Clear Links</button>
    </div>
  </div>

  <div id="patch-modal">
    <div class="modal-box">
      <div style="display:flex; justify-content:space-between; align-items:center;">
        <h3 style="font-size:16px;">Export Memory Studio Patch</h3>
        <button class="close-btn" id="modal-close">&times;</button>
      </div>
      <p style="font-size:12px; color:var(--text-muted);" id="modal-summary">Review your staged memory graph edits below.</p>
      <pre id="patch-code"></pre>
      <div style="display:flex; gap:8px; justify-content:flex-end;">
        <button class="studio-btn" id="btn-copy-patch">📋 Copy JSON</button>
        <button class="studio-btn" id="btn-download-patch">⬇️ Download Patch</button>
      </div>
    </div>
  </div>

  <script>
    const graphData = ${dataJson};
    (function initMemoryStudio() {
    let activeNodes = [...graphData.nodes];
    let activeLinks = [...graphData.links];
    
    // Bidirectional State Tracking
    const stagedChanges = {
      modifiedNodes: new Map(),
      addedLinks: [],
      removedLinks: []
    };

    let connectMode = false;
    let connectSourceNode = null;
    let selectedNode = null;

    // Metrics setup
    function refreshMetrics() {
      const mNodes = document.getElementById('m-nodes');
      const mLinks = document.getElementById('m-links');
      const mStale = document.getElementById('m-stale');
      if (mNodes) mNodes.textContent = activeNodes.length;
      if (mLinks) mLinks.textContent = activeLinks.length;
      if (mStale) mStale.textContent = activeNodes.filter(n => n.stale).length;
    }

    refreshMetrics();
    document.getElementById('m-efficacy').textContent = (graphData.summary.avgEfficacyScore ?? 1.0).toFixed(2);

    // Setup domain filter chips
    const domainsContainer = document.getElementById('domains');
    function addDomainChip(domainName) {
      if (!domainName || !domainsContainer) return;
      const exists = Array.from(domainsContainer.querySelectorAll('.chip')).some(c => c.textContent === domainName);
      if (exists) return;
      const chip = document.createElement('div');
      chip.className = 'chip';
      chip.textContent = domainName;
      chip.onclick = () => {
        chip.classList.toggle('active');
        filterGraph();
      };
      domainsContainer.appendChild(chip);
    }
    graphData.summary.domains.forEach(addDomainChip);

    const svg = d3.select("#canvas");
    const width = window.innerWidth;
    const height = window.innerHeight;

    const g = svg.append("g");
    const zoom = d3.zoom().scaleExtent([0.1, 4]).on("zoom", (e) => g.attr("transform", e.transform));
    svg.call(zoom);

    const simulation = d3.forceSimulation(activeNodes)
      .force("link", d3.forceLink(activeLinks).id(d => d.id).distance(100))
      .force("charge", d3.forceManyBody().strength(-280))
      .force("center", d3.forceCenter(width / 2, height / 2))
      .force("collision", d3.forceCollide().radius(25));

    let linkElements = g.append("g").attr("class", "links").selectAll("line");
    let nodeElements = g.append("g").attr("class", "nodes").selectAll("circle");
    let labelElements = g.append("g").attr("class", "labels").selectAll("text");

    function updateSimulation() {
      linkElements = linkElements.data(activeLinks, d => {
        const s = typeof d.source === 'object' ? (d.source.id || d.source.slug || '') : d.source;
        const t = typeof d.target === 'object' ? (d.target.id || d.target.slug || '') : d.target;
        return s + "\\u0000" + t + "\\u0000" + (d.type || 'related');
      });
      linkElements.exit().remove();
      const linkEnter = linkElements.enter().append("line");
      linkElements = linkEnter.merge(linkElements)
        .attr("class", d => d.staged ? "link link-staged" : (d.type === "overrides" ? "link link-overrides" : "link link-related"));

      nodeElements = nodeElements.data(activeNodes, d => d.id);
      nodeElements.exit().remove();
      const nodeEnter = nodeElements.enter().append("circle")
        .attr("r", d => Math.max(8, Math.min(22, 10 + (d.applied_count || 0) * 1.5)))
        .attr("fill", d => {
          if (d.layer === "workspace") return "var(--workspace-color)";
          if (d.layer === "private") return "var(--private-color)";
          return "var(--team-color)";
        })
        .call(d3.drag()
          .on("start", (e, d) => {
            if (!e.active) simulation.alphaTarget(0.3).restart();
            d.fx = d.x; d.fy = d.y;
          })
          .on("drag", (e, d) => { d.fx = e.x; d.fy = e.y; })
          .on("end", (e, d) => {
            if (!e.active) simulation.alphaTarget(0);
            d.fx = null; d.fy = null;
          }))
        .on("click", (e, d) => handleNodeClick(e, d));
      nodeElements = nodeEnter.merge(nodeElements)
        .attr("class", d =>
          "node" +
          (d.stale ? " node-stale" : "") +
          (selectedNode && selectedNode.id === d.id ? " node-selected" : "") +
          (connectSourceNode && connectSourceNode.id === d.id ? " node-connect-source" : "")
        );

      labelElements = labelElements.data(activeNodes, d => d.id);
      labelElements.exit().remove();
      const labelEnter = labelElements.enter().append("text")
        .attr("class", "node-label")
        .attr("dy", 20)
        .text(d => d.slug);
      labelElements = labelEnter.merge(labelElements);

      simulation.nodes(activeNodes);
      simulation.force("link").links(activeLinks);
      simulation.alpha(0.3).restart();
      filterGraph();
    }

    simulation.on("tick", () => {
      const nodeMap = new Map(activeNodes.map(n => [n.id, n]));
      linkElements
        .attr("x1", d => (typeof d.source === 'object' && d.source.x !== undefined) ? d.source.x : (nodeMap.get(d.source)?.x || 0))
        .attr("y1", d => (typeof d.source === 'object' && d.source.y !== undefined) ? d.source.y : (nodeMap.get(d.source)?.y || 0))
        .attr("x2", d => (typeof d.target === 'object' && d.target.x !== undefined) ? d.target.x : (nodeMap.get(d.target)?.x || 0))
        .attr("y2", d => (typeof d.target === 'object' && d.target.y !== undefined) ? d.target.y : (nodeMap.get(d.target)?.y || 0));

      nodeElements
        .attr("cx", d => d.x)
        .attr("cy", d => d.y);

      labelElements
        .attr("x", d => d.x)
        .attr("y", d => d.y);
    });

    updateSimulation();

    function handleNodeClick(e, d) {
      e.stopPropagation();
      if (connectMode) {
        if (!connectSourceNode) {
          if (d.layer === 'team') {
            showToast("Cannot start a link from read-only Team node '" + d.slug + "'. Start from Workspace or Private instead.", true);
            return;
          }
          connectSourceNode = d;
          nodeElements.classed("node-connect-source", n => n.id === d.id);
        } else if (connectSourceNode.id === d.id) {
          connectSourceNode = null;
          nodeElements.classed("node-connect-source", false);
        } else {
          const linkTypeEl = document.getElementById('connect-type-select');
          const linkType = linkTypeEl ? linkTypeEl.value : 'related';
          const srcId = connectSourceNode.id;
          const tgtId = d.id;
          const alreadyActive = activeLinks.some(l => {
            const s = typeof l.source === 'object' ? (l.source.id || l.source.slug) : l.source;
            const t = typeof l.target === 'object' ? (l.target.id || l.target.slug) : l.target;
            return s === srcId && t === tgtId && (l.type || 'related') === linkType;
          });
          if (alreadyActive) {
            showToast("Link '" + srcId + "' -> '" + tgtId + "' (" + linkType + ") already exists.");
            nodeElements.classed("node-connect-source", false);
            connectSourceNode = null;
            return;
          }

          const remIdx = stagedChanges.removedLinks.findIndex(
            rl => (rl.source === srcId || rl.source === connectSourceNode.slug) &&
                  (rl.target === tgtId || rl.target === d.slug) &&
                  (rl.type || 'related') === linkType
          );
          if (remIdx >= 0) {
            stagedChanges.removedLinks.splice(remIdx, 1);
            activeLinks.push({
              source: connectSourceNode,
              target: d,
              type: linkType,
              staged: false
            });
          } else {
            activeLinks.push({
              source: connectSourceNode,
              target: d,
              type: linkType,
              staged: true
            });
            stagedChanges.addedLinks.push({
              source: srcId,
              target: tgtId,
              type: linkType
            });
          }
          updatePendingBadge();
          refreshMetrics();
          nodeElements.classed("node-connect-source", false);
          connectSourceNode = null;
          updateSimulation();
        }
        return;
      }

      selectedNode = d;
      nodeElements.classed("node-selected", n => n.id === d.id);
      openInspector(d);
    }

    function openInspector(node) {
      const validTypes = ['convention', 'platform-fact', 'tool-gotcha', 'preference'];
      const isReadOnlyTeam = node.layer === 'team';

      document.getElementById('ins-slug').textContent = node.slug;
      document.getElementById('ins-layer').textContent = node.layer;
      document.getElementById('edit-domain').value = node.domain || 'general';
      document.getElementById('edit-type').value = validTypes.includes(node.type) ? node.type : "convention";
      document.getElementById('edit-trigger').value = node.description || "";
      document.getElementById('edit-verified').value = node.verified || "";

      const banner = document.getElementById('ins-readonly-banner');
      if (banner) {
        banner.style.display = isReadOnlyTeam ? 'block' : 'none';
      }
      ['edit-domain', 'edit-type', 'edit-trigger', 'edit-verified', 'btn-bump-today', 'btn-save-node', 'btn-delink-node'].forEach(elId => {
        const el = document.getElementById(elId);
        if (el) el.disabled = isReadOnlyTeam;
      });

      const linksDiv = document.getElementById('ins-links');
      linksDiv.textContent = '';

      const outgoing = activeLinks.filter(l => {
        const s = typeof l.source === 'object' ? (l.source.id || l.source.slug) : l.source;
        return s === node.id || s === node.slug;
      });
      const incoming = activeLinks.filter(l => {
        const t = typeof l.target === 'object' ? (l.target.id || l.target.slug) : l.target;
        return t === node.id || t === node.slug;
      });

      if (outgoing.length) {
        const header = document.createElement('div');
        header.style.color = 'var(--accent)';
        header.textContent = 'Outgoing:';
        linksDiv.appendChild(header);

        outgoing.forEach(l => {
          const tId = typeof l.target === 'object' ? (l.target.slug || l.target.id) : l.target;
          const row = document.createElement('div');
          row.style.paddingLeft = '8px';
          row.appendChild(document.createTextNode('↳ ' + tId + ' '));
          const typeSpan = document.createElement('span');
          typeSpan.style.color = 'var(--text-muted)';
          typeSpan.textContent = '(' + (l.type || 'related') + ')';
          row.appendChild(typeSpan);
          linksDiv.appendChild(row);
        });
      }
      if (incoming.length) {
        const header = document.createElement('div');
        header.style.color = '#22c55e';
        header.style.marginTop = '4px';
        header.textContent = 'Incoming (Backlinks):';
        linksDiv.appendChild(header);

        incoming.forEach(l => {
          const sId = typeof l.source === 'object' ? (l.source.slug || l.source.id) : l.source;
          const row = document.createElement('div');
          row.style.paddingLeft = '8px';
          row.textContent = '↰ ' + sId;
          linksDiv.appendChild(row);
        });
      }
      if (!outgoing.length && !incoming.length) {
        const emptySpan = document.createElement('span');
        emptySpan.style.color = 'var(--text-muted)';
        emptySpan.textContent = 'No lateral connections';
        linksDiv.appendChild(emptySpan);
      }

      document.getElementById('inspector').classList.add('open');
    }

    document.getElementById('ins-close').onclick = () => {
      document.getElementById('inspector').classList.remove('open');
      selectedNode = null;
      nodeElements.classed("node-selected", false);
    };

    document.getElementById('btn-bump-today').onclick = () => {
      if (!selectedNode || selectedNode.layer === 'team') {
        if (selectedNode) showToast("Team layer nodes are read-only locally.", true);
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      document.getElementById('edit-verified').value = today;
    };

    document.getElementById('btn-delink-node').onclick = () => {
      if (!selectedNode || selectedNode.layer === 'team') {
        if (selectedNode) showToast("Team layer nodes are read-only locally.", true);
        return;
      }
      const nodeId = selectedNode.id;
      const nodeSlug = selectedNode.slug;
      let clearedCount = 0;

      const remaining = [];
      for (const l of activeLinks) {
        const s = typeof l.source === 'object' ? (l.source.id || l.source.slug) : l.source;
        const t = typeof l.target === 'object' ? (l.target.id || l.target.slug) : l.target;
        if (s === nodeId || s === nodeSlug) {
          clearedCount++;
          const linkType = l.type || 'related';
          const stagedIdx = stagedChanges.addedLinks.findIndex(
            al => (al.source === s || al.source === nodeSlug) && al.target === t && (al.type || 'related') === linkType
          );
          if (stagedIdx >= 0) {
            stagedChanges.addedLinks.splice(stagedIdx, 1);
          } else {
            const alreadyRemoved = stagedChanges.removedLinks.some(
              rl => rl.source === nodeSlug && rl.target === t && (rl.type || 'related') === linkType
            );
            if (!alreadyRemoved) {
              stagedChanges.removedLinks.push({ source: nodeSlug, target: t, type: linkType });
            }
          }
        } else {
          remaining.push(l);
        }
      }

      if (clearedCount === 0) {
        showToast("No outgoing links to clear on '" + nodeSlug + "'.");
        return;
      }

      activeLinks = remaining;
      updatePendingBadge();
      refreshMetrics();
      updateSimulation();
      openInspector(selectedNode);
      showToast("Staged removal of " + clearedCount + " outgoing link(s) from '" + nodeSlug + "'.");
    };

    document.getElementById('btn-save-node').onclick = () => {
      if (!selectedNode || selectedNode.layer === 'team') {
        if (selectedNode) showToast("Team layer nodes are read-only locally.", true);
        return;
      }
      const nextDomain = document.getElementById('edit-domain').value.trim().toLowerCase() || 'general';
      const nextTrigger = document.getElementById('edit-trigger').value.trim() || selectedNode.description || '';
      const nextVerified = document.getElementById('edit-verified').value.trim() || selectedNode.verified || '';
      const parsedVer = nextVerified ? Date.parse(nextVerified) : NaN;
      selectedNode.domain = nextDomain;
      selectedNode.type = document.getElementById('edit-type').value;
      selectedNode.description = nextTrigger;
      selectedNode.verified = nextVerified;
      document.getElementById('edit-domain').value = nextDomain;
      document.getElementById('edit-trigger').value = nextTrigger;
      document.getElementById('edit-verified').value = nextVerified;
      selectedNode.stale = !nextVerified || isNaN(parsedVer) || Math.floor((Date.now() - parsedVer) / 86400000) > 180;

      addDomainChip(nextDomain);

      stagedChanges.modifiedNodes.set(selectedNode.id, {
        slug: selectedNode.slug,
        domain: selectedNode.domain,
        type: selectedNode.type,
        description: selectedNode.description,
        verified: selectedNode.verified
      });

      updatePendingBadge();
      refreshMetrics();
      updateSimulation();
      if (isHttpServer || configuredServerUrl) {
        showToast("Node '" + selectedNode.slug + "' staged! Click 'Save to Disk' to persist.");
      } else {
        alert("Node '" + selectedNode.slug + "' updated! Click Export Patch to apply.");
      }
    };

    // Connect mode toggle
    const connectBtn = document.getElementById('btn-connect-mode');
    connectBtn.onclick = () => {
      connectMode = !connectMode;
      connectBtn.classList.toggle('active', connectMode);
      if (!connectMode && connectSourceNode) {
        connectSourceNode = null;
        nodeElements.classed("node-connect-source", false);
      }
    };

    // HTTP Server Direct Persistence
    const isHttpServer = window.location.protocol.startsWith('http');
    const configuredServerUrl = ${serverUrlJson};
    const studioToken = ${studioTokenJson};
    const apiBase = isHttpServer ? '' : configuredServerUrl;
    const saveDiskBtn = document.getElementById('btn-save-disk');
    if ((isHttpServer || configuredServerUrl) && saveDiskBtn) {
      saveDiskBtn.style.display = 'flex';
      const exportLabel = document.getElementById('export-btn-label');
      if (exportLabel) exportLabel.textContent = 'Patch JSON';
    }

    let toastTimer = null;
    function showToast(msg, isError = false) {
      const toast = document.getElementById('toast');
      if (!toast) return;
      if (toastTimer) clearTimeout(toastTimer);
      toast.style.display = 'block';
      toast.style.background = isError ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 185, 129, 0.2)';
      toast.style.color = isError ? '#f87171' : '#34d399';
      toast.style.border = isError ? '1px solid #ef4444' : '1px solid #10b981';
      toast.textContent = msg;
      toastTimer = setTimeout(() => { toast.style.display = 'none'; toastTimer = null; }, 4500);
    }

    if (saveDiskBtn) {
      saveDiskBtn.onclick = async () => {
        const total = stagedChanges.modifiedNodes.size + stagedChanges.addedLinks.length + stagedChanges.removedLinks.length;
        if (total === 0) {
          showToast('No pending modifications to save.');
          return;
        }

        const staged = {
          modified_nodes: Array.from(stagedChanges.modifiedNodes.values()),
          added_links: stagedChanges.addedLinks,
          removed_links: stagedChanges.removedLinks
        };

        saveDiskBtn.disabled = true;
        saveDiskBtn.textContent = '⏳ Saving...';

        try {
          const targetUrl = (apiBase ? apiBase : '') + '/api/patch';
          const headers = { 'Content-Type': 'application/json' };
          if (studioToken) headers['X-Studio-Token'] = studioToken;
          const res = await fetch(targetUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(staged)
          });
          const data = await res.json().catch(() => ({ error: \`HTTP \${res.status}\` }));
          if (res.ok && data.ok) {
            stagedChanges.modifiedNodes.clear();
            stagedChanges.addedLinks = [];
            stagedChanges.removedLinks = [];
            activeLinks.forEach(l => { l.staged = false; });
            updatePendingBadge();
            updateSimulation();
            refreshMetrics();
            showToast(\`✅ Saved \${data.nodesUpdated || 0} node(s), +\${data.linksAdded || 0}/-\${data.linksRemoved || 0} link(s) to disk!\`);
          } else {
            const errMsg = (data.errors && data.errors.length > 0) ? data.errors.join('; ') : (data.error || \`HTTP \${res.status}\`);
            showToast('Failed to save: ' + errMsg, true);
          }
        } catch (err) {
          showToast('Network error saving to disk: ' + err.message, true);
        } finally {
          saveDiskBtn.disabled = false;
          saveDiskBtn.innerHTML = '<span>💾 Save to Disk</span><span class="badge-count" id="pending-count-save" style="display:none;">0</span>';
          updatePendingBadge();
        }
      };
    }

    function updatePendingBadge() {
      const total = stagedChanges.modifiedNodes.size + stagedChanges.addedLinks.length + stagedChanges.removedLinks.length;
      const badge = document.getElementById('pending-count');
      const badgeSave = document.getElementById('pending-count-save');
      if (total > 0) {
        if (badge) { badge.style.display = 'inline-block'; badge.textContent = total; }
        if (badgeSave) { badgeSave.style.display = 'inline-block'; badgeSave.textContent = total; }
      } else {
        if (badge) badge.style.display = 'none';
        if (badgeSave) badgeSave.style.display = 'none';
      }
    }

    // Export Patch Modal
    const patchModal = document.getElementById('patch-modal');
    document.getElementById('btn-export-patch').onclick = () => {
      const staged = {
        modified_nodes: Array.from(stagedChanges.modifiedNodes.values()),
        added_links: stagedChanges.addedLinks,
        removed_links: stagedChanges.removedLinks
      };

      const modCount = staged.modified_nodes.length;
      const addCount = staged.added_links.length;
      const remCount = staged.removed_links.length;

      document.getElementById('modal-summary').innerHTML = \`
        <strong>Staged Changes:</strong> \${modCount} node(s) modified, \${addCount} link(s) added, \${remCount} link(s) removed.<br>
        <span style="font-size:11px; color:#94a3b8; display:block; margin-top:4px;">To persist these changes to disk, copy the JSON below and pass it to the <code>apply_memory_patch</code> MCP tool, or paste it in chat for the assistant to apply.</span>
      \`;

      const patchData = {
        generated_at: new Date().toISOString(),
        version: ${versionJson},
        patch: staged
      };

      document.getElementById('patch-code').textContent = JSON.stringify(patchData, null, 2);
      patchModal.classList.add('open');
    };

    document.getElementById('modal-close').onclick = () => patchModal.classList.remove('open');
    document.getElementById('btn-copy-patch').onclick = () => {
      const text = document.getElementById('patch-code').textContent;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => alert('Patch JSON copied to clipboard!')).catch(() => {
          fallbackCopy(text);
        });
      } else {
        fallbackCopy(text);
      }
      function fallbackCopy(val) {
        const ta = document.createElement('textarea');
        ta.value = val;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); alert('Patch JSON copied to clipboard!'); } catch {}
        document.body.removeChild(ta);
      }
    };

    document.getElementById('btn-download-patch').onclick = () => {
      const text = document.getElementById('patch-code').textContent;
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = "memory-patch-" + new Date().toISOString().slice(0, 10) + ".json";
      a.click();
      URL.revokeObjectURL(url);
    };

    // Filter by search & domain chips
    function filterGraph() {
      const q = document.getElementById('search').value.toLowerCase();
      const activeChips = Array.from(document.querySelectorAll('.chip.active')).map(c => c.textContent);
      const nodeMap = new Map(activeNodes.map(n => [n.id, n]));

      const matchesNode = (d) => {
        if (!d) return false;
        const dSlug = d.slug || d.id || '';
        const matchesQuery = !q || dSlug.toLowerCase().includes(q) || (d.description && d.description.toLowerCase().includes(q));
        const matchesDomain = activeChips.length === 0 || activeChips.includes(d.domain);
        return matchesQuery && matchesDomain;
      };

      nodeElements.style("opacity", d => matchesNode(d) ? 1.0 : 0.15);
      labelElements.style("opacity", d => matchesNode(d) ? 1.0 : 0.15);

      linkElements.style("opacity", d => {
        const s = typeof d.source === 'object' ? d.source : (nodeMap.get(d.source) || d.source);
        const t = typeof d.target === 'object' ? d.target : (nodeMap.get(d.target) || d.target);
        const sSlug = typeof s === 'object' ? (s.slug || s.id || '') : String(s || '');
        const sDesc = typeof s === 'object' ? (s.description || '') : '';
        const sDomain = typeof s === 'object' ? (s.domain || '') : '';
        const tSlug = typeof t === 'object' ? (t.slug || t.id || '') : String(t || '');
        const tDesc = typeof t === 'object' ? (t.description || '') : '';
        const tDomain = typeof t === 'object' ? (t.domain || '') : '';
        const sMatch = (!q || sSlug.toLowerCase().includes(q) || sDesc.toLowerCase().includes(q)) && (activeChips.length === 0 || activeChips.includes(sDomain));
        const tMatch = (!q || tSlug.toLowerCase().includes(q) || tDesc.toLowerCase().includes(q)) && (activeChips.length === 0 || activeChips.includes(tDomain));
        return (sMatch && tMatch) ? 0.8 : 0.05;
      });
    }

    document.getElementById('search').oninput = filterGraph;
    })();
  </script>
</body>
</html>`;
}
