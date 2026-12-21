import fs from 'node:fs';
import path from 'node:path';
import { getDatabase } from '../db/connection.js';
import { normalizeWorkspaceId, stripMdExt } from '../core/storage-paths.js';
import {
  MAX_ALWAYS_LOAD_PER_DOMAIN,
  MAX_ALWAYS_LOAD_GENERAL,
  DEFAULT_ALWAYS_LOAD_READ_LIMIT,
  MAX_ALWAYS_LOAD_READ_LIMIT,
  compareAlwaysLoadPriority
} from '../core/memory-store.js';
import { parseYamlFrontmatter, parseInlineArrayOrList } from '../core/yaml-parser.js';
import { findMarkdownFiles, scanLayerEntries } from './shadow-resolver.js';
import { tokenizeText, computeCosineSimilarity } from '../embeddings/heuristic-provider.js';
import { getActiveEmbeddingConfig, getEffectiveEmbeddingProviderId, generateEmbedding } from '../embeddings/onnx-provider.js';
import { generateMultiVector, generateMultiVectorAsync, computeMultiVectorSimilarity } from '../embeddings/multi-vector.js';
import { emitTelemetryEvent, loadScopedTelemetryMap, pickTelemetryEntry } from '../db/telemetry.js';
import { syncSqliteCore, getIndexLayerDirs, bufferOrJsonToArray, has384ProviderMismatch } from '../db/indexer.js';

function isVectorTupleValidForDim(tVal, cVal, eVal, dim) {
  if (!tVal || !cVal || !eVal) return false;
  const tv = bufferOrJsonToArray(tVal);
  const cv = bufferOrJsonToArray(cVal);
  const ev = bufferOrJsonToArray(eVal);
  return Boolean(tv && cv && ev && tv.length === dim && cv.length === dim && ev.length === dim);
}

/**
 * Checks if the SQLite cache is dirty (files modified, added, deleted, or missing active-dimension/provider vectors).
 * Pure query, side-effect free. Uses bulk SQLite queries (no N+1 per-file SELECTs).
 */
export function isIndexDirty(workspaceRoot = process.cwd()) {
  const db = getDatabase();
  if (!db) return true;

  const { layerDirs, currentWsId } = getIndexLayerDirs(workspaceRoot);
  const activeConfig = getActiveEmbeddingConfig();
  if (has384ProviderMismatch(db, activeConfig)) {
    return true;
  }

  let rowMap = new Map();
  let vecMap = new Map();
  let dbCount = 0;

  try {
    const memRows = db.prepare(`
      SELECT workspace_id, layer, team_slug, path, mtime, size, trigger_vector, content_vector, entity_vector
      FROM memories
      WHERE workspace_id = ? OR workspace_id = 'global'
    `).all(currentWsId);
    dbCount = memRows.length;
    for (const r of memRows) {
      rowMap.set(`${r.workspace_id}:${r.layer}:${r.team_slug || ''}:${r.path}`, r);
    }

    const dimRows = db.prepare(`
      SELECT workspace_id, layer, team_slug, path, mtime, size, trigger_vector, content_vector, entity_vector
      FROM memory_vectors
      WHERE (workspace_id = ? OR workspace_id = 'global') AND dimensions = ?
    `).all(currentWsId, activeConfig.dimensions);
    for (const vr of dimRows) {
      vecMap.set(`${vr.workspace_id}:${vr.layer}:${vr.team_slug || ''}:${vr.path}`, vr);
    }
  } catch {
    return true;
  }

  let diskCount = 0;
  for (const { dir, wsId, layer, teamSlug, excludeDirs, excludeNestedGitRepos } of layerDirs) {
    const files = findMarkdownFiles(dir, { excludeDirs, excludeNestedGitRepos });
    for (const f of files) {
      const base = stripMdExt(f);
      if (base.toUpperCase() === 'README') continue;
      diskCount++;
      try {
        const stats = fs.statSync(f);
        const mtime = Math.floor(stats.mtimeMs);
        const size = stats.size;
        const key = `${wsId}:${layer}:${teamSlug || ''}:${f}`;
        const row = rowMap.get(key);
        if (!row || row.mtime !== mtime) {
          return true;
        }
        if (row.size !== null && row.size !== undefined && row.size !== size) {
          return true;
        }
        const hasMainVec = isVectorTupleValidForDim(row.trigger_vector, row.content_vector, row.entity_vector, activeConfig.dimensions);
        if (!hasMainVec) {
          const dimRow = vecMap.get(key);
          const hasCachedDimVec = Boolean(
            dimRow &&
            dimRow.mtime === mtime &&
            (dimRow.size === null || dimRow.size === undefined || dimRow.size === size) &&
            isVectorTupleValidForDim(dimRow.trigger_vector, dimRow.content_vector, dimRow.entity_vector, activeConfig.dimensions)
          );
          if (!hasCachedDimVec) {
            return true;
          }
        }
      } catch {
        return true;
      }
    }
  }

  if (dbCount !== diskCount) {
    return true;
  }

  return false;
}

