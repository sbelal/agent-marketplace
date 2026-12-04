import fs from 'node:fs';
import path from 'node:path';
import { scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { parseYamlFrontmatter } from '../core/yaml-parser.js';
import { generateMultiVector, generateMultiVectorAsync } from '../embeddings/multi-vector.js';
import { computeDenseCosineSimilarity } from '../embeddings/heuristic-provider.js';
import { getActiveEmbeddingConfig, getEffectiveEmbeddingProviderId } from '../embeddings/onnx-provider.js';
import { loadCachedVectorsMap } from '../db/indexer.js';

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasAffirmativeToolMention(text, tool) {
  const toolRe = new RegExp(`\\b${escapeRegex(tool)}\\b`, 'i');
  if (!toolRe.test(text)) return false;

  const lines = text.split(/\r?\n/);
  const negationBeforeRe = new RegExp(`\\b(?:never|do\\s+not|don't|avoid|stop\\s+using|instead\\s+of|not\\s+use|replace|over)\\b[^\\n;.]*\\b${escapeRegex(tool)}\\b`, 'i');
  const negationAfterRe = new RegExp(`\\b${escapeRegex(tool)}\\b[^\\n;.]*\\b(?:is\\s+deprecated|deprecated|prohibited|forbidden|must\\s+not|not\\s+allowed)\\b`, 'i');

  for (const line of lines) {
    if (!toolRe.test(line)) continue;
    // Split on sentence boundaries (semicolons or period followed by space/EOL) without breaking negation lists or filenames
    const clauses = line.split(/[;]+|\.(?=\s|$)/);
    for (const clause of clauses) {
      if (!toolRe.test(clause)) continue;
      if (!negationBeforeRe.test(clause) && !negationAfterRe.test(clause)) {
        return true;
      }
    }
  }
  return false;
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
  // Linear token-based matcher avoids quadratic backtracking on slash/dot-heavy non-matching lines
  const configTokenRe = /^(?:[a-zA-Z0-9_\-.]+\/)*[a-zA-Z0-9_\-.]+\.(?:json|ya?ml|toml|conf|config\.[a-z]+)$/i;

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock || negationLineRe.test(line)) continue;

    // Strip URLs and user home paths before extracting workspace config filenames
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

function analyzeContradictionsAndDrifts(workspaceRoot, entryVectors, allKnownSlugs, shadowedSet, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const hasExplicitThreshold = typeof safeOpts.threshold === 'number' && Number.isFinite(safeOpts.threshold);
  const threshold = hasExplicitThreshold ? safeOpts.threshold : 0.65;
  const contradictions = [];
  const ambiguousPairs = [];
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
      const sameDomain = a.entry.domain && b.entry.domain && a.entry.domain === b.entry.domain;

      if (triggerSim >= threshold || (!hasExplicitThreshold && sameDomain && triggerSim >= 0.50)) {
        const textA = `${a.entry.trigger}\n${a.body}`;
        const textB = `${b.entry.trigger}\n${b.body}`;

        const toolchains = [
          ['pnpm', 'npm'],
          ['pnpm', 'yarn'],
          ['yarn', 'npm'],
          ['bun', 'npm'],
          ['jest', 'vitest'],
          ['mocha', 'jest'],
          ['pipenv', 'poetry'],
          ['poetry', 'uv']
        ];

        let conflictReason = null;
        let severity = 'medium';

        for (const [tool1, tool2] of toolchains) {
          const aUses1 = hasAffirmativeToolMention(textA, tool1);
          const bUses2 = hasAffirmativeToolMention(textB, tool2);
          const aUses2 = hasAffirmativeToolMention(textA, tool2);
          const bUses1 = hasAffirmativeToolMention(textB, tool1);

          if ((aUses1 && !aUses2 && bUses2 && !bUses1) || (aUses2 && !aUses1 && bUses1 && !bUses2)) {
            const firstTool = (aUses1 && !aUses2 && bUses2 && !bUses1) ? tool1 : tool2;
            const secondTool = firstTool === tool1 ? tool2 : tool1;
            conflictReason = `Opposing toolchain recommendations: ${a.entry.slug} mandates '${firstTool}' while ${b.entry.slug} mandates '${secondTool}'.`;
            severity = 'high';
            break;
          }
        }

        if (!conflictReason) {
          const positiveReg = /\b(always|must|require|required|enforce|mandatory|should always|ensure)\b/i;
          const negativeReg = /\b(never|do not|don't|prohibit|prohibited|forbidden|avoid|must not|cannot)\b/i;

          const aPos = positiveReg.test(textA);
          const aNeg = negativeReg.test(textA);
          const bPos = positiveReg.test(textB);
          const bNeg = negativeReg.test(textB);

          if ((aPos && !aNeg && bNeg && !bPos) || (aNeg && !aPos && bPos && !bNeg)) {
            conflictReason = `Direct directive polarity conflict: ${a.entry.slug} and ${b.entry.slug} prescribe conflicting mandatory vs prohibited rules for similar situations.`;
            severity = 'high';
          } else if (triggerSim >= 0.85) {
            conflictReason = `High trigger duplication without explicit inheritance: ${a.entry.slug} and ${b.entry.slug} fire on virtually identical scenarios (trigger similarity: ${Math.round(triggerSim * 100)}%).`;
            severity = 'medium';
          } else if (triggerSim >= 0.55 && ((aPos && bNeg) || (aNeg && bPos))) {
            ambiguousPairs.push({
              slug_a: a.entry.slug,
              slug_b: b.entry.slug,
              domain: a.entry.domain || 'general',
              trigger_similarity: Math.round(triggerSim * 100),
              excerpt_a: textA.slice(0, 200).trim(),
              excerpt_b: textB.slice(0, 200).trim(),
              note: 'Both memories mix positive and negative directives on overlapping scenarios; verify nuance via LLM review.'
            });
          }
        }

        if (conflictReason) {
          contradictions.push({
            type: 'semantic_contradiction',
            severity,
            slug_a: a.entry.slug,
            layer_a: a.entry.layerKey,
            slug_b: b.entry.slug,
            layer_b: b.entry.layerKey,
            domain: a.entry.domain || 'general',
            trigger_similarity: Math.round(triggerSim * 100),
            conflict_reason: conflictReason,
            evidence: {
              excerpt_a: textA.slice(0, 240).trim(),
              excerpt_b: textB.slice(0, 240).trim()
            },
            remediation: (() => {
              const rank = { workspace: 3, private: 2, team: 1 };
              if (a.entry.layerKey !== b.entry.layerKey) {
                const lowerEntry = (rank[a.entry.layerKey] || 0) >= (rank[b.entry.layerKey] || 0) ? b.entry : a.entry;
                return `Declare 'overrides: ${lowerEntry.slug}' in the higher-tier memory file.`;
              }
              return `Consolidate ${a.entry.slug} and ${b.entry.slug} into a unified rule via /kc-consolidate.`;
            })()
          });
        }
      }
    }
  }

  let targetNodeEngine = null;
  const pkgPath = path.join(workspaceRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.engines && pkg.engines.node) {
        targetNodeEngine = pkg.engines.node;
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

    if (targetNodeEngine && /node/i.test(body)) {
      const reqMatch = targetNodeEngine.match(/(?:>=?\s*|\^|~|^v?)([0-9]+)/);
      if (reqMatch) {
        const minRequired = parseInt(reqMatch[1], 10);
        // Strip fenced code blocks and only the source/negated side of migrations (keeping outdated target versions)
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

  return {
    workspace: workspaceRoot,
    total_memories_checked: entryVectors.length,
    contradictions_count: contradictions.length,
    drifts_count: drifts.length,
    ambiguous_pairs_count: ambiguousPairs.length,
    status: (contradictions.length === 0 && drifts.length === 0) ? 'HEALTHY' : 'DRIFT_DETECTED',
    contradictions,
    drifts,
    ambiguous_pairs: ambiguousPairs
  };
}

function prepareEntriesForAudit(workspaceRoot, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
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
 * Synchronous Semantic Contradiction & Codebase Drift Detection Engine.
 * Reuses cached SQLite vectors (including ONNX 384-d when indexed) or generates synchronous heuristic vectors.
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

  if (hasUncached && entryVectors.some(ev => ev.multiVec.trigger_vector.length !== 128)) {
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
  }

  return analyzeContradictionsAndDrifts(resolvedRoot, entryVectors, allKnownSlugs, shadowedSet, options);
}

/**
 * Async Semantic Contradiction & Codebase Drift Detection Engine.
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

  return analyzeContradictionsAndDrifts(resolvedRoot, entryVectors, allKnownSlugs, shadowedSet, options);
}
