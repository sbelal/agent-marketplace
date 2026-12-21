import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getGitExecEnv, getHomeDir, stripMdExt } from './storage-paths.js';
import { createLayerProvider } from './layer-provider.js';
import { parseYamlFrontmatter, serializeYamlFrontmatter, parseInlineArrayOrList, parseBooleanFlag } from './yaml-parser.js';
import { findMarkdownFiles, scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { getMemorySpanningTree } from '../graph/graph-service.js';
import { emitTelemetryEvent } from '../db/telemetry.js';
import { getActiveEmbeddingConfig } from '../embeddings/onnx-provider.js';

const STALE_THRESHOLD_DAYS = 180;
export const MAX_ALWAYS_LOAD_PER_DOMAIN = 20;
export const MAX_ALWAYS_LOAD_GENERAL = 10;
export const SIZE_AWARE_SUMMARY_THRESHOLD = 50;
export const DEFAULT_SUMMARY_LIMIT = 50;
export const MAX_SUMMARY_LIMIT = 100;
export const DEFAULT_ALWAYS_LOAD_READ_LIMIT = 30;
export const MAX_ALWAYS_LOAD_READ_LIMIT = 50;
const LAYER_PRECEDENCE_RANK = { workspace: 3, private: 2, team: 1 };
let atomicWriteSeq = 0;

export function getAlwaysLoadLimitForDomain(domain = 'general') {
  const norm = String(domain || 'general').trim().toLowerCase() || 'general';
  return norm === 'general' ? MAX_ALWAYS_LOAD_GENERAL : MAX_ALWAYS_LOAD_PER_DOMAIN;
}

/**
 * Pure deterministic comparator for prioritizing always_load entries before applying read caps:
 * 1. Layer precedence (Workspace > Private > Team)
 * 2. Freshness (non-stale <= 180d before stale/unverified)
 * 3. Verified efficacy health (non-failing ahead of < 0.6; higher verified score ahead of lower/unverified)
 * 4. Verification date recency (newer verified date first)
 * 5. Deterministic alphabetical slug tie-breaker
 */
export function compareAlwaysLoadPriority(a, b, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const getEfficacy = typeof options.getEfficacy === 'function' ? options.getEfficacy : null;

  const precA = LAYER_PRECEDENCE_RANK[a?.layerKey || a?.layer] || 0;
  const precB = LAYER_PRECEDENCE_RANK[b?.layerKey || b?.layer] || 0;
  if (precB !== precA) return precB - precA;

  const staleA = evaluateEntryStaleness(a?.verified, nowMs).isStale ? 1 : 0;
  const staleB = evaluateEntryStaleness(b?.verified, nowMs).isStale ? 1 : 0;
  if (staleA !== staleB) return staleA - staleB;

  if (getEfficacy) {
    const effA = getEfficacy(a);
    const effB = getEfficacy(b);
    const lowA = (effA?.efficacyStatus === 'verified' && typeof effA.efficacyScore === 'number' && effA.efficacyScore < 0.6) ? 1 : 0;
    const lowB = (effB?.efficacyStatus === 'verified' && typeof effB.efficacyScore === 'number' && effB.efficacyScore < 0.6) ? 1 : 0;
    if (lowA !== lowB) return lowA - lowB;

    const rankA = (effA?.efficacyStatus === 'verified' && typeof effA.efficacyScore === 'number') ? effA.efficacyScore : 0.6;
    const rankB = (effB?.efficacyStatus === 'verified' && typeof effB.efficacyScore === 'number') ? effB.efficacyScore : 0.6;
    if (Math.abs(rankB - rankA) > 1e-9) return rankB - rankA;
  }

  const verA = a?.verified ? Date.parse(String(a.verified).trim()) : NaN;
  const verB = b?.verified ? Date.parse(String(b.verified).trim()) : NaN;
  const verMsA = Number.isFinite(verA) ? verA : 0;
  const verMsB = Number.isFinite(verB) ? verB : 0;
  if (verMsB !== verMsA) return verMsB - verMsA;

  return String(a?.slug || '').localeCompare(String(b?.slug || ''));
}

export function getAlwaysLoadSummary(workspaceRoot, options = {}) {
  const { layer = 'all', domains = null } = options || {};
  const { activeEntries } = scanLayerEntries(workspaceRoot, layer);
  const domainSet = Array.isArray(domains) && domains.length > 0
    ? new Set(domains.map(d => String(d || '').trim().toLowerCase()).filter(Boolean))
    : null;

  const nowMs = Date.now();
  const filteredRows = [];
  for (const row of activeEntries) {
    if (!row.alwaysLoad) continue;
    const dom = (row.domain || 'general').toLowerCase();
    if (domainSet && !domainSet.has(dom)) continue;
    filteredRows.push(row);
  }

  filteredRows.sort((a, b) => {
    const domA = (a.domain || 'general').toLowerCase();
    const domB = (b.domain || 'general').toLowerCase();
    if (domA !== domB) {
      if (domA === 'general') return 1;
      if (domB === 'general') return -1;
      return domA.localeCompare(domB);
    }
    return compareAlwaysLoadPriority(a, b, { nowMs });
  });

  const byDomain = {};
  const entries = [];
  for (const row of filteredRows) {
    const dom = (row.domain || 'general').toLowerCase();
    if (!byDomain[dom]) {
      byDomain[dom] = { count: 0, limit: getAlwaysLoadLimitForDomain(dom), slugs: [] };
    }
    byDomain[dom].count++;
    byDomain[dom].slugs.push(row.slug);
    entries.push({
      slug: row.slug,
      layer: row.layerKey,
      teamSlug: row.teamSlug || null,
      domain: dom,
      type: row.type,
      alwaysLoad: true,
      description: row.trigger,
      related: row.related || []
    });
  }

  return {
    total: entries.length,
    byDomain,
    entries
  };
}

export function validateSafeSlug(slug, label = 'memory slug') {
  if (!slug || typeof slug !== 'string') {
    throw new Error(`Invalid ${label}.`);
  }
  const raw = slug.trim().replace(/\.md$/i, '');
  const clean = path.basename(raw);
  if (
    !clean ||
    clean === '.' ||
    clean === '..' ||
    clean.toUpperCase() === 'README' ||
    clean !== raw ||
    clean.includes('..') ||
    /[\\/\0\x00-\x1f]/.test(clean)
  ) {
    throw new Error(
      clean.toUpperCase() === 'README'
        ? `Invalid ${label}. 'README' is reserved.`
        : `Invalid ${label}. Directory traversal is prohibited.`
    );
  }
  return clean;
}

function shQuote(val) {
  const s = String(val ?? '');
  if (s && /^[a-zA-Z0-9._\/-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function filterDirtyEntriesForSubdirs(repoDir, entries, excludeDirs = []) {
  if (!Array.isArray(excludeDirs) || excludeDirs.length === 0) return entries;
  const resolvedRoot = path.resolve(repoDir);
  const relPrefixes = excludeDirs
    .map(d => path.relative(resolvedRoot, path.resolve(d)).replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter(rel => rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  if (relPrefixes.length === 0) return entries;
  const isExcludedPath = (p) => {
    const f = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
    return relPrefixes.some(pref => f === pref || f.startsWith(`${pref}/`));
  };
  return entries.filter(e => {
    if (!isExcludedPath(e.file)) return true;
    if (e.origFile && !isExcludedPath(e.origFile)) return true;
    return false;
  });
}

export function parsePorcelainZ(raw) {
  if (!raw) return [];
  const tokens = raw.split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const status = token.slice(0, 2);
    const file = token.slice(3);
    // Renames/copies emit an extra NUL-terminated original path
    let origFile = null;
    if (status[0] === 'R' || status[0] === 'C') {
      origFile = tokens[i + 1] || null;
      i++;
    }
    const rawStr = origFile ? `${status.trim()} ${origFile} -> ${file}`.trim() : `${status.trim()} ${file}`.trim();
    entries.push({ status, file, ...(origFile ? { origFile } : {}), raw: rawStr });
  }
  return entries;
}

/**
 * Atomic file persistence using temporary write and atomic filesystem rename.
 */
export function atomicWriteFileSync(filePath, content, encoding = 'utf8') {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tempPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${++atomicWriteSeq}`);
  try {
    fs.writeFileSync(tempPath, content, encoding);
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {}
    throw err;
  }
}

export function evaluateEntryStaleness(verifiedString, nowMs = Date.now()) {
  if (!verifiedString || typeof verifiedString !== 'string') {
    return { isStale: true, reason: 'missing-date', daysOld: null };
  }
  const parsed = Date.parse(verifiedString.trim());
  if (isNaN(parsed)) {
    return { isStale: true, reason: 'invalid-date', daysOld: null };
  }
  const diffDays = Math.floor((nowMs - parsed) / (1000 * 60 * 60 * 24));
  const isStale = diffDays > STALE_THRESHOLD_DAYS;
  return {
    isStale,
    reason: isStale ? 'older-than-180-days' : 'fresh',
    daysOld: diffDays
  };
}

export function queryGitRepoStatus(repoDir, excludeDirs = []) {
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    return {
      isGit: false,
      isClean: true,
      branch: null,
      isPromoteBranch: false,
      uncommittedCount: 0,
      uncommittedList: [],
      upstreamAhead: 0,
      upstreamBehind: 0
    };
  }
  const gitEnv = getGitExecEnv();
  try {
    let branch = '';
    try {
      branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: repoDir,
        encoding: 'utf8',
        timeout: 2000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
    } catch {
      branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], {
        cwd: repoDir,
        encoding: 'utf8',
        timeout: 2000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
    }

    const isPromoteBranch = branch.startsWith('promote/') || branch.startsWith('adr/');

    const porcelain = execFileSync('git', ['status', '--porcelain', '-z'], {
      cwd: repoDir,
      encoding: 'utf8',
      timeout: 2000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    });

    const parsedEntries = filterDirtyEntriesForSubdirs(repoDir, parsePorcelainZ(porcelain), excludeDirs);
    const isClean = parsedEntries.length === 0;
    const uncommittedList = parsedEntries.map(e => e.raw);
    const uncommittedCount = parsedEntries.length;

    let upstreamAhead = 0;
    let upstreamBehind = 0;
    try {
      const counts = execFileSync('git', ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], {
        cwd: repoDir,
        encoding: 'utf8',
        timeout: 2000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      const parts = counts.split(/\s+/);
      if (parts.length >= 2) {
        upstreamAhead = parseInt(parts[0], 10) || 0;
        upstreamBehind = parseInt(parts[1], 10) || 0;
      }
    } catch {}

    const defaultBranch = detectTeamDefaultBranch(repoDir);

    return {
      isGit: true,
      branch,
      defaultBranch,
      isClean,
      isPromoteBranch,
      uncommittedCount,
      uncommittedList,
      upstreamAhead,
      upstreamBehind
    };
  } catch (err) {
    return {
      isGit: true,
      branch: 'unknown',
      defaultBranch: 'main',
      isClean: false,
      error: err?.message || 'Git status check failed',
      isPromoteBranch: false,
      uncommittedCount: 0,
      uncommittedList: [],
      upstreamAhead: 0,
      upstreamBehind: 0
    };
  }
}

/**
 * Returns summary of persistent memory entries grouped by domain.
 * Supports hierarchical recall with 'compact' format (~15 tokens per entry)
 * and deterministic server-side pagination (limit default 50, max 100; offset default 0).
 */
export function getMemorySummary(workspaceRoot, targetLayer = 'all', filterOptions = {}) {
  let layerArg = targetLayer;
  let opts = filterOptions || {};

  if (targetLayer && typeof targetLayer === 'object') {
    opts = targetLayer;
    layerArg = opts.layer || 'all';
  }

  const domainFilter = typeof opts.domain === 'string' && opts.domain.trim() ? opts.domain.trim().toLowerCase() : null;
  const queryFilter = typeof opts.query === 'string' && opts.query.trim() ? opts.query.trim().toLowerCase() : null;
  const alwaysLoadOnly = Boolean(opts.alwaysLoadOnly || opts.always_load_only);
  const format = opts.format || 'standard';

  let limit = DEFAULT_SUMMARY_LIMIT;
  if (opts.limit !== undefined && opts.limit !== null) {
    if (typeof opts.limit !== 'number' || !Number.isInteger(opts.limit) || opts.limit < 1 || opts.limit > MAX_SUMMARY_LIMIT) {
      throw new Error(`Invalid limit: must be an integer between 1 and ${MAX_SUMMARY_LIMIT}.`);
    }
    limit = opts.limit;
  }

  let offset = 0;
  if (opts.offset !== undefined && opts.offset !== null) {
    if (typeof opts.offset !== 'number' || !Number.isInteger(opts.offset) || opts.offset < 0) {
      throw new Error('Invalid offset: must be a non-negative integer.');
    }
    offset = opts.offset;
  }

  const { activeEntries } = scanLayerEntries(workspaceRoot, layerArg);

  if (activeEntries.length === 0) {
    return 'No persistent memory entries found in the selected layer(s).';
  }

  const filtered = activeEntries.filter((row) => {
    if (alwaysLoadOnly && !row.alwaysLoad) {
      return false;
    }
    if (domainFilter && row.domain.toLowerCase() !== domainFilter) {
      return false;
    }
    if (queryFilter) {
      const searchable = [row.slug, row.domain, row.type, row.trigger, row.overrides, (row.related || []).join(' ')].join(' ').toLowerCase();
      const tokens = queryFilter.split(/\s+/).filter(Boolean);
      if (!tokens.every((tok) => searchable.includes(tok))) {
        return false;
      }
    }
    return true;
  });

  if (filtered.length === 0) {
    return 'No persistent memory entries matched the specified filter criteria.';
  }

  const allDomainGroups = new Map();
  for (const row of filtered) {
    const dom = row.domain || 'general';
    if (!allDomainGroups.has(dom)) allDomainGroups.set(dom, []);
    allDomainGroups.get(dom).push(row);
  }

  const allSortedDomains = Array.from(allDomainGroups.keys()).sort((a, b) => {
    if (a === 'general' && b !== 'general') return 1;
    if (b === 'general' && a !== 'general') return -1;
    return a.localeCompare(b);
  });

  const orderedEntries = [];
  for (const dom of allSortedDomains) {
    const rows = allDomainGroups.get(dom);
    rows.sort((a, b) => {
      const alDiff = (a.alwaysLoad ? 0 : 1) - (b.alwaysLoad ? 0 : 1);
      if (alDiff !== 0) return alDiff;
      const precDiff = (LAYER_PRECEDENCE_RANK[b.layerKey] || 0) - (LAYER_PRECEDENCE_RANK[a.layerKey] || 0);
      if (precDiff !== 0) return precDiff;
      return String(a.slug || '').localeCompare(String(b.slug || ''));
    });
    orderedEntries.push(...rows);
  }

  const totalMatching = orderedEntries.length;
  if (offset >= totalMatching) {
    return `No persistent memory entries at offset ${offset} (${totalMatching} total matching entries).`;
  }

  const pageRows = orderedEntries.slice(offset, offset + limit);
  const isPaginated = offset > 0 || (offset + pageRows.length) < totalMatching;
  const hasMore = (offset + pageRows.length) < totalMatching;

  const domainGroups = new Map();
  for (const row of pageRows) {
    const dom = row.domain || 'general';
    if (!domainGroups.has(dom)) domainGroups.set(dom, []);
    domainGroups.get(dom).push(row);
  }

  const sortedDomains = allSortedDomains.filter((d) => domainGroups.has(d));

  const paginationFooter = isPaginated
    ? (
        `\n\n---\n*Showing ${offset + 1}–${offset + pageRows.length} of ${totalMatching} matching entries (limit=${limit}, offset=${offset}, truncated=${hasMore}).` +
        (hasMore
          ? ` Pass \`offset: ${offset + pageRows.length}\` for the next page, or prefer \`search_memories(queries=[...], domains=[...], format="compact")\` / \`domain\` filter to avoid context bloat.*`
          : '*')
      )
    : '';

  // Token-Budgeted Hierarchical Recall: 'compact' format
  if (format === 'compact') {
    let output = `### 🧠 Memory Summary (Compact Index)\n\n`;
    for (const dom of sortedDomains) {
      output += `#### Domain: ${dom}\n`;
      for (const row of domainGroups.get(dom)) {
        const badge = row.alwaysLoad ? ' [always-load]' : '';
        output += `- **[${row.layerKey}] ${row.slug}** (${row.type})${badge}: ${row.trigger}\n`;
      }
      output += '\n';
    }
    output += `*Use \`get_memory_content(slug="...")\` to expand full instructions and code.*`;
    output += paginationFooter;
    return output.trim();
  }

  // Standard tabular format
  let output = '';
  for (const dom of sortedDomains) {
    output += `### Domain: ${dom}\n\n`;
    output += `| Slug | Layer | Type | Overrides | Related Slugs | Trigger (WHEN to apply) |\n`;
    output += `| :--- | :---: | :---: | :---: | :--- | :--- |\n`;
    const escapeMdCell = (val) => String(val ?? '').replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim();
    for (const row of domainGroups.get(dom)) {
      const relatedStr = (row.related && row.related.length > 0) ? `\`[${row.related.map(escapeMdCell).join(', ')}]\`` : '-';
      const overridesStr = row.overrides ? `\`${escapeMdCell(row.overrides)}\`` : '-';
      const alwaysBadge = row.alwaysLoad ? ' ⭐' : '';
      output += `| \`${escapeMdCell(row.slug)}\`${alwaysBadge} | **${escapeMdCell(row.layerKey)}** | \`${escapeMdCell(row.type)}\` | ${overridesStr} | ${relatedStr} | ${escapeMdCell(row.trigger)} |\n`;
    }
    output += '\n';
  }

  return (output.trim() + paginationFooter).trim();
}

function readLivePluginVersion() {
  try {
    const manifestPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'plugin.json');
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {}
  return null;
}

export function getLayerStatistics(workspaceRoot) {
  const paths = resolveStoragePaths(workspaceRoot);

  const workspaceFiles = findMarkdownFiles(paths.workspaceDir).filter(f => stripMdExt(f).toUpperCase() !== 'README');
  const privateFiles = findMarkdownFiles(paths.privateDir).filter(f => stripMdExt(f).toUpperCase() !== 'README');

  let teamFiles = [];
  const hasConfiguredTeamRepos = Array.isArray(paths.settings?.teamRepos) && paths.settings.teamRepos.length > 0;
  if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
    for (const tRepo of paths.activeTeamDirs) {
      teamFiles.push(...findMarkdownFiles(tRepo.dir, {
        excludeDirs: tRepo.excludeDirs || null,
        excludeNestedGitRepos: Boolean(tRepo.excludeNestedGitRepos)
      }).filter(f => stripMdExt(f).toUpperCase() !== 'README'));
    }
  } else if (!hasConfiguredTeamRepos) {
    teamFiles = findMarkdownFiles(paths.teamDir).filter(f => stripMdExt(f).toUpperCase() !== 'README');
  }

  const { allEntries, activeEntries } = scanLayerEntries(workspaceRoot, 'all');

  const domainCounts = {};
  for (const entry of activeEntries) {
    const dom = entry.domain || 'general';
    domainCounts[dom] = (domainCounts[dom] || 0) + 1;
  }

  const sortedDomains = Object.entries(domainCounts).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });

  const domains = {};
  for (const [dom, count] of sortedDomains) {
    domains[dom] = count;
  }
  const domainSummary = sortedDomains.length > 0 ? sortedDomains.map(([dom, count]) => `${dom} (${count})`).join(', ') : 'none';

  const nowMs = Date.now();
  const staleEntries = [];
  for (const entry of allEntries) {
    const check = evaluateEntryStaleness(entry.verified, nowMs);
    if (check.isStale) {
      staleEntries.push({
        layer: entry.layer,
        slug: entry.slug,
        domain: entry.domain,
        verified: entry.verified || 'missing',
        daysOld: check.daysOld,
        reason: check.reason
      });
    }
  }

  const privateGit = queryGitRepoStatus(paths.privateDir);
  let teamGit = {
    isGit: false,
    isClean: true,
    branch: null,
    defaultBranch: 'main',
    isPromoteBranch: false,
    uncommittedCount: 0,
    uncommittedList: [],
    upstreamAhead: 0,
    upstreamBehind: 0
  };

  if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
    const teamReposGit = [];
    for (const tRepo of paths.activeTeamDirs) {
      const gStatus = queryGitRepoStatus(tRepo.dir, tRepo.excludeDirs || []);
      teamReposGit.push({ slug: tRepo.slug, name: tRepo.name, dir: tRepo.dir, ...gStatus });
    }
    const gitRepos = teamReposGit.filter(r => r.isGit);
    if (gitRepos.length > 0) {
      const hasUncommitted = gitRepos.some(r => !r.isClean);
      const onPromote = gitRepos.find(r => r.isPromoteBranch);
      const totalBehind = gitRepos.reduce((acc, r) => acc + (r.upstreamBehind || 0), 0);
      const totalAhead = gitRepos.reduce((acc, r) => acc + (r.upstreamAhead || 0), 0);
      const totalUncommitted = gitRepos.reduce((acc, r) => acc + (r.uncommittedCount || 0), 0);
      const allUncommittedList = gitRepos.flatMap(r => (r.uncommittedList || []).map(l => `[${r.slug}] ${l}`));
      const primaryRepo = onPromote || gitRepos[0];
      teamGit = {
        isGit: true,
        isClean: !hasUncommitted,
        uncommittedCount: totalUncommitted,
        uncommittedList: allUncommittedList,
        branch: primaryRepo?.branch || 'main',
        defaultBranch: primaryRepo?.defaultBranch || 'main',
        isPromoteBranch: Boolean(onPromote),
        upstreamAhead: totalAhead,
        upstreamBehind: totalBehind,
        repos: teamReposGit
      };
    } else if (teamReposGit.length > 0) {
      teamGit = {
        ...teamGit,
        repos: teamReposGit
      };
    }
  } else if (!hasConfiguredTeamRepos) {
    teamGit = queryGitRepoStatus(paths.teamDir);
  }

  const totalFiles = workspaceFiles.length + privateFiles.length + teamFiles.length;

  const alwaysLoadByDomain = {};
  let alwaysLoadTotal = 0;
  for (const entry of activeEntries) {
    if (!entry.alwaysLoad) continue;
    const dom = (entry.domain || 'general').toLowerCase();
    if (!alwaysLoadByDomain[dom]) {
      alwaysLoadByDomain[dom] = { count: 0, limit: getAlwaysLoadLimitForDomain(dom), slugs: [] };
    }
    alwaysLoadByDomain[dom].count++;
    alwaysLoadByDomain[dom].slugs.push(entry.slug);
    alwaysLoadTotal++;
  }

  return {
    counts: {
      workspace: workspaceFiles.length,
      private: privateFiles.length,
      team: teamFiles.length,
      total: totalFiles,
      active: activeEntries.length,
      totalActive: activeEntries.length
    },
    paths: {
      settings: paths.settingsPath,
      workspace: paths.workspaceDir,
      private: paths.privateDir,
      team: paths.teamDir
    },
    domains,
    domainSummary,
    alwaysLoad: {
      total: alwaysLoadTotal,
      byDomain: alwaysLoadByDomain
    },
    staleCount: staleEntries.length,
    staleEntries,
    staleness: {
      staleCount: staleEntries.length,
      staleEntries
    },
    syncStatus: {
      privateGit,
      teamGit,
      privateRepoConfigured: Boolean(paths.settings?.privateRepoUrl),
      teamRepoConfigured: Boolean(
        paths.settings?.teamRepoUrl ||
        (Array.isArray(paths.settings?.teamRepos) && paths.settings.teamRepos.length > 0)
      )
    },
    embedding: getActiveEmbeddingConfig(),
    pluginVersion: readLivePluginVersion()
  };
}

