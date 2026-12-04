import fs from 'node:fs';
import path from 'node:path';
import { resolveStoragePaths, getStorageDir, getSettings, GIT_EXEC_ENV, stripMdExt } from './storage-paths.js';
import { findMarkdownFiles } from '../retrieval/shadow-resolver.js';
import { parseYamlFrontmatter, serializeYamlFrontmatter } from './yaml-parser.js';
import { atomicWriteFileSync } from './memory-store.js';

/**
 * Unified Layer Provider Pattern (Decoupling Filesystem & Multi-Team Routing from Memory Operations).
 * Provides a uniform interface across Workspace, Private, and multi-team repositories.
 */
function isRegularFileContainedInDir(dir, filePath) {
  try {
    const lstat = fs.lstatSync(filePath);
    if (!lstat.isFile() || lstat.isSymbolicLink()) return false;
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(filePath);
    const rel = path.relative(realDir, realFile);
    return Boolean(rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function findFileCaseInsensitive(dir, fileName) {
  if (!fs.existsSync(dir)) return null;
  const directPath = path.join(dir, fileName);
  if (isRegularFileContainedInDir(dir, directPath)) {
    return directPath;
  }
  try {
    const target = fileName.toLowerCase();
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const match = entries.find(e => e.isFile() && !e.isSymbolicLink() && e.name.toLowerCase() === target);
    if (!match) return null;
    const candidate = path.join(dir, match.name);
    return isRegularFileContainedInDir(dir, candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function readCanonicalSlugFromFile(filePath, fallbackBase) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const parsed = parseYamlFrontmatter(content);
    const fmSlugRaw = parsed.frontmatter.name || parsed.frontmatter.slug || '';
    if (typeof fmSlugRaw === 'string' && fmSlugRaw.trim()) {
      return fmSlugRaw.trim().replace(/\.md$/i, '');
    }
  } catch {}
  return fallbackBase;
}

function findFileInLayerDir(dir, cleanSlug, scanOpts = {}) {
  if (!cleanSlug || cleanSlug.toUpperCase() === 'README') return null;

  const lowerTarget = cleanSlug.toLowerCase();
  let flatFallback = null;
  const flatMatch = findFileCaseInsensitive(dir, `${cleanSlug}.md`);
  if (flatMatch) {
    const base = stripMdExt(flatMatch);
    if (base.toUpperCase() === 'README') return null;
    const canonical = readCanonicalSlugFromFile(flatMatch, base);
    if (canonical.toLowerCase() === lowerTarget) {
      return { path: flatMatch, slug: canonical };
    }
    flatFallback = { path: flatMatch, slug: canonical };
  }

  const allMd = findMarkdownFiles(dir, scanOpts);
  for (const filePath of allMd) {
    const base = stripMdExt(filePath);
    if (base.toUpperCase() === 'README') continue;
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const parsed = parseYamlFrontmatter(content);
      const rawSlug = parsed.frontmatter.name || parsed.frontmatter.slug || '';
      const fmSlug = typeof rawSlug === 'string' ? rawSlug.trim().replace(/\.md$/i, '') : '';
      if (fmSlug && fmSlug.toLowerCase() === lowerTarget) {
        return { path: filePath, slug: fmSlug };
      }
    } catch {}
  }

  if (flatFallback) {
    return flatFallback;
  }

  for (const filePath of allMd) {
    const base = stripMdExt(filePath);
    if (base.toUpperCase() === 'README') continue;
    if (base.toLowerCase() === lowerTarget) {
      return { path: filePath, slug: readCanonicalSlugFromFile(filePath, base) };
    }
  }

  return null;
}

export class LayerProvider {
  constructor(workspaceRoot = process.cwd()) {
    this.workspaceRoot = workspaceRoot;
    this.paths = resolveStoragePaths(workspaceRoot);
    this.settings = getSettings(this.paths.baseDir);
  }

  getWorkspaceDir() {
    return this.paths.workspaceDir;
  }

  getPrivateDir() {
    return this.paths.privateDir;
  }

  getTeamBaseDir() {
    return this.paths.teamDir;
  }

  /**
   * Returns list of all active layer descriptors.
   * Order reflects precedence: Workspace > Private > Team.
   */
  getActiveLayers() {
    const layers = [
      {
        key: 'workspace',
        name: 'Workspace',
        dir: this.paths.workspaceDir,
        isGit: fs.existsSync(path.join(this.workspaceRoot, '.git')),
        isWritable: true,
        scope: 'workspace'
      },
      {
        key: 'private',
        name: 'Private',
        dir: this.paths.privateDir,
        isGit: fs.existsSync(path.join(this.paths.privateDir, '.git')),
        isWritable: true,
        scope: 'global'
      }
    ];

    if (this.paths.activeTeamDirs && this.paths.activeTeamDirs.length > 0) {
      for (const tRepo of this.paths.activeTeamDirs) {
        layers.push({
          key: 'team',
          teamSlug: tRepo.slug,
          name: `Team (${tRepo.name || tRepo.slug})`,
          dir: tRepo.dir,
          url: tRepo.url,
          excludeDirs: tRepo.excludeDirs || null,
          excludeNestedGitRepos: Boolean(tRepo.excludeNestedGitRepos),
          isGit: fs.existsSync(path.join(tRepo.dir, '.git')),
          isWritable: false,
          scope: 'global'
        });
      }
    } else if (!this.settings?.teamRepos || this.settings.teamRepos.length === 0) {
      layers.push({
        key: 'team',
        teamSlug: 'default',
        name: 'Team (Default)',
        dir: this.paths.teamDir,
        url: this.settings.teamRepoUrl || '',
        excludeDirs: null,
        excludeNestedGitRepos: true,
        isGit: fs.existsSync(path.join(this.paths.teamDir, '.git')),
        isWritable: false,
        scope: 'global'
      });
    }

    return layers;
  }

  /**
   * Resolves a target team repository directory by slug.
   * If slug is omitted, returns the first active team repo or default team directory.
   */
  resolveTeamRepoDir(teamSlug = null) {
    if (this.paths.activeTeamDirs && this.paths.activeTeamDirs.length > 0) {
      if (teamSlug) {
        const match = this.paths.activeTeamDirs.find(r => r.slug.toLowerCase() === teamSlug.toLowerCase());
        return match ? match.dir : null;
      }
      return this.paths.activeTeamDirs[0].dir;
    }
    if (this.settings?.teamRepos && this.settings.teamRepos.length > 0) {
      return null;
    }
    return (!teamSlug || teamSlug.toLowerCase() === 'default') ? this.paths.teamDir : null;
  }

  /**
   * Finds a memory file on disk given slug and optional layer filter.
   * If layer is 'all', resolves according to precedence: Workspace > Private > Team.
   * In multi-team setups, scans all active team repository directories, or a specific team slug.
   */
  findMemoryFile(slug, targetLayer = 'all') {
    if (!slug) return null;
    const cleanSlug = path.basename(slug.trim()).replace(/\.md$/i, '');
    const normLayer = (targetLayer || 'all').toLowerCase();

    // 1. Workspace
    if (normLayer === 'all' || normLayer === 'workspace') {
      const match = findFileInLayerDir(this.paths.workspaceDir, cleanSlug);
      if (match) {
        return { layer: 'workspace', teamSlug: null, path: match.path, slug: match.slug };
      }
    }

    // 2. Private
    if (normLayer === 'all' || normLayer === 'private') {
      const match = findFileInLayerDir(this.paths.privateDir, cleanSlug);
      if (match) {
        return { layer: 'private', teamSlug: null, path: match.path, slug: match.slug };
      }
    }

    // 3. Team (or specific team repository slug)
    const targetTeamSlug = normLayer.startsWith('team/')
      ? normLayer.slice(5)
      : (normLayer !== 'all' && normLayer !== 'team' && normLayer !== 'workspace' && normLayer !== 'private' ? normLayer : null);

    if (normLayer === 'all' || normLayer === 'team' || targetTeamSlug) {
      if (this.paths.activeTeamDirs && this.paths.activeTeamDirs.length > 0) {
        for (const tRepo of this.paths.activeTeamDirs) {
          if (targetTeamSlug && tRepo.slug.toLowerCase() !== targetTeamSlug) continue;
          const match = findFileInLayerDir(tRepo.dir, cleanSlug, {
            excludeDirs: tRepo.excludeDirs || null,
            excludeNestedGitRepos: Boolean(tRepo.excludeNestedGitRepos)
          });
          if (match) {
            return { layer: 'team', teamSlug: tRepo.slug, path: match.path, slug: match.slug };
          }
        }
      } else if ((!this.settings?.teamRepos || this.settings.teamRepos.length === 0) && (!targetTeamSlug || targetTeamSlug === 'default')) {
        const match = findFileInLayerDir(this.paths.teamDir, cleanSlug);
        if (match) {
          return { layer: 'team', teamSlug: 'default', path: match.path, slug: match.slug };
        }
      }
    }

    return null;
  }
}

export function createLayerProvider(workspaceRoot = process.cwd()) {
  return new LayerProvider(workspaceRoot);
}
