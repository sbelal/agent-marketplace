import fs from 'node:fs';
import path from 'node:path';
import { scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { parseYamlFrontmatter } from '../core/yaml-parser.js';
import { generateMultiVector, generateMultiVectorAsync } from '../embeddings/multi-vector.js';
import { computeDenseCosineSimilarity } from '../embeddings/heuristic-provider.js';
import { getActiveEmbeddingConfig, getEffectiveEmbeddingProviderId } from '../embeddings/onnx-provider.js';
import { loadCachedVectorsMap } from '../db/indexer.js';
import { loadScopedTelemetryMap, pickTelemetryEntry } from '../db/telemetry.js';
import { normalizeWorkspaceId } from '../core/storage-paths.js';
import { getAlwaysLoadLimitForDomain, evaluateEntryStaleness } from '../core/memory-store.js';

function validateThresholdOption(rawThreshold, defaultVal = 0.65) {
  if (rawThreshold === undefined || rawThreshold === null) {
    return defaultVal;
  }
  if (typeof rawThreshold !== 'number' || !Number.isFinite(rawThreshold) || rawThreshold < 0 || rawThreshold > 1) {
    throw new Error('Invalid threshold: must be a finite number between 0 and 1.');
  }
  return rawThreshold;
}

function evaluateAlwaysLoadRecommendations(workspaceRoot, items) {
  const wsId = normalizeWorkspaceId(workspaceRoot);
  const teleMap = loadScopedTelemetryMap(workspaceRoot);
  const domainAlwaysLoadCounts = new Map();

  for (const it of items) {
    if (!it.alwaysLoad) continue;
    const dom = (it.domain || 'general').toLowerCase();
    domainAlwaysLoadCounts.set(dom, (domainAlwaysLoadCounts.get(dom) || 0) + 1);
  }

  const promote = [];
  const demote = [];
  const overCapDomains = [];

  for (const [dom, count] of domainAlwaysLoadCounts.entries()) {
    const limit = getAlwaysLoadLimitForDomain(dom);
    if (count >= Math.ceil(limit * 0.8)) {
      overCapDomains.push({
        domain: dom,
        count,
        limit,
        recommendation: `Domain '${dom}' is at ${count}/${limit} always_load entries; merge overlapping always_load rules or demote lower-value ones.`
      });
    }
  }

  for (const it of items) {
    if (it.layer !== 'workspace' && it.layer !== 'private') continue;
    const dom = (it.domain || 'general').toLowerCase();
    const limit = getAlwaysLoadLimitForDomain(dom);
    const currentCount = domainAlwaysLoadCounts.get(dom) || 0;
    const tEntry = pickTelemetryEntry(teleMap, it.layer === 'workspace' ? wsId : 'global', it.layer, it.teamSlug || '', it.slug);
    const recalled = Number(tEntry?.recalled_count || 0);
    const applied = Number(tEntry?.applied_count || 0);
    const testPasses = Number(tEntry?.test_pass_count || 0);
    const testFails = Number(tEntry?.test_fail_count || 0);
    const verifiedRuns = testPasses + testFails;
    const usage = recalled + applied;
    const efficacyStatus = verifiedRuns > 0 ? 'verified' : 'unverified';
    const efficacyScore = (verifiedRuns > 0 && typeof tEntry?.efficacy_score === 'number' && Number.isFinite(tEntry.efficacy_score))
      ? tEntry.efficacy_score
      : null;
    const staleness = evaluateEntryStaleness(it.verified);

    if (!it.alwaysLoad) {
      const meetsEfficacyGate = efficacyStatus === 'verified' ? efficacyScore >= 0.85 : true;
      if (usage >= 5 && meetsEfficacyGate && currentCount < limit) {
        const efficacyNote = efficacyStatus === 'verified'
          ? `verified efficacy (${Math.round(efficacyScore * 100)}% across ${verifiedRuns} test run(s))`
          : 'unverified efficacy (0 test feedback runs)';
        promote.push({
          slug: it.slug,
          layer: it.layer,
          domain: dom,
          usageCount: usage,
          efficacyStatus,
          efficacyScore,
          reason: `High usage (${usage} recalls/applications) and ${efficacyNote}.`
        });
      }
    } else {
      let demoteReason = null;
      if (staleness.isStale) {
        demoteReason = `Stale verification (${staleness.daysOld ?? 'missing'} days).`;
      } else if (efficacyStatus === 'verified' && efficacyScore < 0.6) {
        demoteReason = `Low verified efficacy score (${Math.round(efficacyScore * 100)}% across ${verifiedRuns} test run(s)).`;
      } else if (usage === 0 && typeof staleness.daysOld === 'number' && staleness.daysOld > 30) {
        demoteReason = `Zero recalls/applications over ${staleness.daysOld} days.`;
      }
      if (demoteReason) {
        demote.push({
          slug: it.slug,
          layer: it.layer,
          domain: dom,
          usageCount: usage,
          efficacyStatus,
          efficacyScore,
          reason: demoteReason
        });
      }
    }
  }

  return { promote, demote, overCapDomains };
}

function clusterItemsForConsolidation(workspaceRoot, items, embeddingProvider, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const threshold = validateThresholdOption(safeOpts.threshold, 0.65);
  const clusters = [];
  const assigned = new Set();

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
      const shouldCluster = triggerSim >= threshold || (sameDomain && contentSim >= Math.max(threshold, 0.55));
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

      const mergedRelated = Array.from(new Set(
        clusterMembers
          .flatMap(m => Array.isArray(m.related) ? m.related : [])
          .filter(r => r && !memberSlugSetLower.has(String(r).toLowerCase()))
      ));
      const mergedOverrides = Array.from(new Set(
        clusterMembers
          .flatMap(m => Array.isArray(m.overridesList) ? m.overridesList : [])
          .filter(o => o && !memberSlugSetLower.has(String(o).toLowerCase()))
      ));

      let minTriggerSim = Infinity;
      let maxTriggerSim = 0;
      let maxContentSim = 0;
      for (let a = 0; a < clusterMembers.length; a++) {
        for (let b = a + 1; b < clusterMembers.length; b++) {
          const ma = clusterMembers[a];
          const mb = clusterMembers[b];
          const tSim = (ma.rawTrigger && mb.rawTrigger)
            ? computeDenseCosineSimilarity(ma.multiVec.trigger_vector, mb.multiVec.trigger_vector)
            : 0;
          const cSim = computeDenseCosineSimilarity(ma.multiVec.content_vector, mb.multiVec.content_vector);
          if (tSim < minTriggerSim) minTriggerSim = tSim;
          if (tSim > maxTriggerSim) maxTriggerSim = tSim;
          if (cSim > maxContentSim) maxContentSim = cSim;
        }
      }
      if (!Number.isFinite(minTriggerSim)) minTriggerSim = 0;

      clusters.push({
        clusterId: `cluster-${clusters.length + 1}`,
        layer: primary.layer,
        targetLayer: primary.layer,
        domain: unifiedDomain,
        memberSlugs,
        members: clusterMembers.map(m => ({
          slug: m.slug,
          verified: m.verified || null,
          alwaysLoad: m.alwaysLoad,
          byteLength: Buffer.byteLength(m.body || '', 'utf8'),
          trigger: m.trigger
        })),
        similarityStats: {
          minTriggerSim: Number(minTriggerSim.toFixed(4)),
          maxTriggerSim: Number(maxTriggerSim.toFixed(4)),
          maxContentSim: Number(maxContentSim.toFixed(4))
        },
        preserveAlwaysLoad: clusterMembers.some(m => m.alwaysLoad),
        related: mergedRelated,
        ...(mergedOverrides.length > 0 ? { overrides: mergedOverrides } : {})
      });
    }
  }

  const alwaysLoadRecommendations = evaluateAlwaysLoadRecommendations(workspaceRoot, items);

  return {
    workspace: workspaceRoot,
    embeddingProvider,
    thresholdUsed: threshold,
    totalMemoriesAnalyzed: items.length,
    clustersDiscovered: clusters.length,
    clusters,
    alwaysLoadRecommendations
  };
}