export function resolveSingleMemoryContent(workspaceRoot, layer, slug, activeIndex, options = {}) {
  if (!slug || typeof slug !== 'string') {
    throw new Error('A memory slug string is required.');
  }

  const cleanSlug = path.basename(slug.trim()).replace(/\.md$/i, '');
  const slugKey = cleanSlug.toLowerCase();
  const normalizedLayer = (layer || 'all').toLowerCase();
  const layerProvider = createLayerProvider(workspaceRoot);

  let filePath = null;
  let resolvedLayer = normalizedLayer;
  let resolvedTeamSlug = '';
  let active = null;
  let match = null;

  if (normalizedLayer === 'all') {
    active = activeIndex ? (activeIndex.get(slugKey) || activeIndex.get(cleanSlug)) : null;
    if (active && fs.existsSync(active.file)) {
      filePath = active.file;
      resolvedLayer = active.layerKey;
      resolvedTeamSlug = active.teamSlug || '';
    } else {
      match = layerProvider.findMemoryFile(cleanSlug, 'all');
      if (match) {
        let redirected = null;
        try {
          const rawMatch = fs.readFileSync(match.path, 'utf8');
          const parsedMatch = parseYamlFrontmatter(rawMatch);
          const matchSlugRaw = parsedMatch.frontmatter.name || parsedMatch.frontmatter.slug || stripMdExt(match.path);
          const matchSlugKey = String(matchSlugRaw).trim().replace(/\.md$/i, '').toLowerCase();
          if (activeIndex && matchSlugKey) {
            redirected = activeIndex.get(matchSlugKey) || null;
          }
        } catch {}
        if (redirected && fs.existsSync(redirected.file)) {
          active = redirected;
          filePath = redirected.file;
          resolvedLayer = redirected.layerKey;
          resolvedTeamSlug = redirected.teamSlug || '';
        } else {
          filePath = match.path;
          resolvedLayer = match.layer;
          resolvedTeamSlug = match.teamSlug || '';
        }
      }
    }
    if (!filePath) {
      throw new Error(`Memory slug '${cleanSlug}' was not found in any active layer.`);
    }
  } else {
    match = layerProvider.findMemoryFile(cleanSlug, normalizedLayer);
    if (!match || !fs.existsSync(match.path)) {
      throw new Error(`Memory slug '${cleanSlug}' was not found in layer '${normalizedLayer}'.`);
    }
    filePath = match.path;
    resolvedLayer = match.layer;
    resolvedTeamSlug = match.teamSlug || '';
  }

  const rawContent = fs.readFileSync(filePath, 'utf8');
  const parsed = parseYamlFrontmatter(rawContent);
  const rawFmName = typeof parsed.frontmatter.name === 'string' && parsed.frontmatter.name.trim()
    ? parsed.frontmatter.name.trim()
    : '';
  const resolvedSlug = String(active?.slug || rawFmName || match?.slug || cleanSlug).replace(/\.md$/i, '');
  const resolvedSlugKey = resolvedSlug.toLowerCase();

  // Strict CQS: pure read queries do not mutate recall telemetry unless recordRecall: true is explicitly passed
  if (options && typeof options === 'object' && options.recordRecall === true) {
    emitTelemetryEvent(resolvedSlugKey, 'recall', { workspaceRoot, layer: resolvedLayer, teamSlug: resolvedTeamSlug });
  }

  const relatedList = Array.isArray(parsed.frontmatter.related) ? parsed.frontmatter.related : [];

  let enrichedContent = rawContent;
  const resolvedRelated = [];

  if (relatedList.length > 0) {
    const graphLines = [];
    for (const relSlug of relatedList) {
      const relKey = String(relSlug || '').trim().replace(/\.md$/i, '').toLowerCase();
      const target = activeIndex && relKey ? (activeIndex.get(relKey) || activeIndex.get(relSlug)) : null;
      if (target) {
        graphLines.push(`- \`[${target.layerKey}] ${target.slug}\` (${target.type}): ${target.trigger}`);
        resolvedRelated.push({
          slug: target.slug,
          layer: target.layerKey,
          type: target.type,
          description: target.trigger,
          resolved: true
        });
      } else {
        graphLines.push(`- \`[unresolved/broken reference] ${relSlug}\``);
        resolvedRelated.push({ slug: relSlug, layer: null, resolved: false });
      }
    }
    enrichedContent = rawContent.trimEnd() + '\n\n---\n### Related Memories Available (1-Hop Graph)\n' + graphLines.join('\n') + '\n';
  }

  // Resolve backlinks
  const backlinks = [];
  const backlinkLines = [];
  const seenBacklinks = new Set();
  if (activeIndex) {
    for (const entry of activeIndex.values()) {
      if (!entry) continue;
      const entrySlugKey = entry.slug.toLowerCase();
      if (entrySlugKey === slugKey || entrySlugKey === resolvedSlugKey) continue;
      if (seenBacklinks.has(entrySlugKey)) continue;
      const isRelated = Array.isArray(entry.related) && entry.related.some(r => {
        const rk = String(r).trim().replace(/\.md$/i, '').toLowerCase();
        return rk === slugKey || rk === resolvedSlugKey;
      });
      const isOverridden = Array.isArray(entry.overridesList) && entry.overridesList.some(o => {
        const ok = String(o).trim().replace(/\.md$/i, '').toLowerCase();
        return ok === slugKey || ok === resolvedSlugKey;
      });
      if (isRelated || isOverridden) {
        seenBacklinks.add(entrySlugKey);
        const relType = isOverridden ? 'overridden_by' : 'related_by';
        backlinks.push({
          slug: entry.slug,
          layer: entry.layerKey,
          type: entry.type,
          relation: relType,
          description: entry.trigger,
          resolved: true
        });
        backlinkLines.push(`- \`[${entry.layerKey}] ${entry.slug}\` (${entry.type}, ${relType}): ${entry.trigger}`);
      }
    }
  }

  if (backlinkLines.length > 0) {
    enrichedContent = enrichedContent.trimEnd() + '\n\n---\n### Incoming Backlinks (Referenced By)\n' + backlinkLines.join('\n') + '\n';
  }

  // GraphRAG Multi-Hop Spanning Tree Recall (if depth > 1 requested)
  const depth = typeof options === 'number' ? options : (options.depth || 1);
  let spanningTree = null;
  if (depth > 1) {
    spanningTree = getMemorySpanningTree(workspaceRoot, resolvedSlug, { depth, maxDepth: depth });
    if (spanningTree && spanningTree.contextEnvelope) {
      enrichedContent = enrichedContent.trimEnd() + '\n\n---\n' + spanningTree.contextEnvelope + '\n';
    }
  }

  return {
    layer: resolvedLayer,
    slug: slugKey,
    resolvedSlug: resolvedSlugKey,
    path: filePath,
    frontmatter: parsed.frontmatter,
    relatedMemories: resolvedRelated,
    backlinks,
    spanningTree,
    content: enrichedContent
  };
}

