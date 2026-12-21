import fs from 'node:fs';
import path from 'node:path';
import { scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { parseYamlFrontmatter } from '../core/yaml-parser.js';
import { generateMultiVector, generateMultiVectorAsync } from '../embeddings/multi-vector.js';
import { computeDenseCosineSimilarity } from '../embeddings/heuristic-provider.js';
import { getActiveEmbeddingConfig, getEffectiveEmbeddingProviderId } from '../embeddings/onnx-provider.js';
import { loadCachedVectorsMap } from '../db/indexer.js';

function validateThresholdOption(rawThreshold, defaultVal = 0.65) {
  if (rawThreshold === undefined || rawThreshold === null) {
    return defaultVal;
  }
  if (typeof rawThreshold !== 'number' || !Number.isFinite(rawThreshold) || rawThreshold < 0 || rawThreshold > 1) {
    throw new Error('Invalid threshold: must be a finite number between 0 and 1.');
  }
  return rawThreshold;
}

function findFileInWorkspace(workspaceRoot, ref) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const candidate = path.resolve(resolvedRoot, String(ref || ''));
  const rel = path.relative(resolvedRoot, candidate);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    return false;
  }
  if (fs.existsSync(candidate)) return true;
  if (ref.includes('/') || ref.includes('\\')) return false;

  const targetLower = ref.toLowerCase();
  const queue = [{ dir: resolvedRoot, depth: 0 }];
  let visitedDirs = 0;
  const maxVisitedDirs = 500;
  while (queue.length > 0 && visitedDirs < maxVisitedDirs) {
    const { dir, depth } = queue.shift();
    visitedDirs++;
    if (depth > 3) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.toLowerCase() === targetLower) {
          return true;
        }
        if (entry.isDirectory() && depth < 3 && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
          queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
        }
      }
    } catch {}
  }
  return false;
}

