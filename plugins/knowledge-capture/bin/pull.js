#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getGitExecEnv, resolveLegacyRootDir } from '../mcp-server/core/storage-paths.js';
import { parsePorcelainZ, filterDirtyEntriesForSubdirs } from '../mcp-server/core/memory-store.js';

/**
 * CLI Utility: Pull latest memory updates from Git upstream (Cross-platform, Multi-Team Support)
 */

export function validateSafeGitUrl(url) {
  if (url && String(url).trim().startsWith('-')) {
    throw new Error('Invalid repository URL: must not start with "-".');
  }
}

function detectDefaultBranch(repoDir) {
  const gitEnv = getGitExecEnv();
  try {
    const sym = execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', '--short'], {
      cwd: repoDir,
      encoding: 'utf8',
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (sym) return sym.replace(/^origin\//, '');
  } catch {}
  try {
    const branches = execFileSync('git', ['branch', '--list', 'main', 'master'], {
      cwd: repoDir,
      encoding: 'utf8',
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (branches.includes('master') && !branches.includes('main')) {
      return 'master';
    }
  } catch {}
  return 'main';
}

export function pullSingleRepo(repoDir, label, repoUrl, options = {}) {
  console.log(`=== Pulling ${label} (${repoDir}) ===`);
  if (!repoUrl) {
    console.log(`Notice: Repository URL is not configured for ${label}.`);
    return 0;
  }
  const cleanUrl = String(repoUrl).trim();
  try {
    validateSafeGitUrl(cleanUrl);
  } catch (err) {
    console.error(`Error pulling ${label}: ${err.message}`);
    return 1;
  }

  const excludeDirs = options?.excludeDirs || [];
  const gitEnv = getGitExecEnv();

  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    if (fs.existsSync(repoDir) && fs.readdirSync(repoDir).length > 0) {
      console.error(`Error pulling ${label}: '${repoDir}' already exists with local files and is not a Git repository. Move/back up existing files or run /kc-init first.`);
      return 1;
    }
    console.log(`${label} clone not found. Initializing clone from ${cleanUrl}...`);
    try {
      fs.mkdirSync(path.dirname(repoDir), { recursive: true });
      execFileSync('git', ['clone', '--', cleanUrl, repoDir], { stdio: 'inherit', timeout: 30000, env: gitEnv });
      console.log(`${label} cloned successfully.`);
      return 0;
    } catch (err) {
      console.error(`Error cloning ${label}: ${err.message}`);
      return 1;
    }
  }

  try {
    const dirtyRaw = execFileSync('git', ['status', '--porcelain', '-z'], {
      cwd: repoDir,
      encoding: 'utf8',
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const dirtyEntries = filterDirtyEntriesForSubdirs(repoDir, parsePorcelainZ(dirtyRaw), excludeDirs);
    if (dirtyEntries.length > 0) {
      console.error(`Error: ${label} working copy has uncommitted changes. Stash or commit before pulling:`);
      console.error(dirtyEntries.map(e => e.raw).join('\n'));
      return 1;
    }

    let branch = '';
    try {
      branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: repoDir,
        encoding: 'utf8',
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
    } catch {}
    if (!branch) {
      try {
        branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], {
          cwd: repoDir,
          encoding: 'utf8',
          env: gitEnv,
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
      } catch {}
    }
    if (branch === 'HEAD') {
      console.error(`Error pulling ${label}: repository is in detached HEAD state. Check out a branch before pulling.`);
      return 1;
    }
    if (!branch) {
      branch = detectDefaultBranch(repoDir);
    }
    if (branch.startsWith('promote/') || branch.startsWith('adr/')) {
      const baseBranch = detectDefaultBranch(repoDir);
      console.warn(`Warning: ${label} is currently on a promotion branch: '${branch}'.`);
      console.warn(`Run 'git -C "${repoDir}" checkout ${baseBranch}' before pulling upstream updates.`);
      return 1;
    }

    let hasUpstream = false;
    try {
      execFileSync('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
        cwd: repoDir,
        env: gitEnv,
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      hasUpstream = true;
    } catch {}

    const pullArgs = hasUpstream ? ['pull', '--ff-only'] : ['pull', '--ff-only', 'origin', branch];
    console.log(`Executing git ${pullArgs.join(' ')} on branch '${branch}'...`);
    const out = execFileSync('git', pullArgs, {
      cwd: repoDir,
      encoding: 'utf8',
      timeout: 15000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (!hasUpstream) {
      try {
        execFileSync('git', ['branch', `--set-upstream-to=origin/${branch}`, branch], { cwd: repoDir, stdio: 'ignore', env: gitEnv });
      } catch {}
    }
    console.log(out.trim());
    return 0;
  } catch (err) {
    console.error(`Error pulling ${label}: ${err.message}`);
    return 1;
  }
}

function main() {
  let workspaceRoot = process.cwd();
  const posArgs = [];
  const rawArgs = process.argv.slice(2);
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (a === '--help' || a === '-h') {
      console.log('Usage: node bin/pull.js [team|private|all|<team-slug>] [--workspace <path>]');
      process.exit(0);
    } else if (a === '--workspace' || a === '-w') {
      if (i + 1 >= rawArgs.length || !rawArgs[i + 1] || rawArgs[i + 1].startsWith('-')) {
        console.error(`Error: Missing path value for ${a}.`);
        process.exit(1);
      }
      workspaceRoot = path.resolve(rawArgs[++i]);
    } else if (a.startsWith('--workspace=') || a.startsWith('-w=')) {
      const val = a.slice(a.indexOf('=') + 1);
      if (!val) {
        console.error(`Error: Missing path value for ${a}.`);
        process.exit(1);
      }
      workspaceRoot = path.resolve(val);
    } else if (a.startsWith('-')) {
      console.error(`Error: Unknown flag '${a}'.`);
      process.exit(1);
    } else {
      posArgs.push(a);
    }
  }

  const paths = resolveStoragePaths(workspaceRoot);
  const settings = paths.settings || {};

  const target = posArgs[0] || 'team'; // 'team', 'private', 'all', or specific team slug
  const specificSlug = target === 'team'
    ? (posArgs[1] || null)
    : (target !== 'private' && target !== 'all' ? target : null);

  let exitCode = 0;

  const shouldPullTeam = target === 'team' || target === 'all' || Boolean(specificSlug);

  if (shouldPullTeam) {
    if (specificSlug) {
      const targets = (paths.activeTeamDirs || []).filter(t => t.slug.toLowerCase() === specificSlug.toLowerCase());
      if (targets.length === 0) {
        const inactiveRepo = (settings.teamRepos || []).find(
          r => r && typeof r.slug === 'string' && r.slug.toLowerCase() === specificSlug.toLowerCase()
        );
        if (inactiveRepo) {
          if (!/^[a-z0-9_-]+$/i.test(inactiveRepo.slug)) {
            console.error(`Error: Invalid team repository slug '${inactiveRepo.slug}'.`);
            exitCode = 1;
          } else {
            const { dir: inactiveDir, usesLegacyRoot } = resolveLegacyRootDir(paths.teamDir, inactiveRepo);
            if (usesLegacyRoot) {
              const legacyExcludeDirs = (settings.teamRepos || [])
                .filter(r => r && typeof r.slug === 'string' && !resolveLegacyRootDir(paths.teamDir, r).usesLegacyRoot)
                .map(r => path.join(paths.teamDir, r.slug));
              console.log(`Notice: Team repository '${specificSlug}' is configured (legacy root) and currently inactive in settings. Pulling updates...`);
              const res = pullSingleRepo(paths.teamDir, `Team Memory [${inactiveRepo.slug}]`, inactiveRepo.url, { excludeDirs: legacyExcludeDirs });
              if (res !== 0) exitCode = res;
            } else {
              const resolvedTeamRoot = path.resolve(paths.teamDir);
              const rel = path.relative(resolvedTeamRoot, path.resolve(inactiveDir));
              if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
                console.error(`Error: Team repository path '${inactiveDir}' escapes team directory.`);
                exitCode = 1;
              } else {
                console.log(`Notice: Team repository '${specificSlug}' is configured but currently inactive in settings. Pulling updates...`);
                const res = pullSingleRepo(inactiveDir, `Team Memory [${inactiveRepo.slug}]`, inactiveRepo.url);
                if (res !== 0) exitCode = res;
              }
            }
          }
        } else {
          console.error(`Error: Team repository with slug '${specificSlug}' not found in settings.`);
          exitCode = 1;
        }
      } else {
        for (const tRepo of targets) {
          const res = pullSingleRepo(tRepo.dir, `Team Memory [${tRepo.slug}]`, tRepo.url, { excludeDirs: tRepo.excludeDirs || [] });
          if (res !== 0) exitCode = res;
          console.log('');
        }
      }
    } else if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
      for (const tRepo of paths.activeTeamDirs) {
        const res = pullSingleRepo(tRepo.dir, `Team Memory [${tRepo.slug}]`, tRepo.url, { excludeDirs: tRepo.excludeDirs || [] });
        if (res !== 0) exitCode = res;
        console.log('');
      }
    } else if (settings.teamRepos && settings.teamRepos.length > 0) {
      console.log('=== Team Memory Layer ===\nNotice: All configured team repositories are currently inactive in settings.json.\n');
    } else if (settings.teamRepoUrl) {
      const res = pullSingleRepo(paths.teamDir, 'Team Memory Layer', settings.teamRepoUrl);
      if (res !== 0) exitCode = res;
      console.log('');
    } else {
      console.log('=== Team Memory Layer ===\nNotice: Team memory repository URL is not configured in settings.json.\n');
    }
  }

  if (target === 'private' || target === 'all') {
    const res = pullSingleRepo(paths.privateDir, 'Private Memory Layer', settings?.privateRepoUrl);
    if (res !== 0) exitCode = res;
    console.log('');
  }

  process.exit(exitCode);
}

let isDirectCli = false;
try {
  isDirectCli = Boolean(
    process.argv[1] &&
    fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  );
} catch {
  isDirectCli = false;
}

if (isDirectCli) {
  main();
}