export function getMemoryContent(workspaceRoot, layer, slug, slugs, options = {}) {
  const normalizedLayer = (layer || 'all').toLowerCase();
  const { activeEntries } = scanLayerEntries(workspaceRoot, 'all');
  const activeIndex = new Map();
  for (const entry of activeEntries) {
    const entryKey = entry.slug.toLowerCase();
    if (!activeIndex.has(entryKey)) {
      activeIndex.set(entryKey, entry);
    }
    for (const overridden of entry.overridesList) {
      const ovKey = String(overridden || '').trim().replace(/\.md$/i, '').toLowerCase();
      if (ovKey && !activeIndex.has(ovKey)) {
        activeIndex.set(ovKey, entry);
      }
    }
  }

  const opts = typeof slugs === 'object' && !Array.isArray(slugs) && slugs !== null ? slugs : options;
  const multiList = Array.isArray(slugs) ? slugs : (Array.isArray(slug) ? slug : null);
  if (multiList && multiList.length > 0) {
    const items = multiList.map((s) => resolveSingleMemoryContent(workspaceRoot, normalizedLayer, s, activeIndex, opts));
    return {
      layer: normalizedLayer,
      slugs: items.map((i) => i.slug),
      items,
      content: items.map((i) => i.content).join('\n\n===\n\n')
    };
  }

  return resolveSingleMemoryContent(workspaceRoot, normalizedLayer, slug, activeIndex, opts);
}


