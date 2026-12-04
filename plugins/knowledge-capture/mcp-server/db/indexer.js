import fs from 'node:fs';
import path from 'node:path';
import { getDatabase, getDbPath } from './connection.js';
import { resolveStoragePaths, normalizeWorkspaceId, stripMdExt } from '../core/storage-paths.js';
import { parseYamlFrontmatter, parseInlineArrayOrList } from '../core/yaml-parser.js';
import { findMarkdownFiles } from '../retrieval/shadow-resolver.js';
import { getActiveEmbeddingConfig, getEffectiveEmbeddingProviderId, getOnnxExtractor } from '../embeddings/onnx-provider.js';
import { generateMultiVector, generateMultiVectorAsync } from '../embeddings/multi-vector.js';

const syncQueues = new Map();

function coerceScalarString(val, fallback = '') {
  if (val === undefined || val === null) return fallback;
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? fallback : val.toISOString().slice(0, 10);
  if (Array.isArray(val)) return val.map(v => coerceScalarString(v, '')).filter(Boolean).join(', ') || fallback;
  return fallback;
}

/**
 * Checks whether stored 384-d vectors belong to a different embedding provider ('onnx-384' vs 'heuristic-384').
 */
export function has384ProviderMismatch(db, activeConfig) {
  if (!db || !activeConfig || activeConfig.dimensions !== 384) return false;
  try {
    const effective = getEffectiveEmbeddingProviderId(activeConfig);
    const provRow = db.prepare("SELECT val FROM meta WHERE key = 'embedding_provider_384'").get();
    return Boolean(provRow && provRow.val && provRow.val !== effective);
  } catch {
    return false;
  }
}

/**
 * Serializes a numeric embedding array into a compact IEEE-754 Float32 binary Buffer.
 */
