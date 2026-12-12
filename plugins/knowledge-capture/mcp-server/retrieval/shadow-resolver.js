import fs from 'node:fs';
import path from 'node:path';
import { resolveStoragePaths, stripMdExt } from '../core/storage-paths.js';
import { parseYamlFrontmatter, parseInlineArrayOrList, parseBooleanFlag } from '../core/yaml-parser.js';

function coerceScalarString(val, fallback = '') {
  if (val === undefined || val === null) return fallback;
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? fallback : val.toISOString().slice(0, 10);
  if (Array.isArray(val)) return val.map(v => coerceScalarString(v, '')).filter(Boolean).join(', ') || fallback;
  return fallback;
}

export function findMarkdownFiles(dirPath, options = {}) {
  if (!fs.existsSync(dirPath)) {
    return [];
  }

  const { excludeDirs = null, excludeNestedGitRepos = false } = options || {};
  const excludedSet = new Set();
  if (excludeDirs) {
    for (const d of excludeDirs) {
      if (d) excludedSet.add(path.resolve(String(d)));
    }
  }

  const results = [];
  function scan(currentDir) {
    try {
      const entries = fs.readdirSync(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          if (!entry.name.startsWith('.') && entry.name !== 'node_modules') {
            const resolvedSub = path.resolve(fullPath);
            if (excludedSet.has(resolvedSub)) continue;
            if (excludeNestedGitRepos && fs.existsSync(path.join(resolvedSub, '.git'))) continue;
            scan(fullPath);
          }
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          results.push(fullPath);
        }
      }
    } catch {}
  }
  scan(dirPath);
  return results.sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
}

/**
 * Scans memory directories across layers in precedence order: Workspace > Private > Team.
 * Supports multi-team repositories dynamically from settings.json.
 */
export function scanLayerEntries(workspaceRoot, targetLayer = 'all') {
  const paths = resolveStoragePaths(workspaceRoot);
  const layersToScan = [];

  const normalized = (targetLayer || 'all').toLowerCase();
  if (normalized === 'all' || normalized === 'workspace') {
    layersToScan.push({ name: 'Workspace', key: 'workspace', dir: paths.workspaceDir });
  }
  if (normalized === 'all' || normalized === 'private') {
    layersToScan.push({ name: 'Private', key: 'private', dir: paths.privateDir });
  }
  const targetTeamSlug = normalized.startsWith('team/')
    ? normalized.slice(5)
    : (normalized !== 'all' && normalized !== 'team' && normalized !== 'workspace' && normalized !== 'private' ? normalized : null);

  if (normalized === 'all' || normalized === 'team' || targetTeamSlug) {
    // Scan active team repositories
    if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
      for (const tRepo of paths.activeTeamDirs) {
        if (targetTeamSlug && tRepo.slug.toLowerCase() !== targetTeamSlug.toLowerCase()) continue;
        layersToScan.push({
          name: `Team (${tRepo.slug})`,
          key: 'team',
          teamSlug: tRepo.slug,
          dir: tRepo.dir,
          excludeDirs: tRepo.excludeDirs || null,
          excludeNestedGitRepos: Boolean(tRepo.excludeNestedGitRepos)
        });
      }
    } else if (!paths.settings?.teamRepos || paths.settings.teamRepos.length === 0) {
      if (!targetTeamSlug || targetTeamSlug === 'default') {
        layersToScan.push({ name: 'Team', key: 'team', teamSlug: 'default', dir: paths.teamDir });
      }
    }
  }

  const allEntries = [];
  const activeEntries = [];
  const shadowedEntries = [];

  const seenSlugs = new Map(); // slug -> { byLayer, bySlug }
  const overriddenSlugs = new Map(); // targetSlug -> { byLayer, bySlug }

  for (const layer of layersToScan) {
    const files = findMarkdownFiles(layer.dir, {
      excludeDirs: layer.excludeDirs,
      excludeNestedGitRepos: layer.excludeNestedGitRepos
    });
    const layerParsed = [];

    for (const file of files) {
      const base = stripMdExt(file);
      if (base.toUpperCase() === 'README') continue;

      try {
        const content = fs.readFileSync(file, 'utf8');
        const parsed = parseYamlFrontmatter(content);
        const slug = stripMdExt(
          coerceScalarString(parsed.frontmatter.name) || coerceScalarString(parsed.frontmatter.slug) || base
        ) || base;
        const type = coerceScalarString(parsed.frontmatter.type, 'general').trim() || 'general';
        const domain = (coerceScalarString(parsed.frontmatter.domain, 'general').trim() || 'general').toLowerCase();
        const overridesRaw = parsed.frontmatter.overrides || '';
        const overridesList = parseInlineArrayOrList(overridesRaw).map(s => stripMdExt(s)).filter(Boolean);
        const related = parseInlineArrayOrList(parsed.frontmatter.related).map(s => stripMdExt(s)).filter(Boolean);
        const verified = coerceScalarString(parsed.frontmatter.verified, '');
        const alwaysLoad = parseBooleanFlag(parsed.frontmatter.always_load);
        const rawTrigger =
          coerceScalarString(parsed.frontmatter.description) ||
          coerceScalarString(parsed.frontmatter.trigger) ||
          '';
        const trigger = rawTrigger || 'General guideline';

        const entry = {
          layer: layer.name,
          layerKey: layer.key,
          teamSlug: layer.teamSlug || null,
          slug,
          type,
          domain,
          alwaysLoad,
          overrides: overridesList.join(', '),
          overridesList,
          related,
          verified,
          rawTrigger,
          trigger,
          file,
          frontmatter: parsed.frontmatter
        };

        allEntries.push(entry);
        layerParsed.push(entry);
      } catch {}
    }

    // Stage overrides per layer so alphabetical filename order never creates order-dependent intra-layer shadowing
    const layerOverrides = [];
    for (const entry of layerParsed) {
      const slugKey = entry.slug.toLowerCase();
      const directShadow = seenSlugs.get(slugKey);
      const overrideShadow = overriddenSlugs.get(slugKey);

      if (directShadow || overrideShadow) {
        const shadowedBy = directShadow || overrideShadow;
        shadowedEntries.push({
          ...entry,
          shadowedByLayer: shadowedBy.byLayer,
          shadowedBySlug: shadowedBy.bySlug
        });
        continue;
      }

      activeEntries.push(entry);
      seenSlugs.set(slugKey, { byLayer: entry.layer, bySlug: entry.slug });
      for (const target of entry.overridesList) {
        const targetKey = target.toLowerCase();
        if (targetKey && targetKey !== slugKey) {
          layerOverrides.push({ targetKey, byLayer: entry.layer, bySlug: entry.slug });
        }
      }
    }
    for (const ov of layerOverrides) {
      if (!overriddenSlugs.has(ov.targetKey)) {
        overriddenSlugs.set(ov.targetKey, { byLayer: ov.byLayer, bySlug: ov.bySlug });
      }
    }
  }

  return { allEntries, activeEntries, shadowedEntries };
}