export function rewireMemoryReferences(workspaceRoot, oldSlug, newSlug, options = {}) {
  if (!oldSlug || !newSlug) return 0;
  const oldKey = stripMdExt(oldSlug).toLowerCase();
  const cleanNew = stripMdExt(newSlug);
  const newKey = cleanNew.toLowerCase();
  if (!oldKey || !cleanNew || oldKey === newKey) return 0;
  const { scopeLayer } = options;
  const paths = resolveStoragePaths(workspaceRoot);
  const dirs = scopeLayer === 'workspace' ? [paths.workspaceDir] : [paths.workspaceDir, paths.privateDir];
  let rewiredCount = 0;

  for (const dir of dirs) {
    const files = findMarkdownFiles(dir);
    for (const file of files) {
      if (stripMdExt(file).toUpperCase() === 'README') continue;
      try {
        const raw = fs.readFileSync(file, 'utf8');
        const parsed = parseYamlFrontmatter(raw, { applyDefaults: false });
        const ownSlugKey = stripMdExt(parsed.frontmatter.name || parsed.frontmatter.slug || stripMdExt(file)).toLowerCase();
        let modified = false;

        if (parsed.frontmatter.related) {
          const relList = parseInlineArrayOrList(parsed.frontmatter.related);
          const hasOld = relList.some(s => stripMdExt(s).toLowerCase() === oldKey);
          if (hasOld) {
            const seen = new Set();
            const deduped = [];
            for (const s of relList) {
              const isOld = stripMdExt(s).toLowerCase() === oldKey;
              if (isOld && ownSlugKey === newKey) continue;
              const mapped = isOld ? cleanNew : String(s);
              const k = mapped.toLowerCase();
              if (!seen.has(k)) {
                seen.add(k);
                deduped.push(mapped);
              }
            }
            parsed.frontmatter.related = deduped;
            modified = true;
          }
        }

        if (parsed.frontmatter.overrides) {
          const overridesList = parseInlineArrayOrList(parsed.frontmatter.overrides);
          if (overridesList.some(s => stripMdExt(s).toLowerCase() === oldKey)) {
            const seen = new Set();
            const updated = [];
            for (const s of overridesList) {
              const isOld = stripMdExt(s).toLowerCase() === oldKey;
              if (isOld && ownSlugKey === newKey) continue;
              const mapped = isOld ? cleanNew : String(s);
              const k = mapped.toLowerCase();
              if (!seen.has(k)) {
                seen.add(k);
                updated.push(mapped);
              }
            }
            if (updated.length === 0) {
              delete parsed.frontmatter.overrides;
            } else {
              parsed.frontmatter.overrides = Array.isArray(parsed.frontmatter.overrides)
                ? updated
                : updated.join(', ');
            }
            modified = true;
          }
        }

        if (modified) {
          const updatedRaw = serializeYamlFrontmatter(parsed.frontmatter, parsed.body);
          atomicWriteFileSync(file, updatedRaw, 'utf8');
          rewiredCount++;
        }
      } catch {}
    }
  }
  return rewiredCount;
}