/**
 * Synchronizes file metadata, FTS5 index, graph relationships, and semantic embeddings into SQLite.
 * Partitioned per workspace and layer (Workspace, Private, Team).
 */
export async function syncSqliteIndex(workspaceRoot = process.cwd()) {
  return syncSqliteCore(workspaceRoot, { computeVectors: true });
}

function resolveSearchLimit(rawLimit, defaultLimit = 10) {
  if (rawLimit === undefined || rawLimit === null) return defaultLimit;
  if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 50) {
    throw new Error('Invalid limit: must be an integer between 1 and 50.');
  }
  return rawLimit;
}

function resolveEfficacyMetadata(tEntry) {
  const verifiedRuns = Number(tEntry?.test_pass_count || 0) + Number(tEntry?.test_fail_count || 0);
  const rawEff = tEntry?.efficacy_score;
  const isVerified = verifiedRuns > 0 && typeof rawEff === 'number' && Number.isFinite(rawEff);
  const effectiveMultiplierScore = isVerified ? Math.max(0.1, Math.min(1.0, rawEff)) : 1.0;
  return {
    efficacyStatus: isVerified ? 'verified' : 'unverified',
    efficacyScore: isVerified ? effectiveMultiplierScore : null,
    effectiveMultiplierScore
  };
}

/**
 * File-based search fallback for environments without SQLite.
 */
export function searchMemoriesFileBasedFallback(workspaceRoot, queryText, options = {}) {
  const limit = resolveSearchLimit(options?.limit, 10);
  const { activeEntries } = scanLayerEntries(workspaceRoot, 'all');
  const tokens = tokenizeText(queryText);
  if (!tokens.length) return [];

  const currentWsId = normalizeWorkspaceId(path.resolve(workspaceRoot || process.cwd()));
  const teleLookup = loadScopedTelemetryMap(workspaceRoot, null);

  const scored = [];
  const precedence = { workspace: 3, private: 2, team: 1 };

  for (const entry of activeEntries) {
    const entryTokens = tokenizeText(`${entry.slug} ${entry.domain} ${entry.type} ${entry.trigger}`);
    const sim = computeCosineSimilarity(tokens, entryTokens);

    let matchCount = 0;
    const lowerTrigger = entry.trigger.toLowerCase();
    const lowerSlug = entry.slug.toLowerCase();
    for (const t of tokens) {
      if (lowerTrigger.includes(t) || lowerSlug.includes(t)) {
        matchCount++;
      }
    }

    const keywordBoost = matchCount / tokens.length;
    const combinedScore = (sim * 0.6) + (keywordBoost * 0.4);

    if (combinedScore > 0.05) {
      const entryWsId = entry.layerKey === 'workspace' ? currentWsId : 'global';
      const tEntry = pickTelemetryEntry(teleLookup, entryWsId, entry.layerKey, entry.teamSlug || '', entry.slug);
      const { efficacyStatus, efficacyScore, effectiveMultiplierScore } = resolveEfficacyMetadata(tEntry);
      const baseConfidence = Math.round(Math.min(1.0, combinedScore * 1.5) * 100);
      const modulatedConfidence = Math.round(baseConfidence * (0.6 + 0.4 * effectiveMultiplierScore));
      scored.push({
        slug: entry.slug,
        layer: entry.layerKey,
        teamSlug: entry.teamSlug || null,
        domain: entry.domain,
        type: entry.type,
        description: entry.trigger,
        confidence: modulatedConfidence,
        confidenceDecimal: modulatedConfidence / 100,
        embeddingProvider: 'file-fallback',
        fallbackActive: true,
        ftsRank: null,
        vectorSimilarity: Number(sim.toFixed(4)),
        rrfScore: Number(combinedScore.toFixed(6)),
        efficacyStatus,
        efficacyScore,
        ...(efficacyStatus === 'verified' && efficacyScore < 0.6 ? { lowEfficacyWarning: `Memory efficacy rating is ${Math.round(efficacyScore * 100)}% due to prior test failures.` } : {}),
        related: entry.related || [],
        precedenceTier: precedence[entry.layerKey] || 0,
        _filePath: entry.file
      });
    }
  }

  scored.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return b.precedenceTier - a.precedenceTier;
  });

  const topResults = scored.slice(0, limit).map(({ _filePath, ...cand }) => {
    if (options.format === 'full' && _filePath && fs.existsSync(_filePath)) {
      try {
        const parsed = parseYamlFrontmatter(fs.readFileSync(_filePath, 'utf8'));
        cand.content = parsed.body;
      } catch {}
    }
    return cand;
  });

  if (options.recordRecall === true) {
    for (const item of topResults) {
      if (item.slug) {
        emitTelemetryEvent(item.slug, 'recall', {
          workspaceRoot,
          layer: item.layer,
          teamSlug: item.teamSlug || ''
        });
      }
    }
  }

  return topResults;
}

