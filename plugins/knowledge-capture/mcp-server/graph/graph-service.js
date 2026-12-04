import path from 'node:path';
import { getDatabase } from '../db/connection.js';
import { normalizeWorkspaceId, stripMdExt } from '../core/storage-paths.js';
import { scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { isIndexDirty } from '../retrieval/hybrid-search.js';
import { loadScopedTelemetryMap, pickTelemetryEntry } from '../db/telemetry.js';
import { syncSqliteMetadataSync, getIndexLayerDirs } from '../db/indexer.js';
import { evaluateEntryStaleness } from '../core/memory-store.js';

/**
 * Synchronously synchronizes file metadata, FTS5 text, and graph relationships into SQLite.
 * Delegates to shared syncSqliteMetadataSync so table schemas never diverge.
 */
export function syncSqliteMetadata(workspaceRoot = process.cwd()) {
  return syncSqliteMetadataSync(workspaceRoot);
}

/**
 * Returns complete referentially-validated knowledge graph data with bi-directional degree metrics.
 * Pure read query adhering to CQS (does not mutate SQLite metadata).
 */
export function getKnowledgeGraphData(workspaceRoot) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const db = getDatabase();
  const currentWsId = normalizeWorkspaceId(resolvedRoot);
  const teleLookup = loadScopedTelemetryMap(resolvedRoot, db);

  let rawNodes = [];
  let rawLinks = [];

  if (db && !isIndexDirty(resolvedRoot)) {
    const { layerDirs } = getIndexLayerDirs(resolvedRoot);
    const partitionOrderMap = new Map();
    layerDirs.forEach((ld, idx) => {
      const pKey = `${ld.wsId}:${ld.layer}:${ld.teamSlug || ''}`;
      if (!partitionOrderMap.has(pKey)) {
        partitionOrderMap.set(pKey, idx);
      }
    });

    const rows = db.prepare(`
      SELECT m.workspace_id, m.slug as id, m.slug, m.layer, m.team_slug, m.domain, m.type, m.verified, m.trigger as description, m.path
      FROM memories m
      WHERE m.workspace_id = ? OR m.workspace_id = 'global'
    `).all(currentWsId);

    rawLinks = db.prepare(`
      SELECT DISTINCT source_layer, source_team_slug, source_path, source_slug as source, target_slug as target, rel_type as type
      FROM memories_graph
      WHERE workspace_id = ? OR workspace_id = 'global'
    `).all(currentWsId);

    const overrideMap = new Map();
    for (const l of rawLinks) {
      if (l.type === 'overrides') {
        const ovKey = `${l.source_layer}:${l.source_team_slug || ''}:${l.source_path || ''}:${String(l.source || '').toLowerCase()}`;
        if (!overrideMap.has(ovKey)) overrideMap.set(ovKey, []);
        overrideMap.get(ovKey).push(String(l.target || '').toLowerCase());
      }
    }

    const eligible = [];
    for (const r of rows) {
      const pKey = `${r.workspace_id}:${r.layer}:${r.team_slug || ''}`;
      if (!partitionOrderMap.has(pKey)) continue;
      eligible.push({ row: r, order: partitionOrderMap.get(pKey) });
    }
    eligible.sort((a, b) =>
      (a.order - b.order) ||
      path.basename(a.row.path || '').localeCompare(path.basename(b.row.path || '')) ||
      String(a.row.path || '').localeCompare(String(b.row.path || ''))
    );

    const seenSlugs = new Set();
    const overriddenSlugs = new Map(); // targetLower -> overridingCanonicalSlug
    const shadowedSlugSet = new Set();
    const activeRows = [];
    let currentOrder = null;
    let stagedOverrides = [];
    for (const { row: r, order } of eligible) {
      if (currentOrder !== null && order !== currentOrder) {
        for (const ov of stagedOverrides) {
          if (!overriddenSlugs.has(ov.target)) overriddenSlugs.set(ov.target, ov.bySlug);
        }
        stagedOverrides = [];
      }
      currentOrder = order;
      const slugLower = String(r.slug || '').toLowerCase();
      if (seenSlugs.has(slugLower) || overriddenSlugs.has(slugLower)) {
        shadowedSlugSet.add(slugLower);
        continue;
      }
      seenSlugs.add(slugLower);
      const ovKey = `${r.layer}:${r.team_slug || ''}:${r.path || ''}:${slugLower}`;
      const targets = overrideMap.get(ovKey) || [];
      for (const t of targets) {
        if (t && t !== slugLower) stagedOverrides.push({ target: t, bySlug: r.slug });
      }
      activeRows.push(r);
    }
    for (const ov of stagedOverrides) {
      if (!overriddenSlugs.has(ov.target)) overriddenSlugs.set(ov.target, ov.bySlug);
    }

    rawNodes = activeRows.map(r => {
      const tEntry = pickTelemetryEntry(teleLookup, r.workspace_id || currentWsId, r.layer, r.team_slug || '', r.slug);
      const rawEff = tEntry?.efficacy_score;
      const effScore = (typeof rawEff === 'number' && Number.isFinite(rawEff))
        ? Math.max(0.1, Math.min(1.0, rawEff))
        : 1.0;
      return {
        id: r.id,
        slug: r.slug,
        layer: r.layer,
        team_slug: r.team_slug || '',
        domain: r.domain,
        type: r.type,
        verified: r.verified,
        description: r.description,
        applied_count: tEntry?.applied_count || 0,
        recalled_count: tEntry?.recalled_count || 0,
        test_pass_count: tEntry?.test_pass_count || 0,
        test_fail_count: tEntry?.test_fail_count || 0,
        efficacy_score: effScore,
        _path: r.path || ''
      };
    });
    var shadowedTargetMap = overriddenSlugs;
    var knownShadowedSlugs = shadowedSlugSet;
  } else {
    const { activeEntries, shadowedEntries } = scanLayerEntries(resolvedRoot, 'all');
    var shadowedTargetMap = new Map();
    var knownShadowedSlugs = new Set();
    for (const se of shadowedEntries) {
      const sKey = String(se.slug || '').toLowerCase();
      if (sKey) {
        knownShadowedSlugs.add(sKey);
        if (se.shadowedBySlug && !shadowedTargetMap.has(sKey)) {
          shadowedTargetMap.set(sKey, se.shadowedBySlug);
        }
      }
    }

    rawNodes = activeEntries.map(e => {
      const entryWsId = e.layerKey === 'workspace' ? currentWsId : 'global';
      const tEntry = pickTelemetryEntry(teleLookup, entryWsId, e.layerKey, e.teamSlug || '', e.slug);
      const rawEff = tEntry?.efficacy_score;
      const effScore = (typeof rawEff === 'number' && Number.isFinite(rawEff))
        ? Math.max(0.1, Math.min(1.0, rawEff))
        : 1.0;
      return {
        id: e.slug,
        slug: e.slug,
        layer: e.layerKey,
        team_slug: e.teamSlug || '',
        domain: e.domain,
        type: e.type,
        verified: e.verified,
        description: e.trigger,
        applied_count: tEntry?.applied_count || 0,
        recalled_count: tEntry?.recalled_count || 0,
        test_pass_count: tEntry?.test_pass_count || 0,
        test_fail_count: tEntry?.test_fail_count || 0,
        efficacy_score: effScore,
        _path: e.file || ''
      };
    });

    const seenFallbackLinks = new Set();
    for (const entry of activeEntries) {
      if (Array.isArray(entry.related)) {
        for (const rel of entry.related) {
          const key = `${entry.file || entry.slug}->${rel}:related`;
          if (rel && !seenFallbackLinks.has(key)) {
            seenFallbackLinks.add(key);
            rawLinks.push({
              source_layer: entry.layerKey,
              source_team_slug: entry.teamSlug || '',
              source_path: entry.file || '',
              source: entry.slug,
              target: rel,
              type: 'related'
            });
          }
        }
      }
      if (entry.overridesList) {
        for (const ov of entry.overridesList) {
          const key = `${entry.file || entry.slug}->${ov}:overrides`;
          if (ov && !seenFallbackLinks.has(key)) {
            seenFallbackLinks.add(key);
            rawLinks.push({
              source_layer: entry.layerKey,
              source_team_slug: entry.teamSlug || '',
              source_path: entry.file || '',
              source: entry.slug,
              target: ov,
              type: 'overrides'
            });
          }
        }
      }
    }
  }

  const nodeMap = new Map();
  const precedence = { workspace: 3, private: 2, team: 1 };
  for (const n of rawNodes) {
    const slugKey = n.slug.toLowerCase();
    const existing = nodeMap.get(slugKey);
    if (!existing || (precedence[n.layer] || 0) > (precedence[existing.layer] || 0)) {
      nodeMap.set(slugKey, n);
    }
  }

  const nodes = Array.from(nodeMap.values());
  const validNodeIdLookup = new Map(nodes.map(n => [n.id.toLowerCase(), n.id]));
  const activeNodeKeys = new Set(nodes.map(n => `${n.layer}:${n.team_slug || ''}:${n.slug.toLowerCase()}`));
  const activeNodePathKeys = new Set(nodes.map(n => `${n.layer}:${n.team_slug || ''}:${n._path || ''}:${n.slug.toLowerCase()}`));

  const now = Date.now();
  for (const node of nodes) {
    node.stale = evaluateEntryStaleness(node.verified, now).isStale;
  }

  const validLinks = [];
  const overrideLinks = [];
  const brokenLinks = [];
  const seenValidLinks = new Set();
  const seenOverrideLinks = new Set();

  for (const l of rawLinks) {
    // Exclude links originating from shadowed lower-tier or shadowed sibling memories
    const sourceSlugLower = String(l.source || '').toLowerCase();
    if (l.source_path) {
      if (!activeNodePathKeys.has(`${l.source_layer}:${l.source_team_slug || ''}:${l.source_path}:${sourceSlugLower}`)) {
        continue;
      }
    } else if (l.source_layer && !activeNodeKeys.has(`${l.source_layer}:${l.source_team_slug || ''}:${sourceSlugLower}`)) {
      continue;
    }
    const canonicalSource = validNodeIdLookup.get(sourceSlugLower);
    const targetLower = String(l.target || '').toLowerCase();
    let canonicalTarget = validNodeIdLookup.get(targetLower);

    // Redirect 'related' edges pointing to an overridden lower-tier slug to the active overriding node
    if (!canonicalTarget && l.type === 'related' && shadowedTargetMap.has(targetLower)) {
      const redirectedSlug = String(shadowedTargetMap.get(targetLower) || '').toLowerCase();
      canonicalTarget = validNodeIdLookup.get(redirectedSlug);
    }

    if (canonicalSource && canonicalTarget) {
      const linkKey = `${canonicalSource.toLowerCase()}->${canonicalTarget.toLowerCase()}:${l.type}`;
      if (!seenValidLinks.has(linkKey)) {
        seenValidLinks.add(linkKey);
        validLinks.push({ source: canonicalSource, target: canonicalTarget, type: l.type });
      }
    } else if (canonicalSource && l.type === 'overrides' && knownShadowedSlugs.has(targetLower)) {
      // Valid cross-layer override targeting a shadowed lower-tier memory (excluded from brokenLinks)
      const ovKey = `${canonicalSource.toLowerCase()}->${targetLower}:overrides`;
      if (!seenOverrideLinks.has(ovKey)) {
        seenOverrideLinks.add(ovKey);
        overrideLinks.push({ source: canonicalSource, target: l.target, type: 'overrides', shadowedTarget: true });
      }
    } else {
      brokenLinks.push({ source: canonicalSource || l.source, target: canonicalTarget || l.target, type: l.type });
    }
  }

  const incomingMap = new Map();
  const outgoingMap = new Map();
  for (const n of nodes) {
    incomingMap.set(n.id, []);
    outgoingMap.set(n.id, []);
  }

  for (const l of validLinks) {
    if (outgoingMap.has(l.source)) {
      outgoingMap.get(l.source).push(l.target);
    }
    if (incomingMap.has(l.target)) {
      incomingMap.get(l.target).push(l.source);
    }
  }

  for (const node of nodes) {
    node.backlinks = incomingMap.get(node.id) || [];
    node.forwardlinks = outgoingMap.get(node.id) || [];
    node.incomingCount = node.backlinks.length;
    node.outgoingCount = node.forwardlinks.length;
    delete node._path;
  }

  const avgEfficacy = nodes.length
    ? Number((nodes.reduce((acc, n) => acc + (typeof n.efficacy_score === 'number' && Number.isFinite(n.efficacy_score) ? n.efficacy_score : 1.0), 0) / nodes.length).toFixed(2))
    : 1.0;

  return {
    nodes,
    links: validLinks,
    overrideLinks,
    brokenLinks,
    summary: {
      totalNodes: nodes.length,
      totalLinks: validLinks.length,
      overrideLinksCount: overrideLinks.length,
      brokenLinksCount: brokenLinks.length,
      staleNodesCount: nodes.filter(n => n.stale).length,
      avgEfficacyScore: avgEfficacy,
      domains: Array.from(new Set(nodes.map(n => n.domain)))
    }
  };
}