export function cleanDanglingReferences(workspaceRoot, deletedSlug, options = {}) {
  if (!deletedSlug) return 0;
  const deletedKey = stripMdExt(deletedSlug).toLowerCase();
  if (!deletedKey) return 0;
  const { scopeLayer } = options;
  const paths = resolveStoragePaths(workspaceRoot);
  const dirs = scopeLayer === 'workspace' ? [paths.workspaceDir] : [paths.workspaceDir, paths.privateDir];
  let cleanedCount = 0;

  for (const dir of dirs) {
    const files = findMarkdownFiles(dir);
    for (const file of files) {
      if (stripMdExt(file).toUpperCase() === 'README') continue;
      try {
        const raw = fs.readFileSync(file, 'utf8');
        const parsed = parseYamlFrontmatter(raw, { applyDefaults: false });
        let modified = false;

        if (parsed.frontmatter.related) {
          const relList = parseInlineArrayOrList(parsed.frontmatter.related);
          if (relList.some(s => stripMdExt(s).toLowerCase() === deletedKey)) {
            parsed.frontmatter.related = relList.filter(
              s => stripMdExt(s).toLowerCase() !== deletedKey
            );
            modified = true;
          }
        }

        if (parsed.frontmatter.overrides) {
          const overridesList = parseInlineArrayOrList(parsed.frontmatter.overrides);
          if (overridesList.some(s => stripMdExt(s).toLowerCase() === deletedKey)) {
            const updated = overridesList.filter(
              s => stripMdExt(s).toLowerCase() !== deletedKey
            );
            if (updated.length === 0) {
              delete parsed.frontmatter.overrides;
            } else {
              parsed.frontmatter.overrides = Array.isArray(parsed.frontmatter.overrides) ? updated : updated.join(', ');
            }
            modified = true;
          }
        }

        if (modified) {
          const updatedRaw = serializeYamlFrontmatter(parsed.frontmatter, parsed.body);
          atomicWriteFileSync(file, updatedRaw, 'utf8');
          cleanedCount++;
        }
      } catch {}
    }
  }
  return cleanedCount;
}

function isSameInode(pathA, pathB) {
  try {
    const statA = fs.statSync(pathA, { bigint: true });
    const statB = fs.statSync(pathB, { bigint: true });
    return statA.ino !== 0n && statA.dev === statB.dev && statA.ino === statB.ino;
  } catch {
    return false;
  }
}

export function saveMemoryEntry(workspaceRoot, params = {}) {
  const {
    layer = 'private',
    slug,
    oldSlug,
    title,
    why,
    howToApply,
    body,
    type = 'convention',
    domain = 'general',
    alwaysLoad,
    always_load,
    excludeSlugsFromCap = [],
    description,
    trigger,
    verified,
    overrides,
    related = []
  } = params;

  if (!slug || typeof slug !== 'string') {
    throw new Error('A valid memory slug is required.');
  }

  const cleanSlug = validateSafeSlug(slug, 'memory slug');
  const hasOldSlug = oldSlug !== undefined && oldSlug !== null && (typeof oldSlug !== 'string' || oldSlug.trim() !== '');
  const cleanOldSlug = hasOldSlug ? validateSafeSlug(oldSlug, 'old slug') : null;

  const normLayer = String(layer).toLowerCase();
  const paths = resolveStoragePaths(workspaceRoot);
  let targetDir = null;

  if (normLayer === 'workspace') {
    targetDir = paths.workspaceDir;
  } else if (normLayer === 'private') {
    targetDir = paths.privateDir;
  } else {
    throw new Error(`Direct writes are only permitted to 'workspace' or 'private' layer. Got '${layer}'.`);
  }

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  let markdownBody = body;
  if (!markdownBody) {
    const docTitle = title || cleanSlug.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    markdownBody = `# ${docTitle}\n\n`;
    if (why) markdownBody += `## Why\n${why.trim()}\n\n`;
    if (howToApply) markdownBody += `## How to apply\n${howToApply.trim()}\n`;
  }

  const normalizedType = type === 'personal-preference' ? 'preference' : (type || 'convention');
  const normalizedDomain = String(domain || 'general').trim().toLowerCase() || 'general';
  const resolvedAlwaysLoad = alwaysLoad !== undefined
    ? parseBooleanFlag(alwaysLoad)
    : (always_load !== undefined ? parseBooleanFlag(always_load) : false);

  if (resolvedAlwaysLoad) {
    const cap = getAlwaysLoadLimitForDomain(normalizedDomain);
    const excluded = new Set(
      [cleanSlug, cleanOldSlug, ...(Array.isArray(excludeSlugsFromCap) ? excludeSlugsFromCap : [])]
        .filter(Boolean)
        .map(s => String(s).trim().replace(/\.md$/i, '').toLowerCase())
    );
    const { activeEntries } = scanLayerEntries(workspaceRoot, 'all');
    const existingCount = activeEntries.filter(
      e => e.alwaysLoad && (e.domain || 'general').toLowerCase() === normalizedDomain && !excluded.has(e.slug.toLowerCase())
    ).length;
    if (existingCount >= cap) {
      throw new Error(
        `Always-load cap reached for domain '${normalizedDomain}' (${existingCount}/${cap}). Demote or merge existing always_load memories in '${normalizedDomain}' before marking '${cleanSlug}' as always_load.`
      );
    }
  }

  const frontmatter = {
    name: cleanSlug,
    type: normalizedType,
    domain: normalizedDomain,
    description: description || trigger || 'Engineering guideline',
    verified: verified || new Date().toISOString().slice(0, 10),
    related: parseInlineArrayOrList(related)
  };
  if (resolvedAlwaysLoad) {
    frontmatter.always_load = true;
  }

  if (overrides && (!Array.isArray(overrides) || overrides.length > 0)) {
    frontmatter.overrides = overrides;
  }

  const lp = createLayerProvider(workspaceRoot);
  const existingMatch = lp.findMemoryFile(cleanSlug, normLayer);
  const isCanonicalSameSlug = Boolean(
    existingMatch &&
    existingMatch.slug &&
    stripMdExt(existingMatch.slug).toLowerCase() === cleanSlug.toLowerCase()
  );
  let targetFile = path.join(targetDir, `${cleanSlug}.md`);

  if (existingMatch && !isCanonicalSameSlug) {
    const sameFlatCollision =
      path.resolve(existingMatch.path).toLowerCase() === path.resolve(targetFile).toLowerCase() ||
      isSameInode(existingMatch.path, targetFile);
    if (sameFlatCollision) {
      throw new Error(
        `Cannot save memory '${cleanSlug}': file '${path.basename(existingMatch.path)}' belongs to memory '${existingMatch.slug}'. Rename or delete '${existingMatch.slug}' first.`
      );
    }
  }

  if (
    isCanonicalSameSlug &&
    path.dirname(path.resolve(existingMatch.path)) !== path.resolve(targetDir) &&
    stripMdExt(existingMatch.path).toLowerCase() === cleanSlug.toLowerCase()
  ) {
    if (stripMdExt(existingMatch.path) === cleanSlug) {
      targetFile = existingMatch.path;
    } else {
      targetFile = path.join(path.dirname(existingMatch.path), `${cleanSlug}.md`);
    }
  }

  const fileContent = serializeYamlFrontmatter(frontmatter, markdownBody);
  atomicWriteFileSync(targetFile, fileContent, 'utf8');

  if (isCanonicalSameSlug && existingMatch.path !== targetFile && fs.existsSync(existingMatch.path)) {
    if (!isSameInode(existingMatch.path, targetFile)) {
      fs.unlinkSync(existingMatch.path);
    } else if (path.basename(existingMatch.path) !== path.basename(targetFile)) {
      try {
        fs.renameSync(existingMatch.path, targetFile);
      } catch {}
    }
  }

  let rewiredCount = 0;
  if (cleanOldSlug && cleanOldSlug.toLowerCase() !== cleanSlug.toLowerCase()) {
    const oldMatch = lp.findMemoryFile(cleanOldSlug, normLayer);
    const isCanonicalOldSlug = Boolean(
      oldMatch &&
      (!oldMatch.slug || stripMdExt(oldMatch.slug).toLowerCase() === cleanOldSlug.toLowerCase())
    );
    if (isCanonicalOldSlug && oldMatch.path !== targetFile && fs.existsSync(oldMatch.path)) {
      if (!isSameInode(oldMatch.path, targetFile)) {
        fs.unlinkSync(oldMatch.path);
      }
    }
    rewiredCount = rewireMemoryReferences(workspaceRoot, cleanOldSlug, cleanSlug, { scopeLayer: normLayer });
    if (
      isCanonicalOldSlug &&
      oldMatch?.slug &&
      stripMdExt(oldMatch.slug).toLowerCase() !== cleanOldSlug.toLowerCase() &&
      stripMdExt(oldMatch.slug).toLowerCase() !== cleanSlug.toLowerCase()
    ) {
      rewiredCount += rewireMemoryReferences(workspaceRoot, oldMatch.slug, cleanSlug, { scopeLayer: normLayer });
    }
  }

  return {
    success: true,
    layer: normLayer,
    slug: cleanSlug,
    path: targetFile,
    rewiredReferences: rewiredCount
  };
}

