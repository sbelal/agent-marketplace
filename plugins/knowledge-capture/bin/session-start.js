#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, execFile } from 'node:child_process';
import {
  getLayerStatistics,
  getAlwaysLoadSummary,
  SIZE_AWARE_SUMMARY_THRESHOLD,
  recordSessionBaseline,
  pruneStaleCaptureGateStates
} from '../mcp-server/memory-service.js';
import { resolveStoragePaths, getHomeDir, getGitExecEnv } from '../mcp-server/core/storage-paths.js';
import { parsePorcelainZ, filterDirtyEntriesForSubdirs } from '../mcp-server/core/memory-store.js';
import { findMarkdownFiles } from '../mcp-server/retrieval/shadow-resolver.js';
import {
  getStdinPayload,
  resolveHookWorkspace,
  detectHookPlatform,
  emitHookMessage,
  flushAndExit
} from './hook-runtime.js';
import { triggerOnnxBackgroundInstall } from './onnx-bootstrap.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pluginRoot = path.dirname(__dirname);

/**
 * SessionStart Lifecycle Hook Handler for Knowledge Capture
 *
 * Runs upon session startup to:
 * 1. Read ~/.gemini/knowledge-capture/settings.json
 * 2. Execute git pull on configured remote repositories (concurrent non-blocking pulls)
 * 3. Count memory entries across Workspace, Private, and Team layers
 * 4. Audit uncommitted changes, active branches, and upstream divergence
 * 5. Output injectSteps system message via stdout complying with the Antigravity hook schema
 */

function safeGitPullAsync(repoDir, excludeDirs = []) {
  return new Promise((resolve) => {
    if (!fs.existsSync(path.join(repoDir, '.git'))) {
      return resolve(false);
    }
    const gitEnv = getGitExecEnv();
    const resolveBranch = (cb) => {
      execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: repoDir,
        encoding: 'utf8',
        timeout: 3000,
        env: gitEnv
      }, (err, branchOut) => {
        if (!err && (branchOut || '').trim()) {
          return cb((branchOut || '').trim());
        }
        execFile('git', ['symbolic-ref', '--short', 'HEAD'], {
          cwd: repoDir,
          encoding: 'utf8',
          timeout: 3000,
          env: gitEnv
        }, (errSym, symOut) => {
          if (errSym) return cb('');
          cb((symOut || '').trim());
        });
      });
    };

    resolveBranch((branch) => {
      if (!branch || branch === 'HEAD') {
        return resolve('failed');
      }
      if (branch.startsWith('promote/') || branch.startsWith('adr/')) {
        return resolve('on-promote-branch');
      }

      execFile('git', ['status', '--porcelain', '-z'], {
        cwd: repoDir,
        encoding: 'utf8',
        timeout: 3000,
        env: gitEnv
      }, (err2, dirtyOut) => {
        if (err2) return resolve('failed');
        const dirty = filterDirtyEntriesForSubdirs(repoDir, parsePorcelainZ(dirtyOut || ''), excludeDirs);
        if (dirty.length > 0) {
          return resolve('dirty');
        }

        execFile('git', ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], {
          cwd: repoDir,
          timeout: 2000,
          env: gitEnv
        }, (errUp) => {
          const hasUpstream = !errUp;
          const pullArgs = hasUpstream ? ['pull', '--ff-only'] : ['pull', '--ff-only', 'origin', branch];
          execFile('git', pullArgs, {
            cwd: repoDir,
            encoding: 'utf8',
            timeout: 4000,
            env: gitEnv
          }, (err3) => {
            if (err3) return resolve('failed');
            if (!hasUpstream) {
              execFile('git', ['branch', `--set-upstream-to=origin/${branch}`, branch], {
                cwd: repoDir,
                timeout: 1500,
                env: gitEnv
              }, () => resolve('success'));
            } else {
              resolve('success');
            }
          });
        });
      });
    });
  });
}

function detectDefaultUpstreamRef(repoDir) {
  const gitEnv = getGitExecEnv();
  try {
    const symRef = execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD'], {
      cwd: repoDir,
      timeout: 1000,
      encoding: 'utf8',
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (symRef.startsWith('refs/remotes/')) {
      return symRef.slice('refs/remotes/'.length);
    }
  } catch {}

  for (const candidate of ['origin/main', 'origin/master']) {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', candidate], {
        cwd: repoDir,
        timeout: 1000,
        env: gitEnv,
        stdio: 'ignore'
      });
      return candidate;
    } catch {}
  }
  return null;
}

function compareSemver(v1, v2) {
  if (!v1 || v1 === 'unknown') return 1;
  if (!v2 || v2 === 'unknown') return 0;
  const p1 = String(v1).replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const p2 = String(v2).replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(p1.length, p2.length);
  for (let i = 0; i < len; i++) {
    const a = p1[i] || 0;
    const b = p2[i] || 0;
    if (b > a) return 1;
    if (b < a) return -1;
  }
  return 0;
}