function loadDreamCandidates(workspaceRoot, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  validateThresholdOption(safeOpts.threshold, 0.65);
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
 * Synchronous Deterministic Memory Clustering & Always-Load Telemetry Audit (/kc-consolidate).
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
      teamSlug: entry.teamSlug || '',
      domain: entry.domain || 'general',
      type: entry.type || 'convention',
      alwaysLoad: Boolean(entry.alwaysLoad),
      verified: entry.verified || '',
      rawTrigger,
      trigger: entry.trigger,
      body,
      related: entry.related || [],
      overrides: entry.overrides || null,
      overridesList: entry.overridesList || [],
      multiVec
    });
  }

  let effectiveProvider = getEffectiveEmbeddingProviderId(getActiveEmbeddingConfig());
  // Prevent dimension mismatch if some entries had cached 384-d ONNX vectors while uncached ones fell back to 128-d
  if (hasUncached && items.some(it => it.multiVec.trigger_vector.length !== 128)) {
    effectiveProvider = 'heuristic-128';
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
  } else if (hasUncached) {
    effectiveProvider = 'heuristic-128';
  }

  return clusterItemsForConsolidation(resolvedRoot, items, effectiveProvider, options);
}

/**
 * Async Deterministic Memory Clustering & Always-Load Telemetry Audit (/kc-consolidate).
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
      teamSlug: entry.teamSlug || '',
      domain: entry.domain || 'general',
      type: entry.type || 'convention',
      alwaysLoad: Boolean(entry.alwaysLoad),
      verified: entry.verified || '',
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

  return clusterItemsForConsolidation(resolvedRoot, items, postProvider, options);
}