/**
 * Multi-Vector Hybrid Semantic Retrieval with Reciprocal Rank Fusion (RRF).
 * Respects CQS: Only syncs index if files have changed or if options.sync === true.
 * Resolves precedence & active partitions directly from SQLite when clean (no full-file YAML re-reads).
 */
export async function searchMemoriesHybrid(workspaceRoot, queryText, options = {}) {
  const limit = resolveSearchLimit(options?.limit, 10);
  if (!queryText || typeof queryText !== 'string' || !queryText.trim()) {
    return [];
  }

  let db = getDatabase();
  if (!db) {
    return searchMemoriesFileBasedFallback(workspaceRoot, queryText, options);
  }

  // CQS & Dirty Check: only sync derived SQLite cache if explicitly requested or (not disabled and index is dirty)
  if (options.sync === true || (options.sync !== false && isIndexDirty(workspaceRoot))) {
    await syncSqliteIndex(workspaceRoot);
    db = getDatabase();
    if (!db) {
      return searchMemoriesFileBasedFallback(workspaceRoot, queryText, options);
    }
  }

  const cleanQuery = queryText.trim();
  const queryTokens = tokenizeText(cleanQuery);
  if (queryTokens.length === 0) return [];

  const mode = options.mode || 'hybrid';
  const useVectors = mode !== 'lexical';
  const useLexical = mode !== 'multi_vector';

  let queryVec = null;
  let effectiveConfig = getActiveEmbeddingConfig();
  let effectiveProviderId = getEffectiveEmbeddingProviderId(effectiveConfig);
  if (useVectors) {
    queryVec = await generateEmbedding(cleanQuery, effectiveConfig.dimensions);
    effectiveConfig = getActiveEmbeddingConfig();
    effectiveProviderId = getEffectiveEmbeddingProviderId(effectiveConfig);
    db = getDatabase();
    if (!db) {
      return searchMemoriesFileBasedFallback(workspaceRoot, queryText, options);
    }
  }

  const { layerDirs, currentWsId } = getIndexLayerDirs(workspaceRoot);
  const teleLookup = loadScopedTelemetryMap(workspaceRoot, db);

  // Build active layer partition rank map matching shadow-resolver precedence (Workspace > Private > Team in order)
  const partitionOrderMap = new Map();
  layerDirs.forEach((ld, idx) => {
    const pKey = `${ld.wsId}:${ld.layer}:${ld.teamSlug || ''}`;
    if (!partitionOrderMap.has(pKey)) {
      partitionOrderMap.set(pKey, { order: idx, resolvedDir: path.resolve(ld.dir) });
    }
  });

  const rawMemRows = db.prepare(`
    SELECT m.slug, m.layer, m.team_slug, m.workspace_id, m.domain, m.type, m.trigger, m.path, m.mtime, m.size,
           m.trigger_vector, m.content_vector, m.entity_vector
    FROM memories m
    WHERE (m.workspace_id = ? OR m.workspace_id = 'global')
  `).all(currentWsId);

  let provider384Mismatch = useVectors ? has384ProviderMismatch(db, effectiveConfig) : false;
  const dimVecMap = new Map();
  if (useVectors && !provider384Mismatch) {
    try {
      const dimRows = db.prepare(`
        SELECT workspace_id, layer, team_slug, path, mtime, size, trigger_vector, content_vector, entity_vector
        FROM memory_vectors
        WHERE (workspace_id = ? OR workspace_id = 'global') AND dimensions = ?
      `).all(currentWsId, effectiveConfig.dimensions);
      for (const vr of dimRows) {
        dimVecMap.set(`${vr.workspace_id}:${vr.layer}:${vr.team_slug || ''}:${vr.path}`, vr);
      }
    } catch {}
  }

  const overrideMap = new Map();
  try {
    const overrideRows = db.prepare(`
      SELECT source_layer, source_team_slug, source_path, source_slug, target_slug
      FROM memories_graph
      WHERE (workspace_id = ? OR workspace_id = 'global') AND rel_type = 'overrides'
    `).all(currentWsId);
    for (const ov of overrideRows) {
      const ovKey = `${ov.source_layer}:${ov.source_team_slug || ''}:${ov.source_path || ''}:${String(ov.source_slug || '').toLowerCase()}`;
      if (!overrideMap.has(ovKey)) overrideMap.set(ovKey, []);
      overrideMap.get(ovKey).push(String(ov.target_slug || '').toLowerCase());
    }
  } catch {}

  // Filter rows to currently active partitions & existing disk paths (stat only, zero YAML reads)
  const eligibleRows = [];
  for (const r of rawMemRows) {
    const teamSlug = r.team_slug || '';
    const pKey = `${r.workspace_id}:${r.layer}:${teamSlug}`;
    const partInfo = partitionOrderMap.get(pKey);
    if (!partInfo) continue;
    if (!r.path || !fs.existsSync(r.path)) continue;
    eligibleRows.push({ row: r, order: partInfo.order });
  }
  eligibleRows.sort((a, b) =>
    (a.order - b.order) ||
    path.basename(a.row.path).localeCompare(path.basename(b.row.path)) ||
    a.row.path.localeCompare(b.row.path)
  );

  // Resolve shadowing identically to shadow-resolver.js (staging overrides per partition order)
  const precedence = { workspace: 3, private: 2, team: 1 };
  const seenSlugs = new Set();
  const overriddenSlugs = new Set();
  const allRowsMap = new Map();
  const activeRows = [];

  let currentOrder = null;
  let stagedOverrides = [];
  for (const { row: r, order } of eligibleRows) {
    if (currentOrder !== null && order !== currentOrder) {
      for (const t of stagedOverrides) overriddenSlugs.add(t);
      stagedOverrides = [];
    }
    currentOrder = order;
    const slugLower = r.slug.toLowerCase();
    if (seenSlugs.has(slugLower) || overriddenSlugs.has(slugLower)) {
      continue;
    }
    seenSlugs.add(slugLower);
    const ovKey = `${r.layer}:${r.team_slug || ''}:${r.path || ''}:${slugLower}`;
    const targets = overrideMap.get(ovKey) || [];
    for (const t of targets) {
      if (t && t !== slugLower) stagedOverrides.push(t);
    }
    activeRows.push(r);
    allRowsMap.set(slugLower, r);
  }
  for (const t of stagedOverrides) overriddenSlugs.add(t);

  const vecRankMap = new Map();
  if (useVectors) {
    const parsedContentCache = new Map();
    const loadFallbackFields = (row) => {
      if (!row.path) return { body: '', related: [] };
      if (parsedContentCache.has(row.path)) return parsedContentCache.get(row.path);
      let body = '';
      let related = [];
      try {
        if (fs.existsSync(row.path)) {
          const parsed = parseYamlFrontmatter(fs.readFileSync(row.path, 'utf8'));
          body = parsed.body || '';
          related = parseInlineArrayOrList(parsed.frontmatter?.related);
        }
      } catch {}
      const info = { body, related };
      parsedContentCache.set(row.path, info);
      return info;
    };

    let rowVectors = [];
    for (const row of activeRows) {
      let multiVec = null;
      if (!provider384Mismatch) {
        try {
          const dimKey = `${row.workspace_id}:${row.layer}:${row.team_slug || ''}:${row.path}`;
          const dimRow = dimVecMap.get(dimKey);
          const dimSizeMatches = dimRow && (
            dimRow.size === null ||
            dimRow.size === undefined ||
            row.size === null ||
            row.size === undefined ||
            dimRow.size === row.size
          );
          const tRaw = isVectorTupleValidForDim(row.trigger_vector, row.content_vector, row.entity_vector, effectiveConfig.dimensions)
            ? row
            : (dimRow && dimRow.mtime === row.mtime && dimSizeMatches ? dimRow : null);
          if (tRaw && tRaw.trigger_vector && tRaw.content_vector && tRaw.entity_vector) {
            const tVec = bufferOrJsonToArray(tRaw.trigger_vector);
            const cVec = bufferOrJsonToArray(tRaw.content_vector);
            const eVec = bufferOrJsonToArray(tRaw.entity_vector);
            if (tVec && cVec && eVec && tVec.length === effectiveConfig.dimensions) {
              multiVec = {
                trigger_vector: tVec,
                content_vector: cVec,
                entity_vector: eVec
              };
            }
          }
        } catch {}
      }

      if (!multiVec) {
        const fb = loadFallbackFields(row);
        if (effectiveConfig.engine === 'onnx') {
          multiVec = await generateMultiVectorAsync({
            trigger: row.trigger,
            body: fb.body,
            slug: row.slug,
            domain: row.domain,
            type: row.type,
            related: fb.related
          });
        } else {
          multiVec = generateMultiVector({
            trigger: row.trigger,
            body: fb.body,
            slug: row.slug,
            domain: row.domain,
            type: row.type,
            related: fb.related
          });
        }
      }

      rowVectors.push({ row, multiVec });
    }

    // If ONNX failed mid-loop during fallback recomputation, re-align query & all candidates cleanly under fallback provider
    const postLoopConfig = getActiveEmbeddingConfig();
    const postLoopProvider = getEffectiveEmbeddingProviderId(postLoopConfig);
    if (postLoopProvider !== effectiveProviderId) {
      effectiveConfig = postLoopConfig;
      effectiveProviderId = postLoopProvider;
      provider384Mismatch = true;
      queryVec = await generateEmbedding(cleanQuery, effectiveConfig.dimensions);
      const recomputed = [];
      for (const { row } of rowVectors) {
        const fb = loadFallbackFields(row);
        const multiVec = effectiveConfig.engine === 'onnx'
          ? await generateMultiVectorAsync({
              trigger: row.trigger,
              body: fb.body,
              slug: row.slug,
              domain: row.domain,
              type: row.type,
              related: fb.related
            })
          : generateMultiVector({
              trigger: row.trigger,
              body: fb.body,
              slug: row.slug,
              domain: row.domain,
              type: row.type,
              related: fb.related
            });
        recomputed.push({ row, multiVec });
      }
      rowVectors = recomputed;
    }

    const vecCandidates = rowVectors.map(({ row, multiVec }) => ({
      slugLower: row.slug.toLowerCase(),
      slug: row.slug,
      layer: row.layer,
      row,
      multiVecSim: computeMultiVectorSimilarity(queryVec, multiVec)
    }));

    vecCandidates.sort((a, b) => b.multiVecSim - a.multiVecSim);
    vecCandidates.forEach((item, idx) => {
      if (item.multiVecSim > 0.05 && !vecRankMap.has(item.slugLower)) {
        vecRankMap.set(item.slugLower, { rank: idx + 1, sim: item.multiVecSim, row: item.row });
      }
    });

    db = getDatabase();
    if (!db) {
      return searchMemoriesFileBasedFallback(workspaceRoot, queryText, options);
    }
  }

  let ftsMatches = [];
  if (useLexical) {
    const ftsTokens = Array.from(new Set(queryTokens.filter(tok => /[\p{L}\p{N}]/u.test(tok)))).slice(0, 64);
    if (ftsTokens.length > 0) {
      const ftsQuery = ftsTokens.map(tok => `"${tok.replace(/"/g, '""')}"*`).join(' OR ');
      try {
        const stmt = db.prepare(`
          SELECT f.slug, f.layer, f.team_slug, f.workspace_id, f.domain, f.type, f.trigger, f.content, f.path, bm25(memories_fts) as bm25_score
          FROM memories_fts f
          WHERE memories_fts MATCH ?
            AND (f.workspace_id = ? OR f.workspace_id = 'global')
          ORDER BY bm25_score ASC
          LIMIT 200
        `);
        ftsMatches = stmt.all(ftsQuery, currentWsId);
      } catch {
        if (mode === 'lexical' || vecRankMap.size === 0) {
          return searchMemoriesFileBasedFallback(workspaceRoot, queryText, options);
        }
        ftsMatches = [];
      }
    }
  }

  const ftsRankMap = new Map();
  let activeFtsRank = 0;
  for (const row of ftsMatches) {
    const slugLower = row.slug.toLowerCase();
    const teamSlug = row.team_slug || '';
    const activeRow = allRowsMap.get(slugLower);
    const isActiveMatch =
      activeRow &&
      activeRow.layer === row.layer &&
      (activeRow.team_slug || '') === teamSlug &&
      (!row.path || activeRow.path === row.path);
    if (isActiveMatch && !ftsRankMap.has(slugLower)) {
      activeFtsRank++;
      ftsRankMap.set(slugLower, { rank: activeFtsRank, bm25_score: row.bm25_score, row });
    }
  }

  const candidateSlugs = new Set([...vecRankMap.keys(), ...ftsRankMap.keys()]);
  const candidateMap = new Map();

  const k = 60;

  const graphStmt = db.prepare(`
    SELECT target_slug, rel_type FROM memories_graph
    WHERE (workspace_id = ? OR workspace_id = 'global')
      AND source_layer = ? AND source_team_slug = ? AND source_path = ? AND LOWER(source_slug) = ?
      AND rel_type = 'related'
  `);

  for (const slugLower of candidateSlugs) {
    const vecItem = vecRankMap.get(slugLower);
    const ftsItem = ftsRankMap.get(slugLower);
    const baseRow = allRowsMap.get(slugLower) || (ftsItem && ftsItem.row) || (vecItem && vecItem.row);
    if (!baseRow) continue;

    let rrfScore = 0;
    if (mode === 'lexical') {
      rrfScore = ftsItem ? (1.0 / (k + ftsItem.rank)) : 0;
    } else if (mode === 'multi_vector') {
      rrfScore = vecItem ? (1.0 / (k + vecItem.rank)) : 0;
    } else {
      const ftsScore = ftsItem ? (0.45 / (k + ftsItem.rank)) : 0;
      const vecScore = vecItem ? (0.55 / (k + vecItem.rank)) : 0;
      rrfScore = ftsScore + vecScore;
    }

    if (rrfScore <= 0) continue;

    const maxTheoreticalRrf = 1.0 / 61.0;
    let confidenceDecimal = Math.min(1.0, Math.max(0.01, rrfScore / maxTheoreticalRrf));

    const computeCalibratedSemantic = (item) => {
      const rankDecay = 61.0 / (k + item.rank);
      const simNormalized = Math.min(1.0, Math.max(0, (item.sim - 0.12) / 0.33));
      return Math.min(1.0, Math.max(0.01, (0.20 + 0.65 * simNormalized) * rankDecay));
    };

    if (mode === 'multi_vector' && vecItem) {
      confidenceDecimal = computeCalibratedSemantic(vecItem);
    } else if (mode === 'hybrid' && vecItem) {
      const semanticConf = computeCalibratedSemantic(vecItem);
      if (!ftsItem) {
        confidenceDecimal = semanticConf;
      } else {
        const ftsRankNorm = 61.0 / (k + ftsItem.rank);
        const ftsOnlyConf = 0.45 * ftsRankNorm;
        confidenceDecimal = Math.min(1.0, Math.max(0.01, Math.max(semanticConf, ftsOnlyConf) + 0.25 * Math.min(semanticConf, ftsRankNorm)));
      }
    }

    const graphRows = graphStmt.all(currentWsId, baseRow.layer, baseRow.team_slug || '', baseRow.path || '', slugLower);

    const tEntry = pickTelemetryEntry(
      teleLookup,
      baseRow.workspace_id || currentWsId,
      baseRow.layer,
      baseRow.team_slug || '',
      baseRow.slug
    );
    const { efficacyStatus, efficacyScore, effectiveMultiplierScore } = resolveEfficacyMetadata(tEntry);
    const baseConfidence = Math.round(confidenceDecimal * 100);
    const modulatedConfidence = Math.round(baseConfidence * (0.6 + 0.4 * effectiveMultiplierScore));
    const resultProvider = useVectors ? effectiveProviderId : 'lexical-only';
    const isFallbackActive = Boolean(useVectors && effectiveConfig.fallbackActive);

    const cand = {
      slug: baseRow.slug,
      layer: baseRow.layer,
      teamSlug: baseRow.team_slug || null,
      domain: baseRow.domain,
      type: baseRow.type,
      description: baseRow.trigger,
      confidence: modulatedConfidence,
      confidenceDecimal: modulatedConfidence / 100,
      embeddingProvider: resultProvider,
      fallbackActive: isFallbackActive,
      ftsRank: ftsItem ? ftsItem.rank : null,
      vectorSimilarity: vecItem ? Number(vecItem.sim.toFixed(4)) : null,
      rrfScore: Number(rrfScore.toFixed(6)),
      efficacyStatus,
      efficacyScore,
      ...(efficacyStatus === 'verified' && efficacyScore < 0.6 ? { lowEfficacyWarning: `Memory efficacy rating is ${Math.round(efficacyScore * 100)}% due to prior test failures.` } : {}),
      related: graphRows.map(g => g.target_slug),
      precedenceTier: precedence[baseRow.layer] || 0
    };

    // Hierarchical Recall: Full body on demand
    if (options.format === 'full' && baseRow.path && fs.existsSync(baseRow.path)) {
      try {
        const fileContent = fs.readFileSync(baseRow.path, 'utf8');
        const parsed = parseYamlFrontmatter(fileContent);
        cand.content = parsed.body;
      } catch {}
    }

    const existing = candidateMap.get(slugLower);
    if (!existing) {
      candidateMap.set(slugLower, cand);
    } else if (cand.precedenceTier > existing.precedenceTier) {
      candidateMap.set(slugLower, cand);
    } else if (cand.precedenceTier === existing.precedenceTier && cand.confidence > existing.confidence) {
      candidateMap.set(slugLower, cand);
    }
  }

  const results = Array.from(candidateMap.values());
  results.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return b.precedenceTier - a.precedenceTier;
  });

  const topResults = results.slice(0, limit);

  // Strict CQS: pure read queries do not write recall telemetry unless explicitly opted in via recordRecall: true
  if (options.recordRecall === true) {
    for (const item of topResults) {
      if (item.slug) {
        emitTelemetryEvent(item.slug, 'recall', {
          workspaceRoot,
          layer: item.layer,
          teamSlug: item.teamSlug || ''
        });
      }
    }
  }

  return topResults;
}