function checkPluginUpdateNotice(pluginRoot, pluginName, homeDir) {
  try {
    const geminiBase = process.env.GEMINI_HOME || path.join(homeDir, '.gemini');
    const cacheFile = path.join(geminiBase, 'config', `.update_check_${pluginName}.json`);
    const gitEnv = getGitExecEnv();
    const now = Date.now();
    let cache = null;
    if (fs.existsSync(cacheFile)) {
      try {
        cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      } catch {}
    }

    // Check at most once per 60 minutes
    if (cache && (now - cache.timestamp < 3600 * 1000)) {
      return cache.hasUpdate ? cache.notice : null;
    }

    let hasUpdate = false;
    let notice = '';

    // Check if plugin is inside a git clone (monorepo source mode)
    const repoGit = path.join(pluginRoot, '..', '..', '.git');
    if (fs.existsSync(repoGit)) {
      try {
        const repoDir = path.dirname(repoGit);
        execFileSync('git', ['fetch', '--quiet', 'origin'], {
          cwd: repoDir,
          timeout: 2000,
          env: gitEnv,
          stdio: ['ignore', 'pipe', 'ignore']
        });
        const upstreamRef = detectDefaultUpstreamRef(repoDir);
        if (upstreamRef) {
          const behind = execFileSync('git', ['rev-list', `HEAD..${upstreamRef}`, '--count'], {
            cwd: repoDir,
            timeout: 1000,
            encoding: 'utf8',
            env: gitEnv,
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim();
          const count = parseInt(behind, 10) || 0;
          if (count > 0) {
            hasUpdate = true;
            notice = `\n> [!NOTE]\n> 🚀 **Plugin Update Available:** ${count} new update(s) available for \`${pluginName}\` (and marketplace plugins).\n> Instruct me: **"Update ${pluginName}"** or **"Update all plugins"** to pull the latest changes.\n`;
          }
        }
      } catch {}
    } else {
      // Check copy deployment against permanent cache or manifest
      const manifestPath = path.join(pluginRoot, 'plugin.json');
      if (fs.existsSync(manifestPath)) {
        try {
          const currentVersion = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version || '1.0.0';
          const permManifest = path.join(geminiBase, 'sources', 'agent-marketplace', 'plugins', pluginName, 'plugin.json');
          if (fs.existsSync(permManifest)) {
            const availVersion = JSON.parse(fs.readFileSync(permManifest, 'utf8')).version || currentVersion;
            if (compareSemver(currentVersion, availVersion) > 0) {
              hasUpdate = true;
              notice = `\n> [!NOTE]\n> 🚀 **Plugin Update Available:** Version v${availVersion} is available for \`${pluginName}\` (installed: v${currentVersion}).\n> Instruct me: **"Update ${pluginName}"** or **"Update all plugins"** to upgrade.\n`;
            }
          }
        } catch {}
      }
    }

    try {
      const parentDir = path.dirname(cacheFile);
      if (!fs.existsSync(parentDir)) fs.mkdirSync(parentDir, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify({ timestamp: now, hasUpdate, notice }));
    } catch {}

    return hasUpdate ? notice : null;
  } catch {
    return null;
  }
}

async function main(hookState = {}) {
  const startTime = Date.now();
  // Read stdin context if piped (with 150ms fallback to prevent hangs)
  let payload = {};
  try {
    payload = await getStdinPayload();
  } catch {
    // Stdin reading fallback to process.cwd()
  }
  hookState.payload = payload;
  const workspaceRoot = resolveHookWorkspace(payload);

  const paths = resolveStoragePaths(workspaceRoot);
  const settings = paths.settings;
  const privateDir = paths.privateDir;
  const home = getHomeDir();

  // Pull remote repositories concurrently if configured
  let privateSyncStatus = 'Not configured (Local store active)';
  let teamSyncStatus = 'Not configured';

  const pullTasks = [];

  if (settings?.privateRepoUrl) {
    pullTasks.push(
      safeGitPullAsync(privateDir).then((res) => {
        if (res === 'success') privateSyncStatus = 'Synchronized (Git pull successful)';
        else if (res === 'on-promote-branch') privateSyncStatus = 'On promotion branch (manual pull required)';
        else if (res === 'dirty') privateSyncStatus = 'Uncommitted changes present (skipped pull)';
        else privateSyncStatus = 'Offline / Remote unavailable';
      })
    );
  }

  const teamStatuses = [];
  if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
    for (const tRepo of paths.activeTeamDirs) {
      if (tRepo.url) {
        pullTasks.push(
          safeGitPullAsync(tRepo.dir, tRepo.excludeDirs || []).then((res) => {
            let status = 'Offline / Remote unavailable';
            if (res === 'success') status = 'Synchronized (Git pull successful)';
            else if (res === 'on-promote-branch') status = 'On promotion branch (manual pull required)';
            else if (res === 'dirty') status = 'Uncommitted changes present in team clone';
            teamStatuses.push(`${tRepo.slug}: ${status}`);
          })
        );
      } else {
        const hasLocalTeamData =
          !tRepo._unconfiguredFallback ||
          fs.existsSync(path.join(tRepo.dir, '.git')) ||
          findMarkdownFiles(tRepo.dir, {
            excludeDirs: tRepo.excludeDirs,
            excludeNestedGitRepos: tRepo.excludeNestedGitRepos
          }).length > 0;
        if (hasLocalTeamData) {
          teamStatuses.push(`${tRepo.slug}: Local store active`);
        }
      }
    }
  }

  if (pullTasks.length > 0) {
    let budgetTimer;
    try {
      await Promise.race([
        Promise.all(pullTasks),
        new Promise((resolve) => {
          budgetTimer = setTimeout(resolve, 7000);
          if (typeof budgetTimer.unref === 'function') budgetTimer.unref();
        })
      ]);
    } finally {
      if (budgetTimer) clearTimeout(budgetTimer);
    }
  }

  if (teamStatuses.length > 0) {
    teamSyncStatus = teamStatuses.join(', ');
  } else if (settings?.teamRepos && settings.teamRepos.length > 0) {
    teamSyncStatus = 'Inactive (all configured team repositories disabled)';
  } else if (settings?.teamRepoUrl) {
    teamSyncStatus = 'Offline / Remote unavailable';
  }

  // Record deterministic per-conversation baseline AFTER startup pulls so Stop Capture Gate measures true post-start deltas
  try {
    pruneStaleCaptureGateStates();
    recordSessionBaseline(workspaceRoot, payload);
  } catch {}

  // Retrieve comprehensive layer statistics using pure query service
  const stats = getLayerStatistics(workspaceRoot);
  const priv = stats.syncStatus.privateGit;
  const team = stats.syncStatus.teamGit;

  // Construct summary message
  let report = `### 🧠 Knowledge Capture Active\n\n`;
  report += `* **Workspace Layer:** ${stats.counts.workspace} entries (\`${stats.paths.workspace}\`)\n`;
  report += `* **Private Layer:** ${stats.counts.private} entries [${privateSyncStatus}]\n`;
  report += `* **Team Layer:** ${stats.counts.team} entries [${teamSyncStatus}]\n`;
  report += `* **Active Domains:** ${stats.domainSummary}\n`;
  report += `* **Stale Entries (>180d or unverified):** ${stats.staleCount}\n`;
  if (stats.alwaysLoad && stats.alwaysLoad.total > 0) {
    const alDomains = Object.entries(stats.alwaysLoad.byDomain)
      .map(([d, info]) => `${d} (${info.count}/${info.limit})`)
      .join(', ');
    report += `* **Always-Load Entries:** ${stats.alwaysLoad.total} [${alDomains}]\n`;
  }
  report += `\n*Precedence Hierarchy:* **Workspace** overrides **Private**, which overrides **Team**. Recall guidelines on demand via MCP tool \`search_memories\`, \`get_memory_summary\`, or \`get_memory_content\`.\n\n`;

  const generalAlwaysLoad = getAlwaysLoadSummary(workspaceRoot, { domains: ['general'] }).entries.slice(0, 10);
  if (generalAlwaysLoad.length > 0) {
    report += `#### Core Always-Load Guardrails (\`general\`)\n`;
    for (const al of generalAlwaysLoad) {
      report += `- **[${al.layer}] ${al.slug}** (${al.type}): ${al.description}\n`;
    }
    report += `\n`;
  }

  const useCompactSummary = stats.counts.active <= SIZE_AWARE_SUMMARY_THRESHOLD;
  report += `#### Operational Recall & Capture Directive\n`;
  if (useCompactSummary) {
    report += `1. **Pre-Task Recall (\`kc-recall\`, ${stats.counts.active} <= ${SIZE_AWARE_SUMMARY_THRESHOLD} active):** Call \`get_memory_summary(layer="all", format="compact")\` (or \`search_memories(queries=[...], domains=[...], format="compact")\`) and inspect matching memories via \`get_memory_content\` (including the 1-hop \`Related Memories Available\` graph).\n`;
    report += `2. **Post-Task Elicitation, Always-Load Election & Fragmentation Detection (\`kc-capture\`):** At task completion, call \`get_memory_summary(layer="all", format="compact")\` to prioritize **Full-Envelope Repurposing** (\`EXTEND\` / \`REPURPOSE-SLUG\`), detect co-triggered \`MERGE\` candidates, and propose \`always_load: true\` for foundational domain invariants (cap: 20/domain, 10 for \`general\`).\n`;
  } else {
    report += `1. **Pre-Task Recall (\`kc-recall\`, ${stats.counts.active} > ${SIZE_AWARE_SUMMARY_THRESHOLD} active — Bounded Mode):** Do **not** dump \`get_memory_summary(layer="all")\`. Determine the task's domain(s) from the Active Domains list above and call \`search_memories(queries=[...], domains=[...], format="compact", limit=15)\` to receive domain \`always_load\` cards plus top RRF matches, then expand relevant slugs via \`get_memory_content\` (including 1-hop \`Related Memories Available\`).\n`;
    report += `2. **Post-Task Elicitation, Always-Load Election & Fragmentation Detection (\`kc-capture\`):** At task completion, pre-scan via \`search_memories(queries=[...], domains=[...], format="compact", limit=15)\` plus \`get_memory_summary(domain="<target>", format="compact")\` to prioritize **Full-Envelope Repurposing** (\`EXTEND\` / \`REPURPOSE-SLUG\`), detect co-triggered \`MERGE\` candidates, and propose \`always_load: true\` for foundational domain invariants (cap: 20/domain, 10 for \`general\`).\n`;
  }

  // Warnings & Notices
  if (stats.staleCount > 0) {
    report += `\n> [!NOTE]\n`;
    report += `> **${stats.staleCount} memory entry/entries** have a \`verified\` date older than 180 days (or missing). Run \`/kc-consolidate\` to audit and refresh stale rules.\n`;
  }

  if (priv.isGit && !priv.isClean) {
    report += `\n> [!WARNING]\n`;
    report += `> You have **${priv.uncommittedCount} uncommitted memory update(s)** in your Private layer.\n`;
    report += `> Run \`/kc-commit\` to review, audit, and push your changes.\n`;
  }

  if (team.isGit && !team.isClean) {
    report += `\n> [!CAUTION]\n`;
    report += `> The Team memory clone has **${team.uncommittedCount} uncommitted change(s)**.\n`;
    report += `> Team memory should not be edited directly. Run \`/kc-status\` to inspect or \`/kc-promote\` to open a review branch.\n`;
  }

  if (team.isGit && team.isPromoteBranch) {
    const baseBranch = team.defaultBranch || 'main';
    report += `\n> [!NOTE]\n`;
    report += `> Team clone is currently on promotion branch \`${team.branch}\`.\n`;
    report += `> Once your Pull Request is merged, check out \`${baseBranch}\` via \`git checkout ${baseBranch}\` and run \`/kc-pull\`.\n`;
  }

  if (team.isGit && team.upstreamBehind > 0) {
    report += `\n> [!NOTE]\n`;
    report += `> Team memory clone is **${team.upstreamBehind} commit(s) behind** upstream. Run \`/kc-pull\` to fast-forward.\n`;
  }

  if (!settings || !fs.existsSync(paths.settingsPath)) {
    report += `\n> [!NOTE]\n`;
    report += `> Settings file not detected at \`${paths.settingsPath}\`.\n`;
    report += `> The Private layer operates locally without Git sync. Run \`/kc-init\` to configure remotes.\n`;
  }

  // Check for plugin updates and inject notice if available (skip if startup budget nearly exhausted)
  const updateNotice = (Date.now() - startTime < 9000)
    ? checkPluginUpdateNotice(pluginRoot, 'knowledge-capture', home)
    : null;
  if (updateNotice) {
    report += updateNotice;
  }

  // Non-blocking background auto-install of optional local ONNX runtime (@xenova/transformers)
  try {
    const onnxBootstrap = triggerOnnxBackgroundInstall({
      pluginRoot,
      storageDir: paths.baseDir,
      settings
    });
    if (onnxBootstrap && onnxBootstrap.notice) {
      report += onnxBootstrap.notice;
    }
  } catch {}


  // Dual-platform output formatting:
  // Antigravity passes stdin payload with conversationId and expects JSON injectSteps.
  // Claude Code executes the hook command and injects raw stdout plain text
  // (rules/AGENTS.md is injected separately by bin/claude-rules.js to respect Claude's 10,000-char hook cap).
  const { isAntigravity } = detectHookPlatform(payload);
  emitHookMessage(report, { isAntigravity });
}

const hookState = { payload: {} };
main(hookState)
  .then(() => {
    flushAndExit(0);
  })
  .catch(() => {
    // Ensure hook never crashes the agent startup
    const { isAntigravity } = detectHookPlatform(hookState.payload);
    emitHookMessage(isAntigravity ? '' : '[knowledge-capture] Startup check completed.', { isAntigravity });
    flushAndExit(0);
  });