/**
 * Retrieves bi-directional graph neighbors (both outgoing references and incoming backlinks) for a given slug.
 * Supports depth (1 to 3) to retrieve full multi-hop spanning tree.
 */
export function getMemoryGraphNeighbors(workspaceRoot, slug, options = {}) {
  if (!slug) return { slug: '', outgoing: [], incoming: [] };
  const cleanSlug = stripMdExt(slug);
  const cleanKey = cleanSlug.toLowerCase();
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const depth = typeof options === 'number' ? options : (safeOpts.depth || 1);

  if (depth > 1) {
    return getMemorySpanningTree(workspaceRoot, cleanSlug, (options && typeof options === 'object') ? options : { depth });
  }

  const graph = getKnowledgeGraphData(workspaceRoot);
  const targetNode = graph.nodes.find(n => n.id.toLowerCase() === cleanKey || n.slug.toLowerCase() === cleanKey);

  const outgoing = [
    ...graph.links
      .filter(l => l.source.toLowerCase() === cleanKey)
      .map(l => ({ target_slug: l.target, rel_type: l.type })),
    ...(graph.overrideLinks || [])
      .filter(l => l.source.toLowerCase() === cleanKey)
      .map(l => ({ target_slug: l.target, rel_type: 'overrides', shadowedTarget: true }))
  ];

  const incoming = graph.links
    .filter(l => l.target.toLowerCase() === cleanKey)
    .map(l => ({ source_slug: l.source, rel_type: l.type }));

  return {
    slug: cleanSlug,
    node: targetNode || null,
    outgoing,
    incoming,
    backlinksCount: incoming.length,
    outgoingCount: outgoing.length
  };
}

