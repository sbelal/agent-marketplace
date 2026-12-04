import fs from 'node:fs';
import path from 'node:path';
import { scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { parseYamlFrontmatter } from '../core/yaml-parser.js';
import { generateMultiVector, generateMultiVectorAsync } from '../embeddings/multi-vector.js';
import { computeDenseCosineSimilarity } from '../embeddings/heuristic-provider.js';
import { getActiveEmbeddingConfig, getEffectiveEmbeddingProviderId } from '../embeddings/onnx-provider.js';
import { loadCachedVectorsMap } from '../db/indexer.js';

function clusterItemsForConsolidation(workspaceRoot, items, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const hasExplicitThreshold = typeof safeOpts.threshold === 'number' && Number.isFinite(safeOpts.threshold);
  const threshold = hasExplicitThreshold ? Math.max(0.1, Math.min(1.0, safeOpts.threshold)) : 0.65;
  const clusters = [];
  const assigned = new Set();
  const existingSlugsLower = new Set(items.map(it => it.slug.toLowerCase()));
  const usedTargetSlugs = new Set();

  // Only cluster writable layers (workspace or private) within the same layer so merge_memory_entries can safely execute
  const writableItems = items.filter(it => it.layer === 'workspace' || it.layer === 'private');

  for (let i = 0; i < writableItems.length; i++) {
    const baseItem = writableItems[i];
    const baseKey = `${baseItem.layer}:${baseItem.slug.toLowerCase()}`;
    if (assigned.has(baseKey)) continue;

    const clusterMembers = [baseItem];
    assigned.add(baseKey);

    for (let j = i + 1; j < writableItems.length; j++) {
      const candItem = writableItems[j];
      if (candItem.layer !== baseItem.layer) continue;
      const candKey = `${candItem.layer}:${candItem.slug.toLowerCase()}`;
      if (assigned.has(candKey)) continue;

      const hasBothTriggers = Boolean(baseItem.rawTrigger && candItem.rawTrigger);
      const triggerSim = hasBothTriggers
        ? computeDenseCosineSimilarity(baseItem.multiVec.trigger_vector, candItem.multiVec.trigger_vector)
        : 0;
      const contentSim = computeDenseCosineSimilarity(
        baseItem.multiVec.content_vector,
        candItem.multiVec.content_vector
      );

      const sameDomain = baseItem.domain === candItem.domain;
      const shouldCluster = hasExplicitThreshold
        ? (triggerSim >= threshold || (sameDomain && contentSim >= Math.max(threshold, 0.55)))
        : (triggerSim >= threshold || (sameDomain && (triggerSim >= 0.50 || contentSim >= 0.55)));
      if (shouldCluster) {
        clusterMembers.push(candItem);
        assigned.add(candKey);
      }
    }

    if (clusterMembers.length > 1) {
      const primary = clusterMembers[0];
      const memberSlugs = clusterMembers.map(m => m.slug);
      const memberSlugSetLower = new Set(memberSlugs.map(s => s.toLowerCase()));
      const unifiedDomain = primary.domain;

      const prefix = primary.slug.split('-')[0];
      const combinedWords = memberSlugs
        .map(s => s.replace(/^(k8s|git|ci|docker|tf)-/, ''))
        .join('-')
        .split('-')
        .filter((w, idx, arr) => w && arr.indexOf(w) === idx && w !== prefix)
        .slice(0, 5)
        .join('-');

      const rawSlug = combinedWords ? `${prefix}-${combinedWords}` : prefix;
      let baseTargetSlug = (
        rawSlug
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/--+/g, '-')
          .slice(0, 45)
          .replace(/^-+|-+$/g, '')
      ) || 'consolidated-memory';

      // Avoid colliding with unrelated active memories or earlier cluster proposals
      let targetSlug = baseTargetSlug;
      let suffix = 2;
      while (
        usedTargetSlugs.has(targetSlug) ||
        (existingSlugsLower.has(targetSlug) && !memberSlugSetLower.has(targetSlug))
      ) {
        targetSlug = `${baseTargetSlug.slice(0, 40)}-${suffix++}`;
      }
      usedTargetSlugs.add(targetSlug);

      const mergedRelated = Array.from(new Set(
        clusterMembers
          .flatMap(m => Array.isArray(m.related) ? m.related : [])
          .filter(r => r && !memberSlugSetLower.has(String(r).toLowerCase()) && String(r).toLowerCase() !== targetSlug)
      ));
      const mergedOverrides = Array.from(new Set(
        clusterMembers
          .flatMap(m => Array.isArray(m.overridesList) ? m.overridesList : [])
          .filter(o => o && !memberSlugSetLower.has(String(o).toLowerCase()))
      ));

      const triggers = clusterMembers.map(m => m.trigger.replace(/^When\s+/i, '').replace(/\.$/, ''));
      const unifiedTrigger = `When handling ${unifiedDomain} operations involving ${triggers.join(' or ')}`;

      const whySections = clusterMembers.map(m => `- **From ${m.slug}:** ${m.trigger}`).join('\n');
      const howSections = clusterMembers.map(m => {
        // Strip only a leading document H1 heading, never # comments inside fenced code blocks
        const bodyClean = m.body.replace(/^\s*#\s+[^\n]+/, '').trim();
        return `### Guidelines from ${m.slug}\n${bodyClean}`;
      }).join('\n\n');

      const synthesizedBody = `# Consolidated ${unifiedDomain.toUpperCase()} Guidelines: ${targetSlug}\n\n## Why\nConsolidates fragmented guidelines across:\n${whySections}\n\n## How to apply\n${howSections}`;

      clusters.push({
        clusterId: `cluster-${clusters.length + 1}`,
        layer: primary.layer,
        targetLayer: primary.layer,
        domain: unifiedDomain,
        memberSlugs,
        targetSlug,
        related: mergedRelated,
        ...(mergedOverrides.length > 0 ? { overrides: mergedOverrides } : {}),
        unifiedTrigger,
        synthesizedBody,
        estimatedTokenSavingsPct: Math.round(((clusterMembers.length - 1) / clusterMembers.length) * 40),
        recommendation: `Consolidate [${memberSlugs.join(', ')}] in '${primary.layer}' layer into master rule '${targetSlug}'.`
      });
    }
  }

  return {
    workspace: workspaceRoot,
    totalMemoriesAnalyzed: items.length,
    clustersDiscovered: clusters.length,
    consolidationPotential: clusters.length > 0 ? 'HIGH' : 'OPTIMAL',
    clusters
  };
}

function loadDreamCandidates(workspaceRoot, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const targetDomain = (typeof safeOpts.domain === 'string' && safeOpts.domain.trim())
    ? safeOpts.domain.trim().toLowerCase()
    : null;
  const { activeEntries } = scanLayerEntries(resolvedRoot, 'all');
  const candidates = targetDomain
    ? activeEntries.filter(e => (e.domain || '').toLowerCase() === targetDomain)
    : activeEntries;
  const cachedVectors = loadCachedVectorsMap(resolvedRoot);
  return { resolvedRoot, candidates, cachedVectors };
}

/**
 * Synchronous Memory Dreaming & Autonomous Semantic Synthesis Engine (/kc-dream).
 */
export function dreamMemoryConsolidation(workspaceRoot = process.cwd(), options = {}) {
  const { resolvedRoot, candidates, cachedVectors } = loadDreamCandidates(workspaceRoot, options);
  const items = [];
  let hasUncached = false;

  for (const entry of candidates) {
    let body = '';
    try {
      const raw = fs.readFileSync(entry.file, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      body = parsed.body || '';
    } catch {}

    const rawTrigger = typeof entry.rawTrigger === 'string' ? entry.rawTrigger : '';
    const cacheKey = `${entry.layerKey}:${entry.teamSlug || ''}:${entry.file}`;
    const cachedVec = cachedVectors.get(cacheKey);
    if (!cachedVec) hasUncached = true;
    const multiVec = cachedVec || generateMultiVector({
      trigger: rawTrigger,
      body,
      slug: entry.slug,
      domain: entry.domain,
      type: entry.type,
      related: entry.related
    });

    items.push({
      slug: entry.slug,
      layer: entry.layerKey,
      domain: entry.domain || 'general',
      type: entry.type || 'convention',
      rawTrigger,
      trigger: entry.trigger,
      body,
      related: entry.related || [],
      overrides: entry.overrides || null,
      overridesList: entry.overridesList || [],
      multiVec
    });
  }

  // Prevent dimension mismatch if some entries had cached 384-d ONNX vectors while uncached ones fell back to 128-d
  if (hasUncached && items.some(it => it.multiVec.trigger_vector.length !== 128)) {
    for (const it of items) {
      if (it.multiVec.trigger_vector.length !== 128) {
        it.multiVec = generateMultiVector({
          trigger: it.rawTrigger,
          body: it.body,
          slug: it.slug,
          domain: it.domain,
          type: it.type,
          related: it.related
        });
      }
    }
  }

  return clusterItemsForConsolidation(resolvedRoot, items, options);
}

/**
 * Async Memory Dreaming & Autonomous Semantic Synthesis Engine (/kc-dream).
 * Uses active ONNX / Heuristic embedding provider for uncached entries.
 */
export async function dreamMemoryConsolidationAsync(workspaceRoot = process.cwd(), options = {}) {
  const { resolvedRoot, candidates, cachedVectors } = loadDreamCandidates(workspaceRoot, options);
  const initialConfig = getActiveEmbeddingConfig();
  const initialProvider = getEffectiveEmbeddingProviderId(initialConfig);
  const items = [];

  for (const entry of candidates) {
    let body = '';
    try {
      const raw = fs.readFileSync(entry.file, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      body = parsed.body || '';
    } catch {}

    const rawTrigger = typeof entry.rawTrigger === 'string' ? entry.rawTrigger : '';
    const cacheKey = `${entry.layerKey}:${entry.teamSlug || ''}:${entry.file}`;
    let multiVec = cachedVectors.get(cacheKey);
    if (!multiVec) {
      const vecInput = {
        trigger: rawTrigger,
        body,
        slug: entry.slug,
        domain: entry.domain,
        type: entry.type,
        related: entry.related
      };
      multiVec = initialConfig.engine === 'onnx'
        ? await generateMultiVectorAsync(vecInput)
        : generateMultiVector(vecInput);
    }

    items.push({
      slug: entry.slug,
      layer: entry.layerKey,
      domain: entry.domain || 'general',
      type: entry.type || 'convention',
      rawTrigger,
      trigger: entry.trigger,
      body,
      related: entry.related || [],
      overrides: entry.overrides || null,
      overridesList: entry.overridesList || [],
      multiVec
    });
  }

  const postConfig = getActiveEmbeddingConfig();
  const postProvider = getEffectiveEmbeddingProviderId(postConfig);
  if (postProvider !== initialProvider) {
    for (const it of items) {
      const vecInput = {
        trigger: it.rawTrigger,
        body: it.body,
        slug: it.slug,
        domain: it.domain,
        type: it.type,
        related: it.related
      };
      it.multiVec = postConfig.engine === 'onnx'
        ? await generateMultiVectorAsync(vecInput)
        : generateMultiVector(vecInput);
    }
  }

  return clusterItemsForConsolidation(resolvedRoot, items, options);
}