export function arrayToFloat32Buffer(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const f32 = new Float32Array(arr);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

/**
 * Deserializes a Float32 binary BLOB (or legacy JSON string) back into a JS number array.
 */
export function bufferOrJsonToArray(val) {
  if (!val) return null;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    if (val.byteLength === 0) return null;
    if (val.byteLength % 4 === 0) {
      if (val[0] === 91) {
        try {
          const parsed = JSON.parse(Buffer.from(val).toString('utf8'));
          if (Array.isArray(parsed)) return parsed;
        } catch {}
      }
      const ab = new ArrayBuffer(val.byteLength);
      new Uint8Array(ab).set(val);
      return Array.from(new Float32Array(ab));
    }
    try {
      const parsed = JSON.parse(Buffer.from(val).toString('utf8'));
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Resolves the canonical list of active layer directories to index for a workspace.
 * Shared by syncSqliteCore, syncSqliteMetadataSync, and isIndexDirty so partition sets never diverge.
 */
export function getIndexLayerDirs(workspaceRoot = process.cwd()) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const paths = resolveStoragePaths(resolvedRoot);
  const currentWsId = normalizeWorkspaceId(resolvedRoot);

  const layerDirs = [
    { layer: 'workspace', wsId: currentWsId, dir: paths.workspaceDir, teamSlug: '', excludeDirs: null, excludeNestedGitRepos: false },
    { layer: 'private', wsId: 'global', dir: paths.privateDir, teamSlug: '', excludeDirs: null, excludeNestedGitRepos: false }
  ];

  if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
    for (const tRepo of paths.activeTeamDirs) {
      layerDirs.push({
        layer: 'team',
        wsId: 'global',
        dir: tRepo.dir,
        teamSlug: tRepo.slug || 'default',
        excludeDirs: tRepo.excludeDirs || null,
        excludeNestedGitRepos: Boolean(tRepo.excludeNestedGitRepos)
      });
    }
  } else if (!paths.settings?.teamRepos || paths.settings.teamRepos.length === 0) {
    layerDirs.push({
      layer: 'team',
      wsId: 'global',
      dir: paths.teamDir,
      teamSlug: 'default',
      excludeDirs: null,
      excludeNestedGitRepos: false
    });
  }

  return { layerDirs, currentWsId, paths };
}

/**
 * Checks if a buffer/value decodes to a vector with expected dimensions.
 */
function hasDimensionMatch(val, dimensions) {
  if (!val || !dimensions) return false;
  if ((val instanceof Uint8Array || Buffer.isBuffer(val)) && val.byteLength === dimensions * 4 && val[0] !== 91) {
    return true;
  }
  const decoded = bufferOrJsonToArray(val);
  return Array.isArray(decoded) && decoded.length === dimensions;
}

function isRowFresh(row, item) {
  if (!row || row.mtime !== item.mtime) return false;
  if (row.size !== null && row.size !== undefined && row.size !== item.size) return false;
  return true;
}

/**
 * Loads cached multi-vectors from SQLite keyed by layer:team:path and lowercase slug when dimension & provider match active config.
 */
export function loadCachedVectorsMap(workspaceRoot = process.cwd()) {
  const cached = new Map();
  const db = getDatabase();
  if (!db) return cached;

  try {
    const activeConfig = getActiveEmbeddingConfig();
    if (has384ProviderMismatch(db, activeConfig)) {
      return cached;
    }
    const { layerDirs, currentWsId } = getIndexLayerDirs(workspaceRoot);
    const partitionRank = new Map();
    layerDirs.forEach((ld, idx) => {
      const pKey = `${ld.wsId}:${ld.layer}:${ld.teamSlug || ''}`;
      if (!partitionRank.has(pKey)) partitionRank.set(pKey, idx);
    });

    const vecRows = new Map();
    try {
      const dimRows = db.prepare(`
        SELECT workspace_id, layer, team_slug, path, mtime, size, trigger_vector, content_vector, entity_vector
        FROM memory_vectors
        WHERE (workspace_id = ? OR workspace_id = 'global') AND dimensions = ?
      `).all(currentWsId, activeConfig.dimensions);
      for (const vr of dimRows) {
        vecRows.set(`${vr.workspace_id}:${vr.layer}:${vr.team_slug || ''}:${vr.path}`, vr);
      }
    } catch {}

    const rows = db.prepare(`
      SELECT workspace_id, layer, team_slug, slug, path, mtime, size, trigger_vector, content_vector, entity_vector
      FROM memories
      WHERE workspace_id = ? OR workspace_id = 'global'
    `).all(currentWsId);

    const eligibleRows = rows
      .filter(r => partitionRank.has(`${r.workspace_id}:${r.layer}:${r.team_slug || ''}`))
      .sort((a, b) =>
        (partitionRank.get(`${a.workspace_id}:${a.layer}:${a.team_slug || ''}`) -
          partitionRank.get(`${b.workspace_id}:${b.layer}:${b.team_slug || ''}`)) ||
        a.path.localeCompare(b.path)
      );

    for (const r of eligibleRows) {
      let diskMtime = null;
      let diskSize = null;
      try {
        const st = fs.statSync(r.path);
        diskMtime = Math.floor(st.mtimeMs);
        diskSize = st.size;
      } catch {
        continue;
      }
      if (diskMtime !== r.mtime) continue;
      if (r.size !== null && r.size !== undefined && r.size !== diskSize) continue;

      let tVec = bufferOrJsonToArray(r.trigger_vector);
      let cVec = bufferOrJsonToArray(r.content_vector);
      let eVec = bufferOrJsonToArray(r.entity_vector);

      if (
        !tVec || !cVec || !eVec ||
        tVec.length !== activeConfig.dimensions ||
        cVec.length !== activeConfig.dimensions ||
        eVec.length !== activeConfig.dimensions
      ) {
        const vr = vecRows.get(`${r.workspace_id}:${r.layer}:${r.team_slug || ''}:${r.path}`);
        if (vr && vr.mtime === diskMtime && (vr.size === null || vr.size === undefined || vr.size === diskSize)) {
          tVec = bufferOrJsonToArray(vr.trigger_vector);
          cVec = bufferOrJsonToArray(vr.content_vector);
          eVec = bufferOrJsonToArray(vr.entity_vector);
        }
      }

      if (
        tVec && cVec && eVec &&
        tVec.length === activeConfig.dimensions &&
        cVec.length === activeConfig.dimensions &&
        eVec.length === activeConfig.dimensions
      ) {
        const vecObj = {
          trigger_vector: tVec,
          content_vector: cVec,
          entity_vector: eVec
        };
        cached.set(`${r.layer}:${r.team_slug || ''}:${r.path}`, vecObj);
        const slugKey = r.slug.toLowerCase();
        if (!cached.has(slugKey)) {
          cached.set(slugKey, vecObj);
        }
      }
    }
  } catch {}
  return cached;
}

function collectPendingDiskState(db, workspaceRoot, activeConfig, checkVectors, provider384Mismatch = false) {
  const { layerDirs, currentWsId } = getIndexLayerDirs(workspaceRoot);
  const currentFiles = new Map();

  for (const { layer, wsId, dir, teamSlug, excludeDirs, excludeNestedGitRepos } of layerDirs) {
    const files = findMarkdownFiles(dir, { excludeDirs, excludeNestedGitRepos });
    for (const filePath of files) {
      const base = stripMdExt(filePath);
      if (base.toUpperCase() === 'README') continue;

      try {
        const stats = fs.statSync(filePath);
        const mtime = Math.floor(stats.mtimeMs);
        const size = stats.size;
        const key = `${wsId}:${layer}:${teamSlug}:${filePath}`;
        currentFiles.set(key, { wsId, layer, teamSlug, base, filePath, mtime, size });
      } catch {}
    }
  }

  const existingRows = db.prepare(`
    SELECT workspace_id, layer, team_slug, path, slug, mtime, size, trigger_vector, content_vector, entity_vector
    FROM memories
    WHERE workspace_id = ? OR workspace_id = 'global'
  `).all(currentWsId);

  const cachedDimMap = new Map();
  if (checkVectors && activeConfig && !provider384Mismatch) {
    try {
      const dimRows = db.prepare(`
        SELECT workspace_id, layer, team_slug, path, mtime, size, trigger_vector, content_vector, entity_vector
        FROM memory_vectors
        WHERE (workspace_id = ? OR workspace_id = 'global') AND dimensions = ?
      `).all(currentWsId, activeConfig.dimensions);
      for (const vr of dimRows) {
        if (
          vr.trigger_vector &&
          vr.content_vector &&
          vr.entity_vector &&
          hasDimensionMatch(vr.trigger_vector, activeConfig.dimensions) &&
          hasDimensionMatch(vr.content_vector, activeConfig.dimensions) &&
          hasDimensionMatch(vr.entity_vector, activeConfig.dimensions)
        ) {
          const key = `${vr.workspace_id}:${vr.layer}:${vr.team_slug || ''}:${vr.path}`;
          cachedDimMap.set(key, vr);
        }
      }
    } catch {}
  }

  const existingMap = new Map();
  for (const row of existingRows) {
    let hasValidVector = false;
    if (checkVectors && activeConfig && !provider384Mismatch && row.trigger_vector && row.content_vector && row.entity_vector) {
      hasValidVector =
        hasDimensionMatch(row.trigger_vector, activeConfig.dimensions) &&
        hasDimensionMatch(row.content_vector, activeConfig.dimensions) &&
        hasDimensionMatch(row.entity_vector, activeConfig.dimensions);
    }
    const key = `${row.workspace_id}:${row.layer}:${row.team_slug || ''}:${row.path}`;
    existingMap.set(key, { slug: row.slug, mtime: row.mtime, size: row.size ?? null, hasValidVector });
  }

  return { currentFiles, existingRows, existingMap, cachedDimMap, currentWsId };
}

function parseEntryForSync(item) {
  const rawContent = fs.readFileSync(item.filePath, 'utf8');
  const parsed = parseYamlFrontmatter(rawContent);
  const fm = parsed.frontmatter;
  const slug = stripMdExt(coerceScalarString(fm.name) || coerceScalarString(fm.slug) || item.base) || item.base;
  const domain = (coerceScalarString(fm.domain, 'general').trim() || 'general').toLowerCase();
  const type = coerceScalarString(fm.type, 'general').trim() || 'general';
  const verified = coerceScalarString(fm.verified, '');
  const trigger = coerceScalarString(fm.description) || coerceScalarString(fm.trigger) || '';
  return {
    item,
    slug,
    domain,
    type,
    verified,
    trigger,
    body: parsed.body,
    fm,
    multiVec: null,
    rawVectorBuffers: null
  };
}

function flushSyncToDatabase(
  db,
  currentFiles,
  existingRows,
  pendingUpdates,
  writeVectors,
  vectorDimensions = null,
  txOptions = {}
) {
  const {
    invalidate384Cache = false,
    currentWsId = null,
    metaUpdates = null
  } = txOptions || {};

  const insertMetaWithVec = db.prepare(`
    INSERT INTO memories (
      workspace_id, layer, team_slug, path, slug, domain, type, verified, trigger, mtime, size,
      trigger_vector, content_vector, entity_vector
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, layer, team_slug, path) DO UPDATE SET
      slug=excluded.slug,
      domain=excluded.domain,
      type=excluded.type,
      verified=excluded.verified,
      trigger=excluded.trigger,
      mtime=excluded.mtime,
      size=excluded.size,
      trigger_vector=excluded.trigger_vector,
      content_vector=excluded.content_vector,
      entity_vector=excluded.entity_vector
  `);

  const upsertMemoryVector = db.prepare(`
    INSERT INTO memory_vectors (
      workspace_id, layer, team_slug, path, dimensions, mtime, size,
      trigger_vector, content_vector, entity_vector
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, layer, team_slug, path, dimensions) DO UPDATE SET
      mtime=excluded.mtime,
      size=excluded.size,
      trigger_vector=excluded.trigger_vector,
      content_vector=excluded.content_vector,
      entity_vector=excluded.entity_vector
  `);

  const restoreMemoryVectorsOnly = db.prepare(`
    UPDATE memories
    SET size = ?, trigger_vector = ?, content_vector = ?, entity_vector = ?
    WHERE workspace_id = ? AND layer = ? AND team_slug = ? AND path = ?
  `);

  const insertMetaNoVec = db.prepare(`
    INSERT INTO memories (
      workspace_id, layer, team_slug, path, slug, domain, type, verified, trigger, mtime, size
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, layer, team_slug, path) DO UPDATE SET
      slug=excluded.slug,
      domain=excluded.domain,
      type=excluded.type,
      verified=excluded.verified,
      trigger=excluded.trigger,
      mtime=excluded.mtime,
      size=excluded.size,
      trigger_vector=NULL,
      content_vector=NULL,
      entity_vector=NULL
  `);

  const deleteFtsByPath = db.prepare('DELETE FROM memories_fts WHERE workspace_id = ? AND layer = ? AND team_slug = ? AND path = ?');
  const insertFts = db.prepare(`
    INSERT INTO memories_fts (slug, domain, type, trigger, content, layer, workspace_id, team_slug, path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const deleteGraphByPath = db.prepare('DELETE FROM memories_graph WHERE workspace_id = ? AND source_layer = ? AND source_team_slug = ? AND source_path = ?');
  const insertGraph = db.prepare(`
    INSERT OR IGNORE INTO memories_graph (workspace_id, source_layer, source_team_slug, source_path, source_slug, target_slug, rel_type)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const deleteVecCache = db.prepare('DELETE FROM memory_vectors WHERE workspace_id = ? AND layer = ? AND team_slug = ? AND path = ?');

  db.exec('BEGIN IMMEDIATE');
  try {
    if (invalidate384Cache) {
      db.prepare('DELETE FROM memory_vectors WHERE dimensions = 384').run();
      if (currentWsId) {
        db.prepare(`
          UPDATE memories
          SET trigger_vector = NULL, content_vector = NULL, entity_vector = NULL
          WHERE workspace_id != ? AND workspace_id != 'global' AND LENGTH(trigger_vector) = 1536
        `).run(currentWsId);
      }
    }

    for (const u of pendingUpdates) {
      if (u.vectorsOnly && u.rawVectorBuffers) {
        restoreMemoryVectorsOnly.run(
          u.item.size ?? null,
          u.rawVectorBuffers.trigger_vector,
          u.rawVectorBuffers.content_vector,
          u.rawVectorBuffers.entity_vector,
          u.item.wsId,
          u.item.layer,
          u.item.teamSlug,
          u.item.filePath
        );
        continue;
      }

      if (writeVectors && (u.rawVectorBuffers || u.multiVec)) {
        const tvBuf = u.rawVectorBuffers ? u.rawVectorBuffers.trigger_vector : arrayToFloat32Buffer(u.multiVec.trigger_vector);
        const cvBuf = u.rawVectorBuffers ? u.rawVectorBuffers.content_vector : arrayToFloat32Buffer(u.multiVec.content_vector);
        const evBuf = u.rawVectorBuffers ? u.rawVectorBuffers.entity_vector : arrayToFloat32Buffer(u.multiVec.entity_vector);

        insertMetaWithVec.run(
          u.item.wsId,
          u.item.layer,
          u.item.teamSlug,
          u.item.filePath,
          u.slug,
          u.domain,
          u.type,
          u.verified,
          u.trigger,
          u.item.mtime,
          u.item.size ?? null,
          tvBuf,
          cvBuf,
          evBuf
        );

        const dims = vectorDimensions || (u.multiVec?.trigger_vector?.length || (tvBuf ? Math.floor(tvBuf.byteLength / 4) : 0));
        if (dims > 0 && tvBuf && cvBuf && evBuf) {
          upsertMemoryVector.run(
            u.item.wsId,
            u.item.layer,
            u.item.teamSlug,
            u.item.filePath,
            dims,
            u.item.mtime,
            u.item.size ?? null,
            tvBuf,
            cvBuf,
            evBuf
          );
        }
      } else {
        insertMetaNoVec.run(
          u.item.wsId,
          u.item.layer,
          u.item.teamSlug,
          u.item.filePath,
          u.slug,
          u.domain,
          u.type,
          u.verified,
          u.trigger,
          u.item.mtime,
          u.item.size ?? null
        );
      }

      deleteFtsByPath.run(u.item.wsId, u.item.layer, u.item.teamSlug, u.item.filePath);
      insertFts.run(
        u.slug,
        u.domain,
        u.type,
        u.trigger,
        u.body,
        u.item.layer,
        u.item.wsId,
        u.item.teamSlug,
        u.item.filePath
      );

      deleteGraphByPath.run(u.item.wsId, u.item.layer, u.item.teamSlug, u.item.filePath);
      const relatedList = u.fm.related ? parseInlineArrayOrList(u.fm.related) : [];
      for (const rel of relatedList) {
        if (rel) {
          insertGraph.run(
            u.item.wsId,
            u.item.layer,
            u.item.teamSlug,
            u.item.filePath,
            u.slug,
            stripMdExt(coerceScalarString(rel)),
            'related'
          );
        }
      }
      if (u.fm.overrides) {
        const overridesList = parseInlineArrayOrList(u.fm.overrides);
        for (const ov of overridesList) {
          if (ov) {
            insertGraph.run(
              u.item.wsId,
              u.item.layer,
              u.item.teamSlug,
              u.item.filePath,
              u.slug,
              stripMdExt(coerceScalarString(ov)),
              'overrides'
            );
          }
        }
      }
    }

    const deleteMeta = db.prepare('DELETE FROM memories WHERE workspace_id = ? AND layer = ? AND team_slug = ? AND path = ?');
    for (const row of existingRows) {
      const teamSlug = row.team_slug || '';
      const key = `${row.workspace_id}:${row.layer}:${teamSlug}:${row.path}`;
      if (!currentFiles.has(key)) {
        deleteMeta.run(row.workspace_id, row.layer, teamSlug, row.path);
        deleteVecCache.run(row.workspace_id, row.layer, teamSlug, row.path);
        deleteFtsByPath.run(row.workspace_id, row.layer, teamSlug, row.path);
        deleteGraphByPath.run(row.workspace_id, row.layer, teamSlug, row.path);
      }
    }

    if (Array.isArray(metaUpdates) && metaUpdates.length > 0) {
      const upsertMeta = db.prepare('INSERT OR REPLACE INTO meta (key, val) VALUES (?, ?)');
      for (const [mk, mv] of metaUpdates) {
        upsertMeta.run(mk, mv);
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }

  return { totalIndexed: currentFiles.size };
}

/**
 * Synchronous metadata, FTS5, and graph sync sharing exact Schema v3 logic.
 */
export function syncSqliteMetadataSync(workspaceRoot = process.cwd()) {
  const db = getDatabase();
  if (!db) {
    return { totalIndexed: 0 };
  }
  const { currentFiles, existingRows, existingMap } = collectPendingDiskState(db, workspaceRoot, null, false, false);
  const pendingUpdates = [];
  for (const [key, item] of Array.from(currentFiles.entries())) {
    const prev = existingMap.get(key);
    if (isRowFresh(prev, item)) continue;
    try {
      const entryData = parseEntryForSync(item);
      entryData.prevSlug = prev ? prev.slug : null;
      pendingUpdates.push(entryData);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        currentFiles.delete(key);
      }
    }
  }
  return flushSyncToDatabase(db, currentFiles, existingRows, pendingUpdates, false);
}

async function runSyncSqliteCore(workspaceRoot = process.cwd(), { computeVectors = true } = {}) {
  if (!computeVectors) {
    return syncSqliteMetadataSync(workspaceRoot);
  }

  let db = getDatabase();
  if (!db) {
    return { totalIndexed: 0, fileBasedFallback: true };
  }

  // Probe ONNX extractor upfront when configured so runtime fallback is known before checking cache state.
  const probeConfig = getActiveEmbeddingConfig();
  if (probeConfig.engine === 'onnx' && !probeConfig.fallbackActive) {
    try {
      await getOnnxExtractor();
    } catch {}
    db = getDatabase();
    if (!db) {
      return { totalIndexed: 0, fileBasedFallback: true };
    }
  }

  const initialConfig = getActiveEmbeddingConfig();
  const initialProvider = getEffectiveEmbeddingProviderId(initialConfig);
  const providerMismatch = has384ProviderMismatch(db, initialConfig);

  const { currentFiles, existingRows, existingMap, cachedDimMap, currentWsId } = collectPendingDiskState(
    db,
    workspaceRoot,
    initialConfig,
    true,
    providerMismatch
  );
  let pendingUpdates = [];

  for (const [key, item] of Array.from(currentFiles.entries())) {
    const prev = existingMap.get(key);
    if (isRowFresh(prev, item) && prev.hasValidVector) {
      continue;
    }

    const cachedVecRow = cachedDimMap.get(key);
    if (isRowFresh(cachedVecRow, item)) {
      const rawVectorBuffers = {
        trigger_vector: cachedVecRow.trigger_vector,
        content_vector: cachedVecRow.content_vector,
        entity_vector: cachedVecRow.entity_vector
      };
      if (isRowFresh(prev, item)) {
        pendingUpdates.push({
          item,
          vectorsOnly: true,
          rawVectorBuffers
        });
        continue;
      }
      try {
        const entryData = parseEntryForSync(item);
        entryData.prevSlug = prev ? prev.slug : null;
        entryData.rawVectorBuffers = rawVectorBuffers;
        pendingUpdates.push(entryData);
        continue;
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          currentFiles.delete(key);
        }
        continue;
      }
    }

    try {
      const entryData = parseEntryForSync(item);
      entryData.prevSlug = prev ? prev.slug : null;
      if (initialConfig.engine === 'onnx') {
        entryData.multiVec = await generateMultiVectorAsync({
          trigger: entryData.trigger,
          body: entryData.body,
          slug: entryData.slug,
          domain: entryData.domain,
          type: entryData.type,
          related: parseInlineArrayOrList(entryData.fm.related)
        });
      } else {
        entryData.multiVec = generateMultiVector({
          trigger: entryData.trigger,
          body: entryData.body,
          slug: entryData.slug,
          domain: entryData.domain,
          type: entryData.type,
          related: parseInlineArrayOrList(entryData.fm.related)
        });
      }
      pendingUpdates.push(entryData);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        currentFiles.delete(key);
      }
    }
  }

  // If ONNX failed mid-sync and fell back to heuristic-384, invalidate stale 384-d cache globally
  // and recompute all files consistently under the active fallback provider.
  const postConfig = getActiveEmbeddingConfig();
  const postProvider = getEffectiveEmbeddingProviderId(postConfig);
  const targetDimensions = postConfig.dimensions;
  const shouldInvalidate384 = (postProvider !== initialProvider) || providerMismatch;

  if (postProvider !== initialProvider) {
    pendingUpdates = [];
    for (const [key, item] of Array.from(currentFiles.entries())) {
      const prev = existingMap.get(key);
      try {
        const entryData = parseEntryForSync(item);
        entryData.prevSlug = prev ? prev.slug : null;
        if (postConfig.engine === 'onnx') {
          entryData.multiVec = await generateMultiVectorAsync({
            trigger: entryData.trigger,
            body: entryData.body,
            slug: entryData.slug,
            domain: entryData.domain,
            type: entryData.type,
            related: parseInlineArrayOrList(entryData.fm.related)
          });
        } else {
          entryData.multiVec = generateMultiVector({
            trigger: entryData.trigger,
            body: entryData.body,
            slug: entryData.slug,
            domain: entryData.domain,
            type: entryData.type,
            related: parseInlineArrayOrList(entryData.fm.related)
          });
        }
        pendingUpdates.push(entryData);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          currentFiles.delete(key);
        }
      }
    }
  }

  db = getDatabase();
  if (!db) {
    return { totalIndexed: 0, fileBasedFallback: true };
  }

  const finalConfig = getActiveEmbeddingConfig();
  const finalProvider = getEffectiveEmbeddingProviderId(finalConfig);
  const metaUpdates = [
    ['embedding_engine', finalConfig.engine],
    ['embedding_dim', String(finalConfig.dimensions)],
    ['embedding_provider', finalProvider]
  ];
  if (finalConfig.dimensions === 384) {
    metaUpdates.push(['embedding_provider_384', finalProvider]);
  }

  return flushSyncToDatabase(db, currentFiles, existingRows, pendingUpdates, true, targetDimensions, {
    invalidate384Cache: shouldInvalidate384,
    currentWsId,
    metaUpdates
  });
}

/**
 * Asynchronous full SQLite synchronization engine (metadata, FTS5, graph edges, and binary BLOB vectors).
 * Uses dimension-partitioned memory_vectors cache and per-database serialization so concurrent syncs never contend.
 */
export async function syncSqliteCore(workspaceRoot = process.cwd(), options = {}) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const queueKey = getDbPath();
  const prev = syncQueues.get(queueKey) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => runSyncSqliteCore(resolvedRoot, options));
  syncQueues.set(queueKey, next);
  try {
    return await next;
  } finally {
    if (syncQueues.get(queueKey) === next) {
      syncQueues.delete(queueKey);
    }
  }
}
