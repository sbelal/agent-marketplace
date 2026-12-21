#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

function runCmd(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
}

function git(repoPath, ...args) {
  return runCmd('git', args, repoPath);
}

function isGitRepo(dirPath) {
  try {
    return fs.existsSync(path.join(dirPath, '.git'));
  } catch {
    return false;
  }
}

export function discoverRepos(inputPaths = [], roots = []) {
  const candidates = [];
  for (const p of inputPaths) {
    if (p && String(p).trim()) {
      candidates.push(path.resolve(String(p).trim()));
    }
  }
  for (const root of roots) {
    if (!root || !String(root).trim()) continue;
    const absRoot = path.resolve(String(root).trim());
    if (!fs.existsSync(absRoot)) continue;
    if (isGitRepo(absRoot)) {
      candidates.push(absRoot);
    }
    for (const ent of fs.readdirSync(absRoot, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        const sub = path.join(absRoot, ent.name);
        if (isGitRepo(sub)) candidates.push(sub);
      }
    }
  }
  if (candidates.length === 0) {
    const cwd = process.cwd();
    if (isGitRepo(cwd)) {
      candidates.push(cwd);
    } else if (fs.existsSync(cwd)) {
      for (const ent of fs.readdirSync(cwd, { withFileTypes: true })) {
        if (ent.isDirectory()) {
          const sub = path.join(cwd, ent.name);
          if (isGitRepo(sub)) candidates.push(sub);
        }
      }
    }
  }

  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    let key = c;
    try {
      key = fs.realpathSync(c);
    } catch {
      key = c;
    }
    const norm = process.platform === 'win32' ? key.toLowerCase() : key;
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(c);
    }
  }
  return out;
}

function listLocalBranches(repoPath) {
  const res = git(repoPath, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/');
  if (!res.ok || !res.stdout) return [];
  return res.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function listWorktreeBranches(repoPath, excludeCurrentDir) {
  const res = git(repoPath, 'worktree', 'list', '--porcelain');
  if (!res.ok || !res.stdout) return new Set();
  const locked = new Set();
  let curWtPath = '';
  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      curWtPath = line.slice('worktree '.length).trim();
    } else if (line.startsWith('branch refs/heads/')) {
      const br = line.slice('branch refs/heads/'.length).trim();
      if (path.resolve(curWtPath) !== path.resolve(excludeCurrentDir)) {
        locked.add(br);
      }
    }
  }
  return locked;
}

