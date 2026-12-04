import fs from 'node:fs';
import { scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { parseYamlFrontmatter } from '../core/yaml-parser.js';
import { generateMultiVector, generateMultiVectorAsync } from '../embeddings/multi-vector.js';
import { computeDenseCosineSimilarity } from '../embeddings/heuristic-provider.js';
import { getActiveEmbeddingConfig, getEffectiveEmbeddingProviderId } from '../embeddings/onnx-provider.js';
import { loadCachedVectorsMap } from '../db/indexer.js';

function clusterItemsForConsolidation(workspaceRoot, items, options = {}) {
  const hasExplicitThreshold = typeof options.threshold === 'number' && Number.isFinite(options.threshold);
  const threshold = hasExplicitThreshold ? options.threshold : 0.65;
  const clusters = [];
  const assigned = new Set();

  for (let i = 0; i < items.length; i++) {
    if (assigned.has(items[i].slug)) continue;

    const clusterMembers = [items[i]];
    assigned.add(items[i].slug);

    for (let j = i + 1; j < items.length; j++) {
      if (assigned.has(items[j].slug)) continue;

      const triggerSim = computeDenseCosineSimilarity(
        items[i].multiVec.trigger_vector,
        items[j].multiVec.trigger_vector
      );
      const contentSim = computeDenseCosineSimilarity(
        items[i].multiVec.content_vector,
        items[j].multiVec.content_vector
      );

      const sameDomain = items[i].domain === items[j].domain;
      const shouldCluster = hasExplicitThreshold
        ? (triggerSim >= threshold || (sameDomain && contentSim >= Math.max(threshold, 0.55)))
        : (triggerSim >= threshold || (sameDomain && (triggerSim >= 0.50 || contentSim >= 0.55)));
      if (shouldCluster) {
        clusterMembers.push(items[j]);
        assigned.add(items[j].slug);
      }
    }

    if (clusterMembers.length > 1) {
      const primary = clusterMembers[0];
      const memberSlugs = clusterMembers.map(m => m.slug);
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
      const targetSlug = (
        rawSlug
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/--+/g, '-')
          .slice(0, 45)
          .replace(/^-+|-+$/g, '')
      ) || 'consolidated-memory';

      const triggers = clusterMembers.map(m => m.trigger.replace(/^When\s+/i, '').replace(/\.$/, ''));
      const unifiedTrigger = `When handling ${unifiedDomain} operations involving ${triggers.join(' or ')}`;

      const whySections = clusterMembers.map(m => `- **From ${m.slug}:** ${m.trigger}`).join('\n');
      const howSections = clusterMembers.map(m => {
        const bodyClean = m.body.replace(/^#\s+[^\n]+/m, '').trim();
        return `### Guidelines from ${m.slug}\n${bodyClean}`;
      }).join('\n\n');

      const synthesizedBody = `# Consolidated ${unifiedDomain.toUpperCase()} Guidelines: ${targetSlug}\n\n## Why\nConsolidates fragmented guidelines across:\n${whySections}\n\n## How to apply\n${howSections}`;

      clusters.push({
        clusterId: `cluster-${clusters.length + 1}`,
        domain: unifiedDomain,
        memberSlugs,
        targetSlug,
        unifiedTrigger,
        synthesizedBody,
        estimatedTokenSavingsPct: Math.round(((clusterMembers.length - 1) / clusterMembers.length) * 40),
        recommendation: `Consolidate [${memberSlugs.join(', ')}] into master rule '${targetSlug}'.`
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
  const targetDomain = options.domain ? options.domain.toLowerCase() : null;
  const { activeEntries } = scanLayerEntries(workspaceRoot, 'all');
  const candidates = targetDomain
    ? activeEntries.filter(e => (e.domain || '').toLowerCase() === targetDomain)
    : activeEntries;
  const cachedVectors = loadCachedVectorsMap(workspaceRoot);
  return { candidates, cachedVectors };
}

/**
 * Synchronous Memory Dreaming & Autonomous Semantic Synthesis Engine (/kc-dream).
 */
export function dreamMemoryConsolidation(workspaceRoot = process.cwd(), options = {}) {
  const { candidates, cachedVectors } = loadDreamCandidates(workspaceRoot, options);
  const items = [];
  let hasUncached = false;

  for (const entry of candidates) {
    let body = '';
    try {
      const raw = fs.readFileSync(entry.file, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      body = parsed.body || '';
    } catch {}

    const cacheKey = `${entry.layerKey}:${entry.teamSlug || ''}:${entry.file}`;
    const cachedVec = cachedVectors.get(cacheKey);
    if (!cachedVec) hasUncached = true;
    const multiVec = cachedVec || generateMultiVector({
      trigger: entry.trigger,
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
      trigger: entry.trigger,
      body,
      related: entry.related || [],
      overrides: entry.overrides || null,
      multiVec
    });
  }

  // Prevent dimension mismatch if some entries had cached 384-d ONNX vectors while uncached ones fell back to 128-d
  if (hasUncached && items.some(it => it.multiVec.trigger_vector.length !== 128)) {
    for (const it of items) {
      if (it.multiVec.trigger_vector.length !== 128) {
        it.multiVec = generateMultiVector({
          trigger: it.trigger,
          body: it.body,
          slug: it.slug,
          domain: it.domain,
          type: it.type,
          related: it.related
        });
      }
    }
  }

  return clusterItemsForConsolidation(workspaceRoot, items, options);
}

/**
 * Async Memory Dreaming & Autonomous Semantic Synthesis Engine (/kc-dream).
 * Uses active ONNX / Heuristic embedding provider for uncached entries.
 */
export async function dreamMemoryConsolidationAsync(workspaceRoot = process.cwd(), options = {}) {
  const { candidates, cachedVectors } = loadDreamCandidates(workspaceRoot, options);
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

    const cacheKey = `${entry.layerKey}:${entry.teamSlug || ''}:${entry.file}`;
    let multiVec = cachedVectors.get(cacheKey);
    if (!multiVec) {
      const vecInput = {
        trigger: entry.trigger,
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
      trigger: entry.trigger,
      body,
      related: entry.related || [],
      overrides: entry.overrides || null,
      multiVec
    });
  }

  const postConfig = getActiveEmbeddingConfig();
  const postProvider = getEffectiveEmbeddingProviderId(postConfig);
  if (postProvider !== initialProvider) {
    for (const it of items) {
      const vecInput = {
        trigger: it.trigger,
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

  return clusterItemsForConsolidation(workspaceRoot, items, options);
}