function resolveAlwaysLoadLimit(rawLimit, defaultLimit = DEFAULT_ALWAYS_LOAD_READ_LIMIT) {
  if (rawLimit === undefined || rawLimit === null) return defaultLimit;
  if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 0 || rawLimit > MAX_ALWAYS_LOAD_READ_LIMIT) {
    throw new Error(`Invalid alwaysLoadLimit: must be an integer between 0 and ${MAX_ALWAYS_LOAD_READ_LIMIT}.`);
  }
  return rawLimit;
}

/**
 * Bounded multi-query & domain always_load retrieval.
 * Fuses multiple orthogonal queries via highest-confidence deduplication,
 * enforces per-domain (20/domain, 10 general) and aggregate always_load read caps
 * with deterministic priority ranking and round-robin multi-domain fairness,
 * allows cap-trimmed always_load entries to re-enter ranked matches,
 * applies optional minConfidence floor in [0, 1], and surfaces embedding provenance.
 */
export async function searchMemoriesBounded(workspaceRoot, options = {}) {
  const {
    query = '',
    queries = [],
    domains = [],
    limit,
    alwaysLoadLimit,
    minConfidence = null,
    mode = 'hybrid',
    format = 'compact',
    recordRecall = false,
    includeGeneralAlwaysLoad = true
  } = options || {};

  const safeLimit = resolveSearchLimit(limit, 10);
  const safeAlwaysLoadLimit = resolveAlwaysLoadLimit(alwaysLoadLimit, DEFAULT_ALWAYS_LOAD_READ_LIMIT);
  if (minConfidence !== null && minConfidence !== undefined) {
    if (typeof minConfidence !== 'number' || !Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1) {
      throw new Error('Invalid minConfidence: must be a finite number between 0 and 1.');
    }
  }
  const thresholdDecimal = (typeof minConfidence === 'number' && minConfidence > 0) ? minConfidence : null;

  const normDomains = Array.from(
    new Set(
      (Array.isArray(domains) ? domains : [domains])
        .map(d => String(d || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  const alwaysLoadDomainSet = new Set(normDomains);
  const explicitGeneralRequested = normDomains.includes('general');
  if (normDomains.length > 0 && includeGeneralAlwaysLoad) {
    alwaysLoadDomainSet.add('general');
  }

  const alwaysLoad = [];
  const alwaysLoadSlugs = new Set();
  let alwaysLoadTotal = 0;

  if (alwaysLoadDomainSet.size > 0) {
    const { activeEntries } = scanLayerEntries(workspaceRoot, 'all');
    const eligible = [];
    const seenEligible = new Set();
    for (const row of activeEntries) {
      if (!row.alwaysLoad) continue;
      const dom = (row.domain || 'general').toLowerCase();
      if (!alwaysLoadDomainSet.has(dom)) continue;
      const slugKey = String(row.slug || '').toLowerCase();
      if (!slugKey || seenEligible.has(slugKey)) continue;
      seenEligible.add(slugKey);
      eligible.push(row);
    }

    alwaysLoadTotal = eligible.length;

    if (eligible.length > 0 && safeAlwaysLoadLimit > 0) {
      const currentWsId = normalizeWorkspaceId(path.resolve(workspaceRoot || process.cwd()));
      const teleLookup = loadScopedTelemetryMap(workspaceRoot, getDatabase());
      const nowMs = Date.now();
      const getEfficacy = (row) => {
        const entryWsId = row.layerKey === 'workspace' ? currentWsId : 'global';
        const tEntry = pickTelemetryEntry(teleLookup, entryWsId, row.layerKey, row.teamSlug || '', row.slug);
        return resolveEfficacyMetadata(tEntry);
      };

      // Group eligible entries by domain, rank deterministically, and apply per-domain read caps
      const buckets = new Map();
      for (const row of eligible) {
        const dom = (row.domain || 'general').toLowerCase();
        if (!buckets.has(dom)) buckets.set(dom, []);
        buckets.get(dom).push(row);
      }

      for (const [dom, rows] of buckets.entries()) {
        rows.sort((a, b) => compareAlwaysLoadPriority(a, b, { nowMs, getEfficacy }));
        const domainCap = dom === 'general' ? MAX_ALWAYS_LOAD_GENERAL : MAX_ALWAYS_LOAD_PER_DOMAIN;
        if (rows.length > domainCap) {
          buckets.set(dom, rows.slice(0, domainCap));
        }
      }

      // Round-robin fairness across explicitly requested domains first, then remaining slots to 'general'
      const primaryDomains = normDomains.filter((d) => buckets.has(d) && (d !== 'general' || explicitGeneralRequested));
      const picked = [];
      const cursors = new Map(primaryDomains.map((d) => [d, 0]));

      while (picked.length < safeAlwaysLoadLimit) {
        let progressed = false;
        for (const dom of primaryDomains) {
          if (picked.length >= safeAlwaysLoadLimit) break;
          const queue = buckets.get(dom);
          const idx = cursors.get(dom);
          if (idx < queue.length) {
            picked.push(queue[idx]);
            cursors.set(dom, idx + 1);
            progressed = true;
          }
        }
        if (!progressed) break;
      }

      // Allocate remaining slots (up to general cap) to auto-included 'general' guardrails
      if (!explicitGeneralRequested && includeGeneralAlwaysLoad && buckets.has('general') && picked.length < safeAlwaysLoadLimit) {
        const genQueue = buckets.get('general');
        const remaining = safeAlwaysLoadLimit - picked.length;
        picked.push(...genQueue.slice(0, Math.min(remaining, MAX_ALWAYS_LOAD_GENERAL)));
      }

      // Group output cleanly by domain (non-general alphabetical, general last) preserving priority order within each domain
      picked.sort((a, b) => {
        const domA = (a.domain || 'general').toLowerCase();
        const domB = (b.domain || 'general').toLowerCase();
        if (domA !== domB) {
          if (domA === 'general') return 1;
          if (domB === 'general') return -1;
          return domA.localeCompare(domB);
        }
        return compareAlwaysLoadPriority(a, b, { nowMs, getEfficacy });
      });

      for (const row of picked) {
        const key = row.slug.toLowerCase();
        if (alwaysLoadSlugs.has(key)) continue;
        alwaysLoadSlugs.add(key);
        alwaysLoad.push({
          slug: row.slug,
          layer: row.layerKey,
          teamSlug: row.teamSlug || null,
          domain: row.domain,
          type: row.type,
          alwaysLoad: true,
          description: row.trigger,
          related: row.related || []
        });
      }
    }
  }

  const queryList = Array.from(
    new Set(
      [query, ...(Array.isArray(queries) ? queries : [])]
        .map(q => (typeof q === 'string' ? q.trim() : ''))
        .filter(Boolean)
    )
  );

  const indexWasDirty = queryList.length > 0 && Boolean(getDatabase()) && isIndexDirty(workspaceRoot);
  const fusedMap = new Map();
  const fetchLimit = Math.min(50, Math.max(safeLimit * 2, 30));
  let detectedProvider = null;
  let detectedFallback = false;

  for (const q of queryList) {
    const hits = await searchMemoriesHybrid(workspaceRoot, q, {
      limit: fetchLimit,
      mode,
      format,
      recordRecall: false
    });
    for (const hit of hits) {
      if (!detectedProvider && hit.embeddingProvider) {
        detectedProvider = hit.embeddingProvider;
        detectedFallback = Boolean(hit.fallbackActive);
      }
      const key = String(hit.slug || '').toLowerCase();
      if (!key || alwaysLoadSlugs.has(key)) continue;
      const prev = fusedMap.get(key);
      if (!prev || hit.confidence > prev.confidence) {
        fusedMap.set(key, hit);
      }
    }
  }

  if (!detectedProvider) {
    const cfg = getActiveEmbeddingConfig();
    detectedProvider = mode === 'lexical' ? 'lexical-only' : getEffectiveEmbeddingProviderId(cfg);
    detectedFallback = Boolean(mode !== 'lexical' && cfg.fallbackActive);
  }

  let fused = Array.from(fusedMap.values());
  if (thresholdDecimal !== null) {
    fused = fused.filter(item => (item.confidenceDecimal ?? (item.confidence / 100)) >= thresholdDecimal);
  }
  fused.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return (b.precedenceTier || 0) - (a.precedenceTier || 0);
  });

  const totalMatched = fused.length;
  const matches = fused.slice(0, safeLimit);

  if (recordRecall === true) {
    for (const item of matches) {
      if (item.slug) {
        emitTelemetryEvent(item.slug, 'recall', {
          workspaceRoot,
          layer: item.layer,
          teamSlug: item.teamSlug || ''
        });
      }
    }
  }

  return {
    alwaysLoad,
    alwaysLoadTotal,
    alwaysLoadTruncated: alwaysLoadTotal > alwaysLoad.length,
    alwaysLoadLimit: safeAlwaysLoadLimit,
    alwaysLoadCaps: {
      perDomain: MAX_ALWAYS_LOAD_PER_DOMAIN,
      general: MAX_ALWAYS_LOAD_GENERAL,
      aggregate: safeAlwaysLoadLimit
    },
    matches,
    totalMatched,
    truncated: totalMatched > safeLimit,
    domainsQueried: Array.from(alwaysLoadDomainSet),
    embeddingProvider: detectedProvider,
    fallbackActive: detectedFallback,
    indexRefreshed: indexWasDirty
  };
}