export function mergeMemoryEntries(workspaceRoot, params = {}) {
  const {
    layer = 'private',
    targetSlug,
    sourceSlugs = [],
    title,
    why,
    howToApply,
    body,
    type = 'convention',
    domain = 'general',
    alwaysLoad,
    always_load,
    description,
    verified,
    related = [],
    overrides
  } = params;

  if (!targetSlug) {
    throw new Error('A target slug must be specified for merge.');
  }
  if (!Array.isArray(sourceSlugs) || sourceSlugs.length === 0) {
    throw new Error('sourceSlugs array must contain at least one slug to merge.');
  }

  const normLayer = String(layer).toLowerCase();
  if (normLayer !== 'workspace' && normLayer !== 'private') {
    throw new Error(`Direct writes are only permitted to 'workspace' or 'private' layer. Got '${layer}'.`);
  }

  const validatedSourceSlugs = [];
  for (const src of sourceSlugs) {
    validatedSourceSlugs.push(validateSafeSlug(src, 'source slug'));
  }

  const lp = createLayerProvider(workspaceRoot);
  const resolvedSources = validatedSourceSlugs.map(cleanSrc => {
    const rawMatch = lp.findMemoryFile(cleanSrc, normLayer);
    const isCanonicalMatch = Boolean(
      rawMatch &&
      (!rawMatch.slug || stripMdExt(rawMatch.slug).toLowerCase() === cleanSrc.toLowerCase())
    );
    return {
      cleanSrc,
      match: isCanonicalMatch ? rawMatch : null
    };
  });

  let effectiveAlwaysLoad = alwaysLoad !== undefined
    ? parseBooleanFlag(alwaysLoad)
    : (always_load !== undefined ? parseBooleanFlag(always_load) : undefined);
  if (effectiveAlwaysLoad === undefined) {
    effectiveAlwaysLoad = resolvedSources.some(({ match }) => {
      if (!match || !fs.existsSync(match.path)) return false;
      try {
        const parsed = parseYamlFrontmatter(fs.readFileSync(match.path, 'utf8'));
        return parseBooleanFlag(parsed.frontmatter.always_load);
      } catch {
        return false;
      }
    });
  }

  const saveRes = saveMemoryEntry(workspaceRoot, {
    layer: normLayer,
    slug: targetSlug,
    title,
    why,
    howToApply,
    body,
    type,
    domain,
    alwaysLoad: effectiveAlwaysLoad,
    excludeSlugsFromCap: validatedSourceSlugs,
    description,
    verified,
    related,
    overrides
  });

  let totalRewired = 0;
  for (const { cleanSrc, match: srcMatch } of resolvedSources) {
    if (cleanSrc.toLowerCase() === saveRes.slug.toLowerCase()) continue;
    if (!srcMatch) continue;

    if (srcMatch.path !== saveRes.path && fs.existsSync(srcMatch.path)) {
      if (!isSameInode(srcMatch.path, saveRes.path)) {
        fs.unlinkSync(srcMatch.path);
      }
    }
    totalRewired += rewireMemoryReferences(workspaceRoot, cleanSrc, saveRes.slug, { scopeLayer: normLayer });
    if (
      srcMatch.slug &&
      stripMdExt(srcMatch.slug).toLowerCase() !== cleanSrc.toLowerCase() &&
      stripMdExt(srcMatch.slug).toLowerCase() !== saveRes.slug.toLowerCase()
    ) {
      totalRewired += rewireMemoryReferences(workspaceRoot, srcMatch.slug, saveRes.slug, { scopeLayer: normLayer });
    }
  }

  return {
    success: true,
    layer: normLayer,
    targetSlug: saveRes.slug,
    mergedSlugs: sourceSlugs,
    rewiredCount: totalRewired,
    path: saveRes.path
  };
}

export function deleteMemoryEntry(workspaceRoot, params = {}) {
  const { layer = 'private', slug } = params;
  if (!slug) throw new Error('A memory slug is required for deletion.');

  const cleanSlug = validateSafeSlug(slug, 'memory slug');
  const normLayer = String(layer).toLowerCase();
  if (normLayer !== 'workspace' && normLayer !== 'private') {
    throw new Error(`Direct deletes are only permitted on 'workspace' or 'private' layer. Got '${layer}'.`);
  }

  const lp = createLayerProvider(workspaceRoot);
  const match = lp.findMemoryFile(cleanSlug, normLayer);

  if (!match || !fs.existsSync(match.path)) {
    return { success: false, message: `File '${cleanSlug}.md' not found in layer '${normLayer}'.` };
  }

  if (match.slug && stripMdExt(match.slug).toLowerCase() !== cleanSlug.toLowerCase()) {
    return {
      success: false,
      message: `Refused to delete '${path.basename(match.path)}': file belongs to memory '${match.slug}', not '${cleanSlug}'.`
    };
  }

  fs.unlinkSync(match.path);
  let cleanedReferences = 0;
  if (!lp.findMemoryFile(cleanSlug, 'all')) {
    cleanedReferences += cleanDanglingReferences(workspaceRoot, cleanSlug, { scopeLayer: normLayer });
  }
  if (match.slug && stripMdExt(match.slug).toLowerCase() !== cleanSlug.toLowerCase()) {
    if (!lp.findMemoryFile(match.slug, 'all')) {
      cleanedReferences += cleanDanglingReferences(workspaceRoot, match.slug, { scopeLayer: normLayer });
    }
  }

  return {
    success: true,
    layer: normLayer,
    deletedSlug: match.slug || cleanSlug,
    cleanedReferences
  };
}

export function syncMemoryLayer(workspaceRoot, params = {}) {
  const { layer = 'all' } = params;
  const paths = resolveStoragePaths(workspaceRoot);
  const results = {
    private: { attempted: false },
    team: { attempted: false }
  };

  const syncRepo = (dir, excludeDirs = []) => {
    if (!fs.existsSync(path.join(dir, '.git'))) {
      return { success: false, status: 'not-a-git-repo' };
    }
    const gitEnv = getGitExecEnv();
    try {
      const dirty = execFileSync('git', ['status', '--porcelain', '-z'], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 3000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const dirtyEntries = filterDirtyEntriesForSubdirs(dir, parsePorcelainZ(dirty), excludeDirs);
      if (dirtyEntries.length > 0) {
        return { success: false, status: 'dirty-working-copy', dirtyDetails: dirtyEntries.map(e => e.raw) };
      }

      let branch = '';
      try {
        branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
          cwd: dir,
          encoding: 'utf8',
          timeout: 3000,
          env: gitEnv,
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
      } catch {
        branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], {
          cwd: dir,
          encoding: 'utf8',
          timeout: 3000,
          env: gitEnv,
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
      }
      if (branch === 'HEAD') {
        return { success: false, status: 'detached-head' };
      }
      if (branch.startsWith('promote/') || branch.startsWith('adr/')) {
        return { success: false, status: 'on-promote-branch', branch };
      }
      let hasUpstream = false;
      try {
        execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
          cwd: dir,
          env: gitEnv,
          timeout: 3000,
          stdio: ['ignore', 'pipe', 'ignore']
        });
        hasUpstream = true;
      } catch {}
      const pullArgs = hasUpstream ? ['pull', '--ff-only'] : ['pull', '--ff-only', 'origin', branch];
      const pullOut = execFileSync('git', pullArgs, {
        cwd: dir,
        encoding: 'utf8',
        timeout: 5000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim();
      if (!hasUpstream) {
        try {
          execFileSync('git', ['branch', `--set-upstream-to=origin/${branch}`, branch], {
            cwd: dir,
            env: gitEnv,
            stdio: 'ignore'
          });
        } catch {}
      }
      return { success: true, status: 'synchronized', branch, output: pullOut };
    } catch (err) {
      return { success: false, status: 'error', error: err.message };
    }
  };

  const normLayer = String(layer || 'all').trim().toLowerCase() || 'all';
  const teamTargetSlug = normLayer.startsWith('team/') ? normLayer.slice(5) : normLayer;
  const wantsSpecificTeam = normLayer.startsWith('team/') || (normLayer !== 'all' && normLayer !== 'team' && normLayer !== 'private');

  if (normLayer === 'all' || normLayer === 'private') {
    results.private = { attempted: true, ...syncRepo(paths.privateDir) };
  }
  const hasConfiguredTeamRepos = Array.isArray(paths.settings?.teamRepos) && paths.settings.teamRepos.length > 0;
  const specificTeam = (wantsSpecificTeam && teamTargetSlug && paths.activeTeamDirs)
    ? paths.activeTeamDirs.find(t => t.slug.toLowerCase() === teamTargetSlug)
    : null;
  if (wantsSpecificTeam && !specificTeam) {
    results.team = {
      attempted: true,
      success: false,
      status: 'not-found',
      error: `Team repository '${teamTargetSlug || normLayer}' was not found or is not active.`,
      repos: []
    };
  } else if (normLayer === 'all' || normLayer === 'team' || specificTeam) {
    if (specificTeam) {
      const res = syncRepo(specificTeam.dir, specificTeam.excludeDirs || []);
      results.team = {
        attempted: true,
        success: res.success,
        repos: [{ slug: specificTeam.slug, name: specificTeam.name, ...res }]
      };
    } else if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
      const repoResults = [];
      for (const tRepo of paths.activeTeamDirs) {
        repoResults.push({ slug: tRepo.slug, name: tRepo.name, ...syncRepo(tRepo.dir, tRepo.excludeDirs || []) });
      }
      results.team = {
        attempted: true,
        success: repoResults.every(r => r.success),
        repos: repoResults
      };
    } else if (!hasConfiguredTeamRepos) {
      results.team = { attempted: true, ...syncRepo(paths.teamDir) };
    } else {
      results.team = { attempted: true, success: true, status: 'no-active-team-repos', repos: [] };
    }
  }

  return results;
}

