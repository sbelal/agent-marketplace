#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { getLayerStatistics } from '../mcp-server/memory-service.js';

/**
 * CLI Utility: Print full memory layer status (Cross-platform)
 */

export function main(rawArgs = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs({
      args: rawArgs,
      strict: true,
      allowPositionals: false,
      tokens: true,
      options: {
        help: { type: 'boolean', short: 'h', default: false },
        json: { type: 'boolean', default: false },
        workspace: { type: 'string', short: 'w' }
      }
    });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  if (parsed.values.help) {
    console.log('Usage: node bin/status.js [--workspace <path>] [--json]');
    return 0;
  }

  let workspaceRoot = process.cwd();
  for (const token of parsed.tokens) {
    if (token.kind === 'option' && token.name === 'workspace') {
      if (!token.value || (!token.inlineValue && token.value.startsWith('-'))) {
        console.error(`Error: Missing path value for ${token.rawName}.`);
        process.exit(1);
      }
      workspaceRoot = path.resolve(token.value);
    }
  }
  const jsonOutput = Boolean(parsed.values.json);

  const stats = getLayerStatistics(workspaceRoot);
  if (jsonOutput) {
    console.log(JSON.stringify(stats, null, 2));
    return;
  }

  console.log('=== Knowledge Capture Memory Status ===\n');

  console.log('Configured Storage:');
  console.log(`  Settings file: ${stats.paths.settings}`);
  console.log(`  Private remote: ${stats.syncStatus.privateRepoConfigured ? 'Configured' : 'Local only / Not set'}`);
  console.log(`  Team remote:    ${stats.syncStatus.teamRepoConfigured ? 'Configured' : 'Not set'}`);
  console.log('');

  // Workspace Layer
  console.log(`Layer 1: Workspace Scoped (${stats.paths.workspace}):`);
  console.log(`  Memory entries: ${stats.counts.workspace}`);
  console.log('');

  // Private Layer
  const priv = stats.syncStatus.privateGit;
  console.log(`Layer 2: Local Global Private (${stats.paths.private}):`);
  console.log(`  Git initialized: ${priv.isGit ? 'Yes' : 'No'}`);
  if (priv.isGit) {
    console.log(`  Branch:          ${priv.branch}`);
    console.log(`  Working copy:    ${priv.isClean ? 'Clean' : `Dirty (${priv.uncommittedCount} uncommitted change(s))`}`);
    if (priv.uncommittedList.length > 0) {
      for (const line of priv.uncommittedList) {
        console.log(`    ${line}`);
      }
    }
    if (priv.upstreamAhead > 0 || priv.upstreamBehind > 0) {
      console.log(`  Upstream status: Ahead ${priv.upstreamAhead}, Behind ${priv.upstreamBehind}`);
    }
  }
  console.log(`  Memory entries:  ${stats.counts.private}`);
  console.log('');

  // Team Layer
  const team = stats.syncStatus.teamGit;
  console.log(`Layer 3: Team Global (${stats.paths.team}):`);
  if (Array.isArray(team.repos) && team.repos.length > 0) {
    for (const repo of team.repos) {
      const dirSuffix = repo.dir ? ` (${repo.dir})` : '';
      console.log(`  [${repo.slug}]${dirSuffix}:`);
      console.log(`    Git initialized: ${repo.isGit ? 'Yes' : 'No'}`);
      if (repo.isGit) {
        console.log(`    Branch:          ${repo.branch}${repo.isPromoteBranch ? ' (PROMOTION BRANCH ACTIVE)' : ''}`);
        console.log(`    Working copy:    ${repo.isClean ? 'Clean' : `Dirty (${repo.uncommittedCount} uncommitted change(s))`}`);
        if (Array.isArray(repo.uncommittedList) && repo.uncommittedList.length > 0) {
          for (const line of repo.uncommittedList) {
            console.log(`      ${line}`);
          }
        }
        if (repo.upstreamAhead > 0 || repo.upstreamBehind > 0) {
          console.log(`    Upstream status: Ahead ${repo.upstreamAhead}, Behind ${repo.upstreamBehind}`);
        }
      }
    }
  } else {
    console.log(`  Git initialized: ${team.isGit ? 'Yes' : 'No'}`);
    if (team.isGit) {
      console.log(`  Branch:          ${team.branch}${team.isPromoteBranch ? ' (PROMOTION BRANCH ACTIVE)' : ''}`);
      console.log(`  Working copy:    ${team.isClean ? 'Clean' : `Dirty (${team.uncommittedCount} uncommitted change(s))`}`);
      if (team.uncommittedList.length > 0) {
        for (const line of team.uncommittedList) {
          console.log(`    ${line}`);
        }
      }
      if (team.upstreamAhead > 0 || team.upstreamBehind > 0) {
        console.log(`  Upstream status: Ahead ${team.upstreamAhead}, Behind ${team.upstreamBehind}`);
      }
    }
  }
  console.log(`  Memory entries:  ${stats.counts.team}`);
  console.log('');

  console.log(`Total memory files across all layers: ${stats.counts.total} (${stats.counts.active} active after precedence)`);
  console.log(`Active domain breakdown:              ${stats.domainSummary}`);
  console.log(`Stale entries (>180 days / missing):  ${stats.staleCount}`);
  if (stats.staleness?.staleEntries?.length > 0) {
    for (const entry of stats.staleness.staleEntries) {
      const ageLabel =
        entry.daysOld !== null ? `${entry.daysOld}d old (verified: ${entry.verified})` : 'missing/invalid verified date';
      console.log(`  - [${entry.layer}] ${entry.slug} (${entry.domain}): ${ageLabel}`);
    }
  }
}

const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  main();
}
