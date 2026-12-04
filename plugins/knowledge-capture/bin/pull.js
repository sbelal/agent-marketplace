#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getGitExecEnv } from '../mcp-server/core/storage-paths.js';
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
    console.log(`${label} clone not found. Initializing clone from ${cleanUrl}...`);
    try {
      fs.mkdirSync(path.dirname(repoDir), { recursive: true });
      execFileSync('git', ['clone', '--', cleanUrl, repoDir], { stdio: 'inherit', env: gitEnv });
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
    if (!hasUpstream) {
      try {
        execFileSync('git', ['branch', `--set-upstream-to=origin/${branch}`, branch], { cwd: repoDir, stdio: 'ignore', env: gitEnv });
      } catch {}
    }

    console.log(`Executing git pull --ff-only on branch '${branch}'...`);
    const out = execFileSync('git', ['pull', '--ff-only'], {
      cwd: repoDir,
      encoding: 'utf8',
      timeout: 15000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe']
    });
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
    if ((a === '--workspace' || a === '-w') && i + 1 < rawArgs.length) {
      workspaceRoot = path.resolve(rawArgs[++i]);
    } else if (a.startsWith('--workspace=')) {
      workspaceRoot = path.resolve(a.slice('--workspace='.length));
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
        const inactiveRepo = (settings.teamRepos || []).find(r => r.slug.toLowerCase() === specificSlug.toLowerCase());
        if (inactiveRepo) {
          if (inactiveRepo._legacyRoot && !fs.existsSync(path.join(paths.teamDir, inactiveRepo.slug))) {
            const legacyExcludeDirs = (settings.teamRepos || [])
              .filter(r => r && r.slug && !r._legacyRoot && r.slug.toLowerCase() !== 'default')
              .map(r => path.join(paths.teamDir, r.slug));
            console.log(`Notice: Team repository '${specificSlug}' is configured (legacy root) and currently inactive in settings. Pulling updates...`);
            const res = pullSingleRepo(paths.teamDir, `Team Memory [${inactiveRepo.slug}]`, inactiveRepo.url, { excludeDirs: legacyExcludeDirs });
            if (res !== 0) exitCode = res;
          } else if (!/^[a-z0-9_-]+$/i.test(inactiveRepo.slug)) {
            console.error(`Error: Invalid team repository slug '${inactiveRepo.slug}'.`);
            exitCode = 1;
          } else {
            const resolvedTeamRoot = path.resolve(paths.teamDir);
            const inactiveDir = path.resolve(resolvedTeamRoot, inactiveRepo.slug);
            const rel = path.relative(resolvedTeamRoot, inactiveDir);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
              console.error(`Error: Team repository path '${inactiveDir}' escapes team directory.`);
              exitCode = 1;
            } else {
              console.log(`Notice: Team repository '${specificSlug}' is configured but currently inactive in settings. Pulling updates...`);
              const res = pullSingleRepo(inactiveDir, `Team Memory [${inactiveRepo.slug}]`, inactiveRepo.url);
              if (res !== 0) exitCode = res;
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