function extractAffirmativeConfigReferences(body) {
  const refs = new Set();
  const lines = body.split(/\r?\n/);
  let inCodeBlock = false;
  const negationLineRe = /\b(?:never|do\s+not|don't|avoid|instead\s+of|deprecated|obsolete|removed|replace)\b/i;
  const configTokenRe = /^(?:[a-zA-Z0-9_\-.]+\/)*[a-zA-Z0-9_\-.]+\.(?:json|ya?ml|toml|conf|config\.[a-z]+)$/i;

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock || negationLineRe.test(line)) continue;

    const cleanLine = line
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/(?:^|[\s`('"])~\/\S+/g, ' ');

    const tokens = cleanLine.split(/[\s`'"()[\]{}<>,;:!?]+/);
    for (const rawTok of tokens) {
      if (!rawTok || rawTok.length > 260) continue;
      const stripped = rawTok.replace(/^\.+/, (m) => (m === '.' || m === '..' ? m : m)).replace(/\.+$/, '');
      if (!stripped || stripped.startsWith('/')) continue;
      if (!configTokenRe.test(stripped)) continue;
      const clean = stripped.replace(/^\.\//, '');
      const base = path.basename(clean).toLowerCase();
      if (base.startsWith('.') || base.includes('config') || base.includes('docker') || base.includes('lint') || clean.includes('/')) {
        refs.add(clean);
      }
    }
  }
  return Array.from(refs);
}

function analyzeDriftsAndOverlaps(workspaceRoot, entryVectors, allKnownSlugs, shadowedSet, embeddingProvider, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const threshold = validateThresholdOption(safeOpts.threshold, 0.65);
  const overlappingPairs = [];
  const drifts = [];

  for (let i = 0; i < entryVectors.length; i++) {
    for (let j = i + 1; j < entryVectors.length; j++) {
      const a = entryVectors[i];
      const b = entryVectors[j];

      const aOverrides = (a.entry.overridesList || []).map(s => s.toLowerCase());
      const bOverrides = (b.entry.overridesList || []).map(s => s.toLowerCase());
      if (aOverrides.includes(b.entry.slug.toLowerCase()) || bOverrides.includes(a.entry.slug.toLowerCase())) {
        continue;
      }
      const aKey = `${a.entry.layerKey}:${a.entry.teamSlug || ''}:${a.entry.file || ''}:${a.entry.slug.toLowerCase()}`;
      const bKey = `${b.entry.layerKey}:${b.entry.teamSlug || ''}:${b.entry.file || ''}:${b.entry.slug.toLowerCase()}`;
      if (shadowedSet.has(aKey) || shadowedSet.has(bKey)) {
        continue;
      }

      const hasBothTriggers = Boolean(a.rawTrigger && b.rawTrigger);
      const triggerSim = hasBothTriggers
        ? computeDenseCosineSimilarity(a.multiVec.trigger_vector, b.multiVec.trigger_vector)
        : 0;
      const contentSim = computeDenseCosineSimilarity(a.multiVec.content_vector, b.multiVec.content_vector);
      const sameDomain = Boolean(a.entry.domain && b.entry.domain && a.entry.domain === b.entry.domain);

      if (triggerSim >= threshold || (sameDomain && contentSim >= threshold)) {
        const textA = `${a.entry.trigger}\n${a.body}`;
        const textB = `${b.entry.trigger}\n${b.body}`;
        overlappingPairs.push({
          slug_a: a.entry.slug,
          layer_a: a.entry.layerKey,
          slug_b: b.entry.slug,
          layer_b: b.entry.layerKey,
          domain: a.entry.domain || 'general',
          same_domain: sameDomain,
          trigger_similarity: Number(triggerSim.toFixed(4)),
          content_similarity: Number(contentSim.toFixed(4)),
          embedding_provider: embeddingProvider,
          excerpt_a: textA.slice(0, 240).trim(),
          excerpt_b: textB.slice(0, 240).trim(),
          note: 'High vector overlap without explicit override; load full bodies on the host agent to adjudicate semantic contradiction or consolidation.'
        });
      }
    }
  }

  overlappingPairs.sort((a, b) =>
    (b.trigger_similarity - a.trigger_similarity) ||
    (b.content_similarity - a.content_similarity)
  );

  let targetNodeEngine = null;
  const pkgPath = path.join(workspaceRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg && typeof pkg.engines === 'object' && pkg.engines !== null && typeof pkg.engines.node === 'string' && pkg.engines.node.trim()) {
        targetNodeEngine = pkg.engines.node.trim();
      }
    } catch {}
  }
  if (!targetNodeEngine) {
    for (const verFile of ['.nvmrc', '.node-version']) {
      const verPath = path.join(workspaceRoot, verFile);
      if (fs.existsSync(verPath)) {
        try {
          const rawVer = fs.readFileSync(verPath, 'utf8').trim();
          const numMatch = rawVer.match(/^v?([0-9]+(?:\.[0-9]+)*)/i);
          if (numMatch) {
            targetNodeEngine = `>=${numMatch[1]} (${verFile})`;
            break;
          }
        } catch {}
      }
    }
  }

  const now = Date.now();
  const ONE_DAY_MS = 24 * 3600 * 1000;

  for (const item of entryVectors) {
    const entry = item.entry;
    const body = item.body;

    if (!entry.verified) {
      drifts.push({
        slug: entry.slug,
        layer: entry.layerKey,
        type: 'missing_verification',
        severity: 'low',
        detail: `Memory entry has no 'verified: YYYY-MM-DD' timestamp.`,
        remediation: `Inspect rule accuracy and add 'verified: ${new Date().toISOString().slice(0, 10)}'.`
      });
    } else {
      const vDate = new Date(entry.verified);
      if (isNaN(vDate.getTime())) {
        drifts.push({
          slug: entry.slug,
          layer: entry.layerKey,
          type: 'invalid_verification',
          severity: 'low',
          detail: `Memory entry has an invalid 'verified' timestamp: '${entry.verified}'. Expected YYYY-MM-DD.`,
          remediation: `Inspect rule accuracy and update 'verified: ${new Date().toISOString().slice(0, 10)}'.`
        });
      } else {
        const daysOld = Math.floor((now - vDate.getTime()) / ONE_DAY_MS);
        if (daysOld > 180) {
          drifts.push({
            slug: entry.slug,
            layer: entry.layerKey,
            type: 'staleness_drift',
            severity: daysOld > 365 ? 'high' : 'medium',
            detail: `Memory verified ${daysOld} days ago (last verified: ${entry.verified}). May no longer reflect modern conventions.`,
            remediation: `Re-validate rule against modern codebase and update 'verified:' timestamp or deprecate.`
          });
        }
      }
    }

    const targetOverrides = entry.overridesList && entry.overridesList.length > 0
      ? entry.overridesList
      : (entry.overrides ? String(entry.overrides).split(',').map(s => s.trim()).filter(Boolean) : []);

    for (const targetSlug of targetOverrides) {
      if (!allKnownSlugs.has(targetSlug.toLowerCase())) {
        drifts.push({
          slug: entry.slug,
          layer: entry.layerKey,
          type: 'dangling_override_drift',
          severity: 'medium',
          detail: `Entry declares 'overrides: ${targetSlug}', but target slug '${targetSlug}' does not exist in any layer.`,
          remediation: `Remove 'overrides: ${targetSlug}' or rename to matching upstream slug.`
        });
      }
    }

    if (Array.isArray(entry.related)) {
      for (const rel of entry.related) {
        if (rel && !allKnownSlugs.has(rel.toLowerCase())) {
          drifts.push({
            slug: entry.slug,
            layer: entry.layerKey,
            type: 'broken_related_link',
            severity: 'low',
            detail: `Lateral related link '${rel}' points to a non-existent slug.`,
            remediation: `Prune or update '${rel}' in 'related:' frontmatter.`
          });
        }
      }
    }

    const referencedFiles = extractAffirmativeConfigReferences(body);
    for (const ref of referencedFiles) {
      if (!findFileInWorkspace(workspaceRoot, ref)) {
        drifts.push({
          slug: entry.slug,
          layer: entry.layerKey,
          type: 'referenced_file_missing',
          severity: 'medium',
          detail: `Memory references configuration file '${ref}' which does not exist in the current workspace.`,
          remediation: `Update memory to reflect current configuration files or remove obsolete reference.`
        });
      }
    }

    if (typeof targetNodeEngine === 'string' && targetNodeEngine && /node/i.test(body)) {
      const reqMatch = targetNodeEngine.match(/(?:>=?\s*|\^|~|^v?)([0-9]+)/);
      if (reqMatch) {
        const minRequired = parseInt(reqMatch[1], 10);
        const bodyNoCode = body.replace(/```[\s\S]*?```/g, ' ');
        const sanitizedBody = bodyNoCode
          .replace(
            /\b(?:from|migrating\s+from|upgrading\s+from)\s+Node(?:\.js)?\s+(?:v|version\s+)?[0-9]+(?=\s*(?:to|->|→))/gi,
            ' '
          )
          .replace(
            /\b(?:dropped|legacy|never\s+use|do\s+not\s+use|don't\s+use|avoid|deprecated\s+in|prior\s+to)\s+Node(?:\.js)?\s+(?:v|version\s+)?[0-9]+/gi,
            ' '
          );
        const nonRuntimePrefixRe = /\b(?:worker|cluster|graph|tree|dom|ast|k8s|kubernetes|mesh|replica|child|parent|leaf|root|peer|edge)\s+$/i;
        const versionRegex = /\bNode(\.js)?\s+(?:(v|version\s+))?([0-9]+)\b/gi;
        const flaggedVersions = new Set();
        let match;
        while ((match = versionRegex.exec(sanitizedBody)) !== null) {
          const hasExplicitJsOrPrefix = Boolean(match[1] || match[2]);
          const statedVersion = parseInt(match[3], 10);
          const preceding = sanitizedBody.slice(Math.max(0, match.index - 24), match.index);
          if (!hasExplicitJsOrPrefix && (statedVersion < 6 || nonRuntimePrefixRe.test(preceding))) continue;
          if (statedVersion < minRequired && !flaggedVersions.has(statedVersion)) {
            flaggedVersions.add(statedVersion);
            drifts.push({
              slug: entry.slug,
              layer: entry.layerKey,
              type: 'runtime_engine_drift',
              severity: 'high',
              detail: `Memory references Node ${statedVersion}, but repository enforces '${targetNodeEngine}'.`,
              remediation: `Update memory guideline to target current Node runtime requirement (${targetNodeEngine}).`
            });
          }
        }
      }
    }
  }

  let status = 'HEALTHY';
  if (drifts.length > 0) {
    status = 'DRIFT_DETECTED';
  } else if (overlappingPairs.length > 0) {
    status = 'REVIEW_RECOMMENDED';
  }

  return {
    workspace: workspaceRoot,
    embedding_provider: embeddingProvider,
    threshold_used: threshold,
    total_memories_checked: entryVectors.length,
    drifts_count: drifts.length,
    overlapping_pairs_count: overlappingPairs.length,
    status,
    drifts,
    overlapping_pairs: overlappingPairs
  };
}

function prepareEntriesForAudit(workspaceRoot, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  validateThresholdOption(safeOpts.threshold, 0.65);
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const { activeEntries, shadowedEntries } = scanLayerEntries(resolvedRoot, 'all');
  let targetEntries = activeEntries;
  if (typeof safeOpts.domain === 'string' && safeOpts.domain.trim()) {
    const dLower = safeOpts.domain.trim().toLowerCase();
    targetEntries = activeEntries.filter(e => (e.domain || '').toLowerCase() === dLower);
  }

  const allKnownSlugs = new Map();
  for (const entry of activeEntries) {
    allKnownSlugs.set(entry.slug.toLowerCase(), entry);
  }
  for (const entry of shadowedEntries) {
    allKnownSlugs.set(entry.slug.toLowerCase(), entry);
  }

  const shadowedSet = new Set();
  for (const shadowed of shadowedEntries) {
    shadowedSet.add(`${shadowed.layerKey}:${shadowed.teamSlug || ''}:${shadowed.file || ''}:${shadowed.slug.toLowerCase()}`);
  }

  const cachedVectors = loadCachedVectorsMap(resolvedRoot);
  return { resolvedRoot, targetEntries, allKnownSlugs, shadowedSet, cachedVectors };
}

/**
 * Synchronous Deterministic Codebase Drift & Overlapping Pair Detection Engine.
 */
export function detectContradictionsAndDrift(workspaceRoot = process.cwd(), options = {}) {
  const { resolvedRoot, targetEntries, allKnownSlugs, shadowedSet, cachedVectors } = prepareEntriesForAudit(workspaceRoot, options);

  const entryVectors = [];
  let hasUncached = false;
  for (const entry of targetEntries) {
    let body = '';
    let fm = {};
    try {
      const raw = fs.readFileSync(entry.file, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      body = parsed.body || '';
      fm = parsed.frontmatter || {};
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

    entryVectors.push({ entry, body, fm, rawTrigger, multiVec });
  }

  let effectiveProvider = getEffectiveEmbeddingProviderId(getActiveEmbeddingConfig());
  if (hasUncached && entryVectors.some(ev => ev.multiVec.trigger_vector.length !== 128)) {
    effectiveProvider = 'heuristic-128';
    for (const ev of entryVectors) {
      if (ev.multiVec.trigger_vector.length !== 128) {
        ev.multiVec = generateMultiVector({
          trigger: ev.rawTrigger,
          body: ev.body,
          slug: ev.entry.slug,
          domain: ev.entry.domain,
          type: ev.entry.type,
          related: ev.entry.related
        });
      }
    }
  } else if (hasUncached) {
    effectiveProvider = 'heuristic-128';
  }

  return analyzeDriftsAndOverlaps(resolvedRoot, entryVectors, allKnownSlugs, shadowedSet, effectiveProvider, options);
}

/**
 * Async Deterministic Codebase Drift & Overlapping Pair Detection Engine.
 * Uses active ONNX / Heuristic embedding provider for uncached entries.
 */
export async function detectContradictionsAndDriftAsync(workspaceRoot = process.cwd(), options = {}) {
  const { resolvedRoot, targetEntries, allKnownSlugs, shadowedSet, cachedVectors } = prepareEntriesForAudit(workspaceRoot, options);
  const initialConfig = getActiveEmbeddingConfig();
  const initialProvider = getEffectiveEmbeddingProviderId(initialConfig);

  const entryVectors = [];
  for (const entry of targetEntries) {
    let body = '';
    let fm = {};
    try {
      const raw = fs.readFileSync(entry.file, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      body = parsed.body || '';
      fm = parsed.frontmatter || {};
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

    entryVectors.push({ entry, body, fm, rawTrigger, multiVec });
  }

  const postConfig = getActiveEmbeddingConfig();
  const postProvider = getEffectiveEmbeddingProviderId(postConfig);
  if (postProvider !== initialProvider) {
    for (const ev of entryVectors) {
      const vecInput = {
        trigger: ev.rawTrigger,
        body: ev.body,
        slug: ev.entry.slug,
        domain: ev.entry.domain,
        type: ev.entry.type,
        related: ev.entry.related
      };
      ev.multiVec = postConfig.engine === 'onnx'
        ? await generateMultiVectorAsync(vecInput)
        : generateMultiVector(vecInput);
    }
  }

  return analyzeDriftsAndOverlaps(resolvedRoot, entryVectors, allKnownSlugs, shadowedSet, postProvider, options);
}
