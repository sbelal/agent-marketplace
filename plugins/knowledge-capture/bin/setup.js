#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';

/**
 * Setup & Initialization Utility for Knowledge Capture
 *
 * Supports:
 * 1. Headless CLI execution via --private-url and --team-url flags.
 * 2. Interactive step-by-step TUI wizard when run without flags in an interactive terminal.
 */

import { deriveTeamRepoSlug, getStorageDir, getGitExecEnv } from '../mcp-server/core/storage-paths.js';
import { atomicWriteFileSync } from '../mcp-server/core/memory-store.js';

export { deriveTeamRepoSlug };

export function setupEnvironment(options = {}) {
  const baseDir = getStorageDir();
  const privateDir = path.join(baseDir, 'private');
  const teamDir = path.join(baseDir, 'team');
  const settingsPath = path.join(baseDir, 'settings.json');

  // Create directory structure
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
  if (!fs.existsSync(privateDir)) {
    fs.mkdirSync(privateDir, { recursive: true });
  }
  if (!fs.existsSync(teamDir)) {
    fs.mkdirSync(teamDir, { recursive: true });
  }

  // Load or create settings.json
  let settings = {
    privateRepoUrl: '',
    teamRepoUrl: '',
    embeddingEngine: 'onnx',
    teamRepos: []
  };

  if (fs.existsSync(settingsPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      settings = { ...settings, ...existing };
      if (!Array.isArray(settings.teamRepos)) {
        settings.teamRepos = [];
      }
    } catch {
      // Use defaults if corrupted
    }
  }

  const preExistingLegacyUrl = typeof settings.teamRepoUrl === 'string' ? settings.teamRepoUrl.trim() : '';
  const RESERVED_TEAM_SLUGS = new Set(['all', 'team', 'private', 'workspace']);

  function validateSafeGitUrl(url) {
    if (url && String(url).trim().startsWith('-')) {
      throw new Error('Invalid repository URL: must not start with "-".');
    }
  }

  function assertSafeSlug(slug) {
    const clean = String(slug || '').trim().toLowerCase();
    if (!clean || !/^[a-z0-9_-]+$/i.test(clean)) {
      throw new Error(`Invalid team repository slug "${slug}". Only alphanumeric, "-", and "_" characters are permitted.`);
    }
    if (RESERVED_TEAM_SLUGS.has(clean)) {
      throw new Error(`Team repository slug "${slug}" is reserved and cannot be used.`);
    }
    return clean;
  }

  if (options.privateRepoUrl !== undefined) {
    const cleanPriv = String(options.privateRepoUrl || '').trim();
    validateSafeGitUrl(cleanPriv);
    settings.privateRepoUrl = cleanPriv;
  }
  const rawTeamUrlOpt = options.teamRepoUrl !== undefined ? options.teamRepoUrl : options.teamUrl;
  if (rawTeamUrlOpt !== undefined && !options.teamRepoSlug) {
    const cleanTeam = String(rawTeamUrlOpt || '').trim();
    validateSafeGitUrl(cleanTeam);
    settings.teamRepoUrl = cleanTeam;
    if (!cleanTeam) {
      settings.teamRepos = settings.teamRepos.filter(
        r => r && !r._legacyRoot && !(r.slug && r.slug.toLowerCase() === 'default' && (!preExistingLegacyUrl || r.url === preExistingLegacyUrl))
      );
    }
  }
  if (options.embeddingEngine !== undefined) {
    const rawEngine = String(options.embeddingEngine || '').toLowerCase().trim();
    if (rawEngine !== 'onnx' && rawEngine !== 'heuristic') {
      throw new Error(`Invalid embeddingEngine "${options.embeddingEngine}". Expected 'onnx' or 'heuristic'.`);
    }
    settings.embeddingEngine = rawEngine;
  }

  // Multi-Team Repositories by Slug (Explicit or Auto-Derived from URL)
  const teamUrl = (options.teamRepoUrl || options.teamUrl || '').trim();
  if (teamUrl) {
    validateSafeGitUrl(teamUrl);
    const slug = assertSafeSlug(options.teamRepoSlug || deriveTeamRepoSlug(teamUrl));
    if (
      slug.toLowerCase() !== 'default' &&
      preExistingLegacyUrl &&
      preExistingLegacyUrl !== teamUrl &&
      settings.teamRepos.length === 0
    ) {
      settings.teamRepos.push({
        slug: 'default',
        url: preExistingLegacyUrl,
        active: true,
        name: 'Default Team',
        _legacyRoot: true
      });
    }
    const existingIdx = settings.teamRepos.findIndex(r => r && r.slug && r.slug.toLowerCase() === slug.toLowerCase());
    if (existingIdx >= 0) {
      settings.teamRepos[existingIdx].url = teamUrl;
      settings.teamRepos[existingIdx].active = true;
      if (options.teamRepoName) settings.teamRepos[existingIdx].name = options.teamRepoName;
    } else {
      settings.teamRepos.push({
        slug,
        url: teamUrl,
        active: true,
        name: options.teamRepoName || slug
      });
    }
    if (!settings.teamRepoUrl || slug.toLowerCase() === 'default') {
      settings.teamRepoUrl = teamUrl;
    }
  }

  const ensureLegacyDefaultMaterialized = (slug) => {
    if (slug === 'default' && settings.teamRepos.length === 0 && settings.teamRepoUrl) {
      settings.teamRepos.push({
        slug: 'default',
        url: settings.teamRepoUrl,
        active: true,
        name: 'Default Team',
        _legacyRoot: true
      });
    }
  };

  if (options.activateTeamSlug) {
    const slug = String(options.activateTeamSlug).trim().toLowerCase();
    ensureLegacyDefaultMaterialized(slug);
    const r = settings.teamRepos.find(item => item && item.slug && item.slug.toLowerCase() === slug);
    if (!r) {
      throw new Error(`Team repository '${options.activateTeamSlug}' was not found in settings.`);
    }
    r.active = true;
  }

  if (options.deactivateTeamSlug) {
    const slug = String(options.deactivateTeamSlug).trim().toLowerCase();
    ensureLegacyDefaultMaterialized(slug);
    const r = settings.teamRepos.find(item => item && item.slug && item.slug.toLowerCase() === slug);
    if (!r) {
      throw new Error(`Team repository '${options.deactivateTeamSlug}' was not found in settings.`);
    }
    r.active = false;
  }

  if (options.removeTeamSlug) {
    const slug = String(options.removeTeamSlug).trim().toLowerCase();
    ensureLegacyDefaultMaterialized(slug);
    const removed = settings.teamRepos.find(item => item && item.slug && item.slug.toLowerCase() === slug);
    if (!removed && !(slug === 'default' && settings.teamRepoUrl)) {
      throw new Error(`Team repository '${options.removeTeamSlug}' was not found in settings.`);
    }
    settings.teamRepos = settings.teamRepos.filter(item => !item || !item.slug || item.slug.toLowerCase() !== slug);
    if (
      slug === 'default' ||
      removed?._legacyRoot ||
      (settings.teamRepos.length === 0 && settings.teamRepoUrl && (!removed || removed.url === settings.teamRepoUrl))
    ) {
      settings.teamRepoUrl = '';
    }
  }

  atomicWriteFileSync(settingsPath, JSON.stringify(settings, null, 2), 'utf8');

  // If ONNX engine chosen and installation requested, ensure @xenova/transformers is ready
  if (settings.embeddingEngine === 'onnx' && options.installDependencies !== false) {
    try {
      const currentDir = path.dirname(fileURLToPath(import.meta.url));
      const mcpServerDir = path.resolve(currentDir, '..', 'mcp-server');
      const nodeModulesDir = path.join(mcpServerDir, 'node_modules', '@xenova', 'transformers');
      if (!fs.existsSync(nodeModulesDir)) {
        if (!options.silent) {
          console.log('\n\x1b[36mInstalling @xenova/transformers in MCP server for Local ONNX...\x1b[0m');
        }
        const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        execFileSync(npmCmd, ['install', '--no-package-lock', '--no-audit', '--no-fund', '--omit=dev'], {
          cwd: mcpServerDir,
          stdio: options.silent ? 'ignore' : 'inherit',
          shell: process.platform === 'win32',
          windowsHide: true,
          timeout: 120000
        });
      }
    } catch (err) {
      if (!options.silent) {
        console.warn(`\x1b[33mNotice: Could not automatically install @xenova/transformers: ${err.message}\x1b[0m`);
        console.warn('\x1b[33mKnowledge Capture will use the fast Heuristic Vector Engine fallback.\x1b[0m');
      }
    }
  }

  // Helper to initialize or clone git repository cleanly
  function ensureRepoInitialized(targetDir, remoteUrl) {
    if (!remoteUrl) return;
    const cleanUrl = String(remoteUrl).trim();
    validateSafeGitUrl(cleanUrl);
    const gitEnv = getGitExecEnv(5);
    const gitDir = path.join(targetDir, '.git');
    if (fs.existsSync(gitDir)) {
      try {
        execFileSync('git', ['remote', 'set-url', '--', 'origin', cleanUrl], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
      } catch {
        try {
          execFileSync('git', ['remote', 'add', '--', 'origin', cleanUrl], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
        } catch {}
      }
      return;
    }

    let hasRemoteBranches = false;
    try {
      const lsOut = execFileSync('git', ['ls-remote', '--heads', '--', cleanUrl], {
        encoding: 'utf8',
        timeout: 5000,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      hasRemoteBranches = lsOut.length > 0;
    } catch {}

    if (hasRemoteBranches) {
      try {
        const hasExistingFiles = fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0;
        if (hasExistingFiles) {
          execFileSync('git', ['init', '-b', 'main'], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
          execFileSync('git', ['remote', 'add', '--', 'origin', cleanUrl], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
          execFileSync('git', ['fetch', 'origin'], { cwd: targetDir, timeout: 15000, env: gitEnv, stdio: 'ignore' });
        } else {
          fs.rmSync(targetDir, { recursive: true, force: true });
          execFileSync('git', ['clone', '--', cleanUrl, targetDir], { timeout: 30000, env: gitEnv, stdio: 'ignore' });
        }
        return;
      } catch {}
    }

    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      execFileSync('git', ['init', '-b', 'main'], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', '--', 'origin', cleanUrl], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
    } catch {}
  }

  // Initialize Private Git repository if configured
  if (settings.privateRepoUrl) {
    ensureRepoInitialized(privateDir, settings.privateRepoUrl);
  }

  // Initialize Team Git repositories if configured
  if (Array.isArray(settings.teamRepos) && settings.teamRepos.length > 0) {
    const resolvedTeamRoot = path.resolve(teamDir);
    for (const repo of settings.teamRepos) {
      if (repo && repo.slug && repo.url && repo.active !== false) {
        const safeSlug = assertSafeSlug(repo.slug);
        const repoTargetDir = path.resolve(resolvedTeamRoot, safeSlug);
        if (repo._legacyRoot && !fs.existsSync(repoTargetDir)) {
          ensureRepoInitialized(resolvedTeamRoot, repo.url);
          continue;
        }
        const rel = path.relative(resolvedTeamRoot, repoTargetDir);
        if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) {
          if (fs.existsSync(path.join(resolvedTeamRoot, '.git'))) {
            try {
              const excludePath = path.join(resolvedTeamRoot, '.git', 'info', 'exclude');
              fs.mkdirSync(path.dirname(excludePath), { recursive: true });
              const existingExclude = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
              const excludePattern = `/${safeSlug}/`;
              if (!existingExclude.split(/\r?\n/).some(l => l.trim() === excludePattern || l.trim() === `${safeSlug}/`)) {
                const prefix = existingExclude && !existingExclude.endsWith('\n') ? '\n' : '';
                fs.appendFileSync(excludePath, `${prefix}${excludePattern}\n`, 'utf8');
              }
            } catch {}
          }
          ensureRepoInitialized(repoTargetDir, repo.url);
        }
      }
    }
  } else if (settings.teamRepoUrl) {
    ensureRepoInitialized(teamDir, settings.teamRepoUrl);
  }

  return {
    baseDir,
    privateDir,
    teamDir,
    settingsPath,
    settings
  };
}

export function testRemoteConnectivity(url) {
  if (!url || typeof url !== 'string' || !url.trim()) {
    return { ok: false, error: 'Empty URL' };
  }
  const cleanUrl = url.trim();
  if (cleanUrl.startsWith('-')) {
    return { ok: false, error: 'Invalid repository URL: must not start with "-".' };
  }
  try {
    execFileSync('git', ['ls-remote', '--', cleanUrl, 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
      env: getGitExecEnv(5),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.stderr?.trim() || err.message };
  }
}

function promptQuestion(rl, query) {
  return new Promise((resolve) => rl.question(query, resolve));
}

async function runInteractiveWizard() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  console.log('\n\x1b[36m============================================================\x1b[0m');
  console.log('\x1b[1m\x1b[36m       🧠 Knowledge Capture Setup & Initialization Wizard   \x1b[0m');
  console.log('\x1b[36m============================================================\x1b[0m');
  console.log('Configure your persistent memory storage and optional Git remotes.\n');

  const options = {};

  // Step 1: Private Memory
  console.log('\x1b[1m\x1b[34m[Step 1/3] Private Memory Layer (Personal Engineering Learnings)\x1b[0m');
  console.log('Where should personal preferences, patterns, and gotchas be stored?');
  console.log('  \x1b[32m[1] GitHub Private Repository (Recommended)\x1b[0m');
  console.log('      Syncs memories across your laptops and Antigravity remote agents.');
  console.log('  \x1b[90m[2] Local Machine Only (No remote sync)\x1b[0m');
  console.log('      Keeps memories strictly on this machine in ~/.gemini/knowledge-capture/private/');

  const privChoice = (await promptQuestion(rl, '\nSelect option [1-2] (default: 1): ')).trim() || '1';

  if (privChoice === '1') {
    console.log('\nEnter your Private Git Repository URL:');
    console.log('  \x1b[90mExamples:\x1b[0m');
    console.log('    SSH:   git@github.com:your-username/my-knowledge-memory.git');
    console.log('    HTTPS: https://github.com/your-username/my-knowledge-memory.git');

    while (true) {
      const url = (await promptQuestion(rl, '> ')).trim();
      if (!url) {
        console.log('\x1b[33mNo URL entered. Defaulting to Local Machine Only.\x1b[0m');
        options.privateRepoUrl = '';
        break;
      }

      process.stdout.write('  Validating repository connectivity... ');
      const test = testRemoteConnectivity(url);
      if (test.ok) {
        console.log('\x1b[32m[SUCCESS]\x1b[0m');
        options.privateRepoUrl = url;
        break;
      } else {
        console.log('\x1b[31m[FAILED]\x1b[0m');
        console.log(`  \x1b[31mCould not reach repository: ${test.error}\x1b[0m`);
        console.log('  Please verify SSH keys / personal access token.');
        const retry = (await promptQuestion(rl, '  Retry entering URL? (y/n, default: y): ')).trim().toLowerCase();
        if (retry === 'n') {
          console.log('\x1b[33mContinuing with Local Machine Only.\x1b[0m');
          options.privateRepoUrl = '';
          break;
        }
      }
    }
  } else {
    options.privateRepoUrl = '';
    console.log('\x1b[90mPrivate memory configured for local storage only.\x1b[0m');
  }

  // Step 2: Team Memory
  console.log('\n\x1b[1m\x1b[34m[Step 2/3] Team Memory Layer (Shared Standards & Conventions)\x1b[0m');
  console.log('Do you have a shared repository for organization-wide engineering rules?');
  console.log('  \x1b[32m[1] Team Shared Git Repository\x1b[0m');
  console.log('      Pulls shared team standards and enables /kc-promote Pull Requests.');
  console.log('  \x1b[90m[2] Skip / Local-Only (Default)\x1b[0m');

  const teamChoice = (await promptQuestion(rl, '\nSelect option [1-2] (default: 2): ')).trim() || '2';

  if (teamChoice === '1') {
    console.log('\nEnter your Team Git Repository URL:');
    console.log('  \x1b[90mExample: git@github.com:your-org/shared-team-memory.git\x1b[0m');

    while (true) {
      const url = (await promptQuestion(rl, '> ')).trim();
      if (!url) {
        console.log('\x1b[33mNo URL entered. Skipping team repository configuration.\x1b[0m');
        break;
      }

      process.stdout.write('  Validating repository connectivity... ');
      const test = testRemoteConnectivity(url);
      if (test.ok) {
        console.log('\x1b[32m[SUCCESS]\x1b[0m');
        options.teamRepoUrl = url;
        break;
      } else {
        console.log('\x1b[31m[FAILED]\x1b[0m');
        console.log(`  \x1b[31mCould not reach repository: ${test.error}\x1b[0m`);
        const retry = (await promptQuestion(rl, '  Retry entering URL? (y/n, default: y): ')).trim().toLowerCase();
        if (retry === 'n') {
          console.log('\x1b[33mSkipping team repository configuration.\x1b[0m');
          break;
        }
      }
    }
  } else {
    console.log('\x1b[90mTeam memory skipped / unconfigured.\x1b[0m');
  }

  // Step 3: Semantic Embedding Engine
  console.log('\n\x1b[1m\x1b[34m[Step 3/3] Semantic Embedding Engine\x1b[0m');
  console.log('Choose how Knowledge Capture indexes and searches memories:');
  console.log('  \x1b[32m[1] Local ONNX Transformer (all-MiniLM-L6-v2) (Recommended)\x1b[0m');
  console.log('      True semantic search & synonym matching (100% local CPU inference, 384-d).');
  console.log('  \x1b[90m[2] Heuristic Vector Engine (Built-in)\x1b[0m');
  console.log('      Subword n-gram & bigram hash. Zero downloads, zero dependencies (128-d).');

  const engineChoice = (await promptQuestion(rl, '\nSelect option [1-2] (default: 1): ')).trim() || '1';
  options.embeddingEngine = (engineChoice === '2') ? 'heuristic' : 'onnx';
  if (options.embeddingEngine === 'onnx') {
    console.log('\x1b[32mSelected Local ONNX Transformer (all-MiniLM-L6-v2).\x1b[0m');
  } else {
    console.log('\x1b[90mSelected Heuristic Vector Engine.\x1b[0m');
  }

  rl.close();

  // Execute persistence
  console.log('\n\x1b[36mPersisting configuration and scaffolding directories...\x1b[0m');
  const res = setupEnvironment(options);

  console.log(`\x1b[32m✔ Storage directories scaffolded:\x1b[0m`);
  console.log(`    Private: ${res.privateDir}`);
  console.log(`    Team:    ${res.teamDir}`);
  console.log(`\x1b[32m✔ Settings written to:\x1b[0m ${res.settingsPath}`);
  console.log(`\x1b[32m✔ Embedding Engine:\x1b[0m ${res.settings.embeddingEngine}`);

  console.log('\n\x1b[1m\x1b[32m🎉 Knowledge Capture Initialization Complete!\x1b[0m');
  console.log('Commands to remember:');
  console.log('  • \x1b[36m/kc-status\x1b[0m   - Inspect memory layers, entry counts, and Git sync health');
  console.log('  • \x1b[36m/kc-commit\x1b[0m   - Review and push private memory updates to your remote');
  console.log('  • \x1b[36m/kc-capture\x1b[0m  - Capture and elicit reusable learnings at the end of a task or session\n');
}

function runSetupCli() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
Knowledge Capture Setup CLI

Usage: node setup.js [options]

Options:
  --private-url <url>          Private memory Git repository URL ("" to clear)
  --team-url <url>             Team memory Git repository URL ("" to clear)
  --team-repo-slug <slug>      Slug identifier for named team repository
  --team-repo-url <url>        URL for named team repository
  --activate-team <slug>       Activate configured team repository
  --deactivate-team <slug>     Deactivate configured team repository
  --remove-team <slug>         Remove configured team repository
  --embedding-engine <engine>  onnx | heuristic
  --no-install                 Skip @xenova/transformers npm install
  --help, -h                   Show this help message
`);
    process.exit(0);
  }

  const options = {};
  let hasFlags = false;
  let parseError = null;

  const flagToOptionKey = {
    'private-url': 'privateRepoUrl',
    'team-url': 'teamRepoUrl',
    'embedding-engine': 'embeddingEngine',
    'team-repo-slug': 'teamRepoSlug',
    'team-repo-url': 'teamRepoUrl',
    'activate-team': 'activateTeamSlug',
    'deactivate-team': 'deactivateTeamSlug',
    'remove-team': 'removeTeamSlug'
  };

  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      tokens: true,
      options: {
        'private-url': { type: 'string' },
        'team-url': { type: 'string' },
        'embedding-engine': { type: 'string' },
        'team-repo-slug': { type: 'string' },
        'team-repo-url': { type: 'string' },
        'activate-team': { type: 'string' },
        'deactivate-team': { type: 'string' },
        'remove-team': { type: 'string' },
        'no-install': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false }
      }
    });

    for (const token of parsed.tokens) {
      if (token.kind !== 'option') continue;
      if (token.name === 'no-install') {
        options.installDependencies = false;
        hasFlags = true;
        continue;
      }
      const optionKey = flagToOptionKey[token.name];
      if (optionKey) {
        if (!token.inlineValue && token.value.startsWith('-') && token.value.length > 1) {
          throw new Error(`Missing value for flag ${token.rawName}`);
        }
        options[optionKey] = token.value;
        hasFlags = true;
      }
    }
  } catch (err) {
    if (err && err.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
      const m = String(err.message || '').match(/(--[a-z0-9-]+)/i);
      parseError = new Error(`Missing value for flag ${m ? m[1] : ''}`.trim());
    } else {
      parseError = err;
    }
  }

  try {
    if (parseError) {
      throw parseError;
    }
    if (hasFlags) {
      // Headless mode
      const result = setupEnvironment({ ...options, silent: true });
      console.log(JSON.stringify(result, null, 2));
    } else if (process.stdin.isTTY) {
      // Interactive TUI mode
      runInteractiveWizard().catch((err) => {
        console.error(`\x1b[31mSetup failed: ${err.message}\x1b[0m`);
        process.exit(1);
      });
    } else {
      // Non-interactive fallback without flags (e.g. piped or automated script)
      const result = setupEnvironment({ silent: true });
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (err) {
    console.error(`\x1b[31mSetup failed: ${err.message}\x1b[0m`);
    process.exit(1);
  }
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
  runSetupCli();
}