function resolveDefaultBranch(repoPath, localBranches, currentBranch) {
  const sym = git(repoPath, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  if (sym.ok && sym.stdout.startsWith('origin/')) {
    const candidate = sym.stdout.slice('origin/'.length).trim();
    if (localBranches.includes(candidate)) {
      return candidate;
    }
  }
  if (localBranches.includes('main')) return 'main';
  if (localBranches.includes('master')) return 'master';
  if (sym.ok && sym.stdout.startsWith('origin/')) {
    return sym.stdout.slice('origin/'.length).trim();
  }
  return currentBranch || 'main';
}

function fetchMergedPRBranches(repoPath) {
  const res = runCmd(
    'gh',
    ['pr', 'list', '--state', 'merged', '--limit', '200', '--json', 'headRefName,headRefOid'],
    repoPath
  );
  if (!res.ok || !res.stdout) return new Map();
  try {
    const arr = JSON.parse(res.stdout);
    if (!Array.isArray(arr)) return new Map();
    const map = new Map();
    for (const item of arr) {
      const refName = typeof item?.headRefName === 'string' ? item.headRefName.trim() : '';
      const refOid = typeof item?.headRefOid === 'string' ? item.headRefOid.trim().toLowerCase() : '';
      if (!refName || !/^[0-9a-f]{7,64}$/.test(refOid)) continue;
      if (!map.has(refName)) map.set(refName, new Set());
      map.get(refName).add(refOid);
    }
    return map;
  } catch {
    return new Map();
  }
}

function isBranchTipMergedInPR(repoPath, branchName, mergedOids) {
  if (!mergedOids || typeof mergedOids[Symbol.iterator] !== 'function') return false;
  const oids = Array.from(mergedOids)
    .map(v => (typeof v === 'string' ? v.trim().toLowerCase() : ''))
    .filter(v => /^[0-9a-f]{7,64}$/.test(v));
  if (oids.length === 0) return false;

  const tipRes = git(repoPath, 'rev-parse', '--verify', `refs/heads/${branchName}`);
  if (!tipRes.ok || !tipRes.stdout) return false;
  const localTip = tipRes.stdout.trim().toLowerCase();
  if (!localTip) return false;

  if (oids.includes(localTip)) return true;
  for (const oid of oids) {
    const anc = git(repoPath, 'merge-base', '--is-ancestor', localTip, oid);
    if (anc.ok) return true;
  }
  return false;
}

export function syncSingleRepo(repoPath, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const includeSquashMerged = Boolean(options.includeSquashMerged);

  if (!isGitRepo(repoPath)) {
    return {
      repo: repoPath,
      status: 'not_a_git_repo',
      defaultBranch: null,
      currentBranch: null,
      remainingBranches: [],
      deletedBranches: [],
      wouldDeleteBranches: [],
      head: '',
      error: 'Not a git repository',
    };
  }

  const initialBranchRes = git(repoPath, 'branch', '--show-current');
  const initialBranch = initialBranchRes.ok ? initialBranchRes.stdout : '';
  const initialBranches = listLocalBranches(repoPath);

  const stRes = git(repoPath, 'status', '--porcelain');
  if (!stRes.ok) {
    return {
      repo: repoPath,
      status: 'error',
      defaultBranch: null,
      currentBranch: initialBranch,
      remainingBranches: initialBranches,
      deletedBranches: [],
      wouldDeleteBranches: [],
      head: '',
      error: stRes.stderr || 'Failed to inspect git status',
    };
  }
  if (stRes.stdout.length > 0) {
    const headRes = git(repoPath, 'log', '-1', '--oneline');
    return {
      repo: repoPath,
      status: 'skipped_dirty',
      defaultBranch: resolveDefaultBranch(repoPath, initialBranches, initialBranch),
      currentBranch: initialBranch,
      remainingBranches: initialBranches,
      deletedBranches: [],
      wouldDeleteBranches: [],
      dirtyCount: stRes.stdout.split(/\r?\n/).filter(Boolean).length,
      head: headRes.ok ? headRes.stdout : '',
      error: 'Dirty working tree; skipped without modifying branches',
    };
  }

  const remoteRes = git(repoPath, 'remote');
  const hasOrigin = remoteRes.ok && remoteRes.stdout.split(/\r?\n/).map(s => s.trim()).includes('origin');

  if (!dryRun && hasOrigin) {
    const fetchRes = git(repoPath, 'fetch', '--prune', 'origin');
    if (!fetchRes.ok) {
      const headRes = git(repoPath, 'log', '-1', '--oneline');
      return {
        repo: repoPath,
        status: 'error',
        defaultBranch: resolveDefaultBranch(repoPath, initialBranches, initialBranch),
        currentBranch: initialBranch,
        remainingBranches: initialBranches,
        deletedBranches: [],
        wouldDeleteBranches: [],
        head: headRes.ok ? headRes.stdout : '',
        error: fetchRes.stderr || 'git fetch --prune origin failed',
      };
    }
  }

  const defaultBranch = resolveDefaultBranch(repoPath, listLocalBranches(repoPath), initialBranch);

  if (!dryRun) {
    if (initialBranch !== defaultBranch) {
      const coRes = git(repoPath, 'checkout', defaultBranch);
      if (!coRes.ok) {
        const headRes = git(repoPath, 'log', '-1', '--oneline');
        return {
          repo: repoPath,
          status: 'error',
          defaultBranch,
          currentBranch: initialBranch,
          remainingBranches: listLocalBranches(repoPath),
          deletedBranches: [],
          wouldDeleteBranches: [],
          head: headRes.ok ? headRes.stdout : '',
          error: coRes.stderr || `Failed to checkout ${defaultBranch}`,
        };
      }
    }

    if (hasOrigin) {
      const pullRes = git(repoPath, 'pull', '--ff-only');
      if (!pullRes.ok) {
        const headRes = git(repoPath, 'log', '-1', '--oneline');
        return {
          repo: repoPath,
          status: 'diverged',
          defaultBranch,
          currentBranch: defaultBranch,
          remainingBranches: listLocalBranches(repoPath),
          deletedBranches: [],
          wouldDeleteBranches: [],
          head: headRes.ok ? headRes.stdout : '',
          error: pullRes.stderr || 'git pull --ff-only failed',
        };
      }
    }
  }

  const branchesNow = listLocalBranches(repoPath);
  const worktreeBranches = listWorktreeBranches(repoPath, repoPath);

  const mergedRes = git(repoPath, 'branch', '--merged', defaultBranch);
  const regularMerged = new Set();
  if (mergedRes.ok && mergedRes.stdout) {
    for (const rawLine of mergedRes.stdout.split(/\r?\n/)) {
      const cleaned = rawLine.replace(/^[*+]\s*/, '').trim();
      if (cleaned && cleaned !== defaultBranch && !worktreeBranches.has(cleaned)) {
        regularMerged.add(cleaned);
      }
    }
  }

  const fetchMergedPRBranchesFn = typeof options.fetchMergedPRBranchesFn === 'function'
    ? options.fetchMergedPRBranchesFn
    : fetchMergedPRBranches;
  let squashMergedPRs = new Map();
  const nonDefaultRemaining = branchesNow.filter(
    b => b !== defaultBranch && !regularMerged.has(b) && !worktreeBranches.has(b)
  );
  if (includeSquashMerged && hasOrigin && nonDefaultRemaining.length > 0) {
    const fetched = fetchMergedPRBranchesFn(repoPath);
    if (fetched instanceof Map) {
      squashMergedPRs = fetched;
    }
  }

  const deletedBranches = [];
  const wouldDeleteBranches = [];

  for (const br of branchesNow) {
    if (br === defaultBranch || worktreeBranches.has(br)) continue;
    if (regularMerged.has(br)) {
      if (dryRun) {
        wouldDeleteBranches.push(br);
      } else {
        const del = git(repoPath, 'branch', '-d', br);
        if (del.ok) deletedBranches.push(br);
      }
    } else if (includeSquashMerged && isBranchTipMergedInPR(repoPath, br, squashMergedPRs.get(br))) {
      if (dryRun) {
        wouldDeleteBranches.push(br);
      } else {
        const del = git(repoPath, 'branch', '-D', br);
        if (del.ok) deletedBranches.push(br);
      }
    }
  }

  const finalBranchRes = git(repoPath, 'branch', '--show-current');
  const currentBranch = finalBranchRes.ok ? finalBranchRes.stdout : defaultBranch;
  const remainingBranches = listLocalBranches(repoPath);
  const headRes = git(repoPath, 'log', '-1', '--oneline');

  return {
    repo: repoPath,
    status: dryRun ? 'dry_run' : hasOrigin ? 'synced' : 'synced_no_remote',
    defaultBranch,
    currentBranch,
    remainingBranches,
    deletedBranches,
    wouldDeleteBranches,
    head: headRes.ok ? headRes.stdout : '',
    error: null,
  };
}

export function syncWorkspaceRepos(repoPaths, options = {}) {
  return repoPaths.map(r => syncSingleRepo(r, options));
}

function formatMarkdownTable(results) {
  const lines = [
    '| Repository | Current Branch | Remaining Branches | Deleted Branches | Latest Commit | Status |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
  ];
  for (const r of results) {
    const rem = r.remainingBranches.length ? r.remainingBranches.join(', ') : '-';
    const delList = r.status === 'dry_run'
      ? (r.wouldDeleteBranches.length ? `dry-run: ${r.wouldDeleteBranches.join(', ')}` : 'none')
      : (r.deletedBranches.length ? r.deletedBranches.join(', ') : 'none');
    const note = r.error ? `${r.status} (${r.error.split(/\r?\n/)[0]})` : r.status;
    lines.push(
      `| \`${r.repo}\` | \`${r.currentBranch || '-'}\` | \`${rem}\` | ${delList} | \`${r.head || '-'}\` | ${note} |`
    );
  }
  return lines.join('\n');
}

function main() {
  const { values, positionals } = parseArgs({
    options: {
      roots: { type: 'string', short: 'r', multiple: true, default: [] },
      'dry-run': { type: 'boolean', default: false },
      'include-squash-merged': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });

  const expandedRoots = values.roots.flatMap(v => v.split(',').map(s => s.trim()).filter(Boolean));
  const repos = discoverRepos(positionals, expandedRoots);
  if (repos.length === 0) {
    console.error('No git repositories discovered. Pass repository paths or --roots <dir>.');
    process.exit(1);
  }

  const results = syncWorkspaceRepos(repos, {
    dryRun: values['dry-run'],
    includeSquashMerged: values['include-squash-merged'],
  });

  if (values.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log(formatMarkdownTable(results));
  }

  const hasFatal = results.some(r => r.status === 'error' || r.status === 'diverged');
  if (hasFatal) process.exit(2);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main();
}