/**
 * GraphRAG Multi-Hop Spanning Tree Recall.
 * Traverses bi-directional relationships (outgoing related/overrides and incoming backlinks)
 * up to maxDepth (1 to 3) to construct an interconnected sub-graph context envelope.
 */
export function getMemorySpanningTree(workspaceRoot, rootSlug, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const maxDepth = Math.max(1, Math.min(3, parseInt(safeOpts.maxDepth ?? safeOpts.depth ?? 2, 10) || 2));
  const maxNodes = Math.max(1, Math.min(30, parseInt(safeOpts.maxNodes || 15, 10) || 15));
  if (!rootSlug) {
    return { rootSlug: '', depth: maxDepth, totalDiscovered: 0, nodes: [], links: [], contextEnvelope: '' };
  }

  const cleanRoot = stripMdExt(rootSlug).toLowerCase();
  const graph = getKnowledgeGraphData(workspaceRoot);
  const nodeLookup = new Map(graph.nodes.map(n => [n.id.toLowerCase(), n]));

  const rootNode = nodeLookup.get(cleanRoot);
  if (!rootNode) {
    return { rootSlug: cleanRoot, depth: maxDepth, totalDiscovered: 0, nodes: [], links: [], contextEnvelope: '' };
  }

  const visitedSlugs = new Set([cleanRoot]);
  const discoveredNodes = [{ ...rootNode, hop: 0, pathFromRoot: [cleanRoot] }];
  const discoveredLinks = [];
  const seenLinkKeys = new Set();

  let currentLevel = [cleanRoot];

  for (let hop = 1; hop <= maxDepth; hop++) {
    const nextLevel = [];
    for (const currentSlug of currentLevel) {
      if (discoveredNodes.length >= maxNodes) break;

      // Outgoing links
      const outgoing = graph.links.filter(l => l.source.toLowerCase() === currentSlug);
      for (const link of outgoing) {
        const targetSlug = link.target.toLowerCase();
        if (!visitedSlugs.has(targetSlug)) {
          if (discoveredNodes.length >= maxNodes) continue;
          const targetNode = nodeLookup.get(targetSlug);
          if (!targetNode) continue;
          visitedSlugs.add(targetSlug);
          discoveredNodes.push({ ...targetNode, hop, relation: link.type, direction: 'outgoing', parent: currentSlug });
          nextLevel.push(targetSlug);
        }
        const linkKey = `${link.source.toLowerCase()}->${link.target.toLowerCase()}:${link.type}`;
        if (visitedSlugs.has(targetSlug) && !seenLinkKeys.has(linkKey)) {
          seenLinkKeys.add(linkKey);
          discoveredLinks.push({ source: link.source, target: link.target, type: link.type, hop, direction: 'outgoing' });
        }
        if (discoveredNodes.length >= maxNodes) break;
      }

      if (discoveredNodes.length >= maxNodes) break;

      // Incoming backlinks
      const incoming = graph.links.filter(l => l.target.toLowerCase() === currentSlug);
      for (const link of incoming) {
        const sourceSlug = link.source.toLowerCase();
        if (!visitedSlugs.has(sourceSlug)) {
          if (discoveredNodes.length >= maxNodes) continue;
          const sourceNode = nodeLookup.get(sourceSlug);
          if (!sourceNode) continue;
          visitedSlugs.add(sourceSlug);
          discoveredNodes.push({ ...sourceNode, hop, relation: link.type, direction: 'incoming', parent: currentSlug });
          nextLevel.push(sourceSlug);
        }
        const backlinkKey = `${link.source.toLowerCase()}->${link.target.toLowerCase()}:${link.type}`;
        if (visitedSlugs.has(sourceSlug) && !seenLinkKeys.has(backlinkKey)) {
          seenLinkKeys.add(backlinkKey);
          discoveredLinks.push({ source: link.source, target: link.target, type: link.type, hop, direction: 'incoming' });
        }
        if (discoveredNodes.length >= maxNodes) break;
      }
    }
    currentLevel = nextLevel;
    if (currentLevel.length === 0 || discoveredNodes.length >= maxNodes) break;
  }

  let envelope = `### 🌐 GraphRAG Spanning Tree Context Envelope (Depth: ${maxDepth}, ${discoveredNodes.length} Nodes Connected)\n\n`;
  envelope += `* **Root Memory:** \`[${rootNode.layer}] ${rootNode.slug}\` (${rootNode.type}) — ${rootNode.description}\n`;

  const hopNodes = discoveredNodes.filter(n => n.hop > 0);
  if (hopNodes.length > 0) {
    envelope += `* **Connected Knowledge Graph Sub-Tree:**\n`;
    for (const n of hopNodes) {
      const indent = '  '.repeat(n.hop);
      const relTag = n.direction === 'outgoing' ? `${n.relation}` : `referenced_by (${n.relation})`;
      envelope += `${indent}- [Hop ${n.hop}: ${relTag}] **[${n.layer}] ${n.slug}** (${n.type}): ${n.description}\n`;
    }
  }

  return {
    rootSlug: cleanRoot,
    depth: maxDepth,
    totalDiscovered: discoveredNodes.length,
    nodes: discoveredNodes,
    links: discoveredLinks,
    edges: discoveredLinks,
    contextEnvelope: envelope.trim()
  };
}