function detectTeamDefaultBranch(targetTeamDir) {
  const gitEnv = getGitExecEnv();
  try {
    const symRef = execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD'], {
      cwd: targetTeamDir,
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (symRef.startsWith('refs/remotes/origin/')) {
      return symRef.slice('refs/remotes/origin/'.length);
    }
  } catch {}

  for (const candidate of ['main', 'master']) {
    try {
      execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`], {
        cwd: targetTeamDir,
        env: gitEnv,
        stdio: 'ignore'
      });
      return candidate;
    } catch {}
  }

  try {
    const headBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: targetTeamDir,
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (headBranch && headBranch !== 'HEAD' && !headBranch.startsWith('promote/') && !headBranch.startsWith('adr/')) {
      return headBranch;
    }
  } catch {}

  try {
    const localBranches = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], {
      cwd: targetTeamDir,
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .split(/\r?\n/)
      .map(b => b.trim())
      .filter(b => b && !b.startsWith('promote/') && !b.startsWith('adr/'));
    if (localBranches.length > 0) {
      return localBranches[0];
    }
  } catch {}

  return 'main';
}

export function prepareTeamPromotion(workspaceRoot, params = {}) {
  const { slug, content: customContent, frontmatter: customFm, teamSlug } = params;
  if (!slug || typeof slug !== 'string') throw new Error('A memory slug is required for promotion.');

  const cleanSlug = validateSafeSlug(slug, 'memory slug');
  const paths = resolveStoragePaths(workspaceRoot);
  const lp = createLayerProvider(workspaceRoot);
  const privMatch = lp.findMemoryFile(cleanSlug, 'private');
  const privateFile = privMatch?.path || path.join(paths.privateDir, `${cleanSlug}.md`);

  if (!customContent && !fs.existsSync(privateFile)) {
    throw new Error(`Private memory file '${cleanSlug}.md' does not exist.`);
  }

  // Resolve target team directory with multi-team repository support
  let targetTeamDir = paths.teamDir;
  let targetTeamSlug = teamSlug || 'default';
  const hasConfiguredTeamRepos = Array.isArray(paths.settings?.teamRepos) && paths.settings.teamRepos.length > 0;
  let matchedRepo = null;
  if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
    if (teamSlug) {
      matchedRepo = paths.activeTeamDirs.find(r => r.slug.toLowerCase() === teamSlug.toLowerCase());
      if (!matchedRepo) {
        throw new Error(`Team repository '${teamSlug}' was not found in settings or is not active.`);
      }
    } else {
      matchedRepo = paths.activeTeamDirs[0];
    }
    targetTeamDir = matchedRepo.dir;
    targetTeamSlug = matchedRepo.slug;
  } else if (hasConfiguredTeamRepos) {
    throw new Error(
      teamSlug
        ? `Team repository '${teamSlug}' was not found in settings or is not active.`
        : 'All configured team repositories are inactive or ignored for this workspace.'
    );
  } else if (teamSlug && teamSlug !== 'default') {
    throw new Error(`Team repository '${teamSlug}' was not found in settings or is not active.`);
  }

  const teamGit = path.join(targetTeamDir, '.git');
  if (!fs.existsSync(teamGit)) {
    throw new Error('Team memory clone is not initialized with Git. Run /kc-init first.');
  }

  const gitEnv = getGitExecEnv();
  const dirtyRaw = execFileSync('git', ['status', '--porcelain', '-z'], {
    cwd: targetTeamDir,
    env: gitEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const dirtyEntries = filterDirtyEntriesForSubdirs(
    targetTeamDir,
    parsePorcelainZ(dirtyRaw),
    matchedRepo?.excludeDirs || []
  );
  if (dirtyEntries.length > 0) {
    throw new Error(
      `Team repository '${targetTeamSlug}' has ${dirtyEntries.length} uncommitted change(s). Commit or stash them before promoting.`
    );
  }

  let hasCommits = false;
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
      cwd: targetTeamDir,
      env: gitEnv,
      stdio: 'ignore'
    });
    hasCommits = true;
  } catch {}

  const defaultBranch = detectTeamDefaultBranch(targetTeamDir);
  if (hasCommits) {
    execFileSync('git', ['checkout', defaultBranch], {
      cwd: targetTeamDir,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let hasOrigin = false;
    try {
      execFileSync('git', ['remote', 'get-url', 'origin'], {
        cwd: targetTeamDir,
        env: gitEnv,
        stdio: 'ignore'
      });
      hasOrigin = true;
    } catch {}

    if (hasOrigin) {
      let hasRemoteRef = false;
      try {
        execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${defaultBranch}`], {
          cwd: targetTeamDir,
          env: gitEnv,
          stdio: 'ignore'
        });
        hasRemoteRef = true;
      } catch {}
      if (!hasRemoteRef) {
        try {
          const heads = execFileSync('git', ['ls-remote', '--heads', 'origin', defaultBranch], {
            cwd: targetTeamDir,
            env: gitEnv,
            encoding: 'utf8',
            timeout: 4000,
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim();
          hasRemoteRef = heads.length > 0;
        } catch {}
      }
      if (hasRemoteRef) {
        let hasUpstream = false;
        try {
          execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
            cwd: targetTeamDir,
            env: gitEnv,
            timeout: 3000,
            stdio: ['ignore', 'pipe', 'ignore']
          });
          hasUpstream = true;
        } catch {}
        const pullArgs = hasUpstream ? ['pull', '--ff-only'] : ['pull', '--ff-only', 'origin', defaultBranch];
        execFileSync('git', pullArgs, {
          cwd: targetTeamDir,
          env: gitEnv,
          timeout: 10000,
          stdio: ['ignore', 'pipe', 'pipe']
        });
        if (!hasUpstream) {
          try {
            execFileSync('git', ['branch', `--set-upstream-to=origin/${defaultBranch}`, defaultBranch], {
              cwd: targetTeamDir,
              env: gitEnv,
              stdio: 'ignore'
            });
          } catch {}
        }
      }
    }
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  const safeBranchSlug = cleanSlug
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.lock$/i, '-lock')
    .replace(/^\.+|\.+$/g, '') || 'entry';
  const branchName = `promote/${dateStr}-${safeBranchSlug}`;
  if (hasCommits) {
    execFileSync('git', ['checkout', '-B', branchName], { cwd: targetTeamDir, env: gitEnv, stdio: 'ignore' });
  } else {
    try {
      execFileSync('git', ['checkout', '-b', branchName], { cwd: targetTeamDir, env: gitEnv, stdio: 'ignore' });
    } catch {
      execFileSync('git', ['symbolic-ref', 'HEAD', `refs/heads/${branchName}`], { cwd: targetTeamDir, env: gitEnv, stdio: 'ignore' });
    }
  }

  let teamContent = '';
  if (customContent) {
    let bodyText = customContent;
    let fmData = { ...(customFm || {}) };

    if (customContent.trimStart().startsWith('---')) {
      const parsed = parseYamlFrontmatter(customContent);
      bodyText = parsed.body;
      fmData = { ...parsed.frontmatter, ...fmData };
    }

    const teamFm = {
      name: cleanSlug,
      type: fmData.type || 'convention',
      domain: String(fmData.domain || 'general').trim().toLowerCase() || 'general',
      description: fmData.description || 'Team engineering standard',
      verified: fmData.verified || dateStr,
      related: parseInlineArrayOrList(fmData.related)
    };

    teamContent = serializeYamlFrontmatter(teamFm, bodyText);
  } else {
    const rawContent = fs.readFileSync(privateFile, 'utf8');
    const parsed = parseYamlFrontmatter(rawContent);

    const homes = Array.from(new Set([os.homedir(), getHomeDir()]
      .map(h => (typeof h === 'string' ? h.trim() : ''))
      .filter(h => h.length > 1 && h !== '/' && h !== '\\')));
    const COMMON_USERNAMES = new Set([
      'root', 'admin', 'administrator', 'user', 'users', 'test', 'dev', 'node',
      'app', 'web', 'www', 'www-data', 'nobody', 'daemon', 'system', 'guest',
      'default', 'builder', 'build', 'runner', 'ci', 'git', 'ubuntu', 'debian',
      'alpine', 'vscode', 'codespace', 'ec2-user', 'docker'
    ]);
    let username = '';
    try {
      username = os.userInfo().username;
    } catch {}

    const scrubText = (text) => {
      if (!text || typeof text !== 'string') return text;
      let out = text;
      for (const h of homes) {
        out = out.replaceAll(h, '~');
      }
      if (username && username.length >= 3 && !COMMON_USERNAMES.has(username.toLowerCase())) {
        const escapedUser = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(`\\b${escapedUser}\\b`, 'gi'), '<developer>');
      }
      out = out.replace(/[A-Za-z]:\\(?:Users|Documents)[^\s\n]+/gi, '<path>');
      return out;
    };

    const scrubbedBody = scrubText(parsed.body);
    const scrubbedDesc = scrubText(parsed.frontmatter.description) || 'Team engineering standard';

    const teamFm = {
      name: cleanSlug,
      type: parsed.frontmatter.type || 'convention',
      domain: String(parsed.frontmatter.domain || 'general').trim().toLowerCase() || 'general',
      description: scrubbedDesc,
      verified: dateStr,
      related: parseInlineArrayOrList(parsed.frontmatter.related)
    };

    teamContent = serializeYamlFrontmatter(teamFm, scrubbedBody);
  }

  const existingTeamFiles = findMarkdownFiles(targetTeamDir, {
    excludeDirs: matchedRepo?.excludeDirs || null,
    excludeNestedGitRepos: Boolean(matchedRepo?.excludeNestedGitRepos)
  }).filter(f => stripMdExt(f).toUpperCase() !== 'README');
  let targetFile = path.join(targetTeamDir, `${cleanSlug}.md`);
  let existingMatchedFile = null;
  for (const f of existingTeamFiles) {
    if (stripMdExt(f).toLowerCase() === cleanSlug.toLowerCase()) {
      existingMatchedFile = f;
      targetFile = path.join(path.dirname(f), `${cleanSlug}.md`);
      break;
    }
  }
  atomicWriteFileSync(targetFile, teamContent, 'utf8');
  if (existingMatchedFile && existingMatchedFile !== targetFile && fs.existsSync(existingMatchedFile)) {
    if (!isSameInode(existingMatchedFile, targetFile)) {
      fs.unlinkSync(existingMatchedFile);
    } else if (path.basename(existingMatchedFile) !== path.basename(targetFile)) {
      try {
        fs.renameSync(existingMatchedFile, targetFile);
      } catch {}
    }
  }

  return {
    success: true,
    slug: cleanSlug,
    teamSlug: targetTeamSlug,
    branch: branchName,
    stagedFile: targetFile,
    prCommand: `gh pr create --base ${shQuote(defaultBranch)} --head ${shQuote(branchName)} --title ${shQuote(`memory: promote ${cleanSlug}`)} --fill`
  };
}


/**
 * Applies a structured memory patch (such as exported from Bidirectional Memory Studio UI).
 * Updates node frontmatters and re-wires directional links (related, overrides) on disk.
 */
export function applyMemoryPatch(workspaceRoot = process.cwd(), patchData = {}) {
  const safePatchData = (patchData && typeof patchData === 'object' && !Array.isArray(patchData)) ? patchData : {};
  const patch = (safePatchData.patch && typeof safePatchData.patch === 'object' && !Array.isArray(safePatchData.patch))
    ? safePatchData.patch
    : safePatchData;
  const modifiedNodes = Array.isArray(patch.modified_nodes) ? patch.modified_nodes : [];
  const addedLinks = Array.isArray(patch.added_links) ? patch.added_links : [];
  const removedLinks = Array.isArray(patch.removed_links) ? patch.removed_links : [];

  const { activeEntries } = scanLayerEntries(workspaceRoot, 'all');
  const entryMap = new Map();
  for (const entry of activeEntries) {
    entryMap.set(entry.slug, entry);
    entryMap.set(entry.slug.toLowerCase(), entry);
  }

  const results = {
    nodesUpdated: 0,
    linksAdded: 0,
    linksRemoved: 0,
    errors: []
  };

  // 1. Update modified nodes
  for (const mod of modifiedNodes) {
    if (!mod || typeof mod !== 'object') continue;
    const slug = mod.slug;
    const existing = entryMap.get(slug) || (slug ? entryMap.get(String(slug).toLowerCase()) : null);
    if (!existing) {
      results.errors.push(`Memory slug '${slug}' not found on disk.`);
      continue;
    }
    if (existing.layerKey === 'team') {
      results.errors.push(`Cannot directly modify read-only Team memory '${slug}'; create an override in Private/Workspace or promote via /kc-promote.`);
      continue;
    }
    const filePath = existing.file || existing.path;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      if (mod.domain) parsed.frontmatter.domain = String(mod.domain).trim().toLowerCase();
      if (mod.type) parsed.frontmatter.type = mod.type === 'personal-preference' ? 'preference' : mod.type;
      if (mod.description) {
        parsed.frontmatter.description = mod.description;
        delete parsed.frontmatter.trigger;
      }
      if (mod.verified) parsed.frontmatter.verified = mod.verified;

      const newContent = serializeYamlFrontmatter(parsed.frontmatter, parsed.body);
      atomicWriteFileSync(filePath, newContent, 'utf8');
      results.nodesUpdated++;
    } catch (err) {
      results.errors.push(`Failed to update node '${slug}': ${err.message}`);
    }
  }

  // 2. Add links (edges)
  for (const link of addedLinks) {
    if (!link || typeof link !== 'object') continue;
    const sourceSlug = typeof link.source === 'object' ? (link.source?.id || link.source?.slug) : link.source;
    const targetSlug = typeof link.target === 'object' ? (link.target?.id || link.target?.slug) : link.target;
    const relType = link.type || 'related';
    const targetClean = String(targetSlug || '').trim().replace(/\.md$/i, '');
    if (!sourceSlug || !targetClean) continue;

    const sourceEntry = entryMap.get(sourceSlug) || entryMap.get(String(sourceSlug).toLowerCase());
    if (!sourceEntry) {
      results.errors.push(`Source memory '${sourceSlug}' not found.`);
      continue;
    }
    if (sourceEntry.layerKey === 'team') {
      results.errors.push(`Cannot add links from read-only Team memory '${sourceSlug}'; create an override in Private/Workspace or promote via /kc-promote.`);
      continue;
    }
    if (sourceEntry.slug.toLowerCase() === targetClean.toLowerCase()) {
      continue;
    }

    const sourceFilePath = sourceEntry.file || sourceEntry.path;
    try {
      const raw = fs.readFileSync(sourceFilePath, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      let changed = false;
      if (relType === 'overrides') {
        const existingOverrides = parseInlineArrayOrList(parsed.frontmatter.overrides);
        if (!existingOverrides.some(o => String(o).trim().toLowerCase() === targetClean.toLowerCase())) {
          existingOverrides.push(targetClean);
          parsed.frontmatter.overrides = Array.isArray(parsed.frontmatter.overrides)
            ? existingOverrides
            : (existingOverrides.length === 1 ? existingOverrides[0] : existingOverrides.join(', '));
          changed = true;
        }
      } else {
        const related = Array.isArray(parsed.frontmatter.related) ? [...parsed.frontmatter.related] : [];
        if (!related.some(r => String(r).toLowerCase() === targetClean.toLowerCase())) {
          related.push(targetClean);
          parsed.frontmatter.related = related;
          changed = true;
        }
      }
      if (changed) {
        const newContent = serializeYamlFrontmatter(parsed.frontmatter, parsed.body);
        atomicWriteFileSync(sourceFilePath, newContent, 'utf8');
        results.linksAdded++;
      }
    } catch (err) {
      results.errors.push(`Failed to add link from '${sourceSlug}' to '${targetSlug}': ${err.message}`);
    }
  }

  // 3. Remove links
  for (const link of removedLinks) {
    if (!link || typeof link !== 'object') continue;
    const sourceSlug = typeof link.source === 'object' ? (link.source?.id || link.source?.slug) : link.source;
    const targetSlug = typeof link.target === 'object' ? (link.target?.id || link.target?.slug) : link.target;
    const relType = link.type || 'related';
    const targetClean = String(targetSlug || '').trim().replace(/\.md$/i, '').toLowerCase();
    if (!sourceSlug || !targetClean) continue;

    const sourceEntry = entryMap.get(sourceSlug) || entryMap.get(String(sourceSlug).toLowerCase());
    if (!sourceEntry) continue;
    if (sourceEntry.layerKey === 'team') {
      results.errors.push(`Cannot remove links from read-only Team memory '${sourceSlug}'; Team layer is read-only locally.`);
      continue;
    }

    const sourceFilePath = sourceEntry.file || sourceEntry.path;
    try {
      const raw = fs.readFileSync(sourceFilePath, 'utf8');
      const parsed = parseYamlFrontmatter(raw);
      let changed = false;
      if (relType === 'overrides') {
        if (parsed.frontmatter.overrides) {
          const overridesList = parseInlineArrayOrList(parsed.frontmatter.overrides);
          const remaining = overridesList.filter(o => stripMdExt(o).toLowerCase() !== targetClean);
          if (remaining.length !== overridesList.length) {
            if (remaining.length === 0) {
              delete parsed.frontmatter.overrides;
            } else {
              parsed.frontmatter.overrides = Array.isArray(parsed.frontmatter.overrides) ? remaining : remaining.join(', ');
            }
            changed = true;
          }
        }
      } else if (parsed.frontmatter.related) {
        const relatedList = parseInlineArrayOrList(parsed.frontmatter.related);
        const remaining = relatedList.filter(s => stripMdExt(s).toLowerCase() !== targetClean);
        if (remaining.length !== relatedList.length) {
          parsed.frontmatter.related = remaining;
          changed = true;
        }
      }
      if (changed) {
        const newContent = serializeYamlFrontmatter(parsed.frontmatter, parsed.body);
        atomicWriteFileSync(sourceFilePath, newContent, 'utf8');
        results.linksRemoved++;
      }
    } catch (err) {
      results.errors.push(`Failed to remove link: ${err.message}`);
    }
  }

  return {
    ok: results.errors.length === 0,
    success: results.errors.length === 0,
    ...results
  };
}
