#!/usr/bin/env node

/**
 * Knowledge Capture - Non-Blocking Local ONNX Runtime Auto-Installer
 *
 * Spawns a detached background worker on SessionStart to install the optional
 * `@xenova/transformers` runtime (and pre-warm the quantized all-MiniLM-L6-v2
 * 384-d model cache) so semantic neural search is ready in the next session
 * without delaying startup.
 *
 * Adheres strictly to Command-Query Separation (CQS) and Single Responsibility Principle (SRP).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isOnnxPackageAvailable, resetOnnxState, getOnnxExtractor } from '../mcp-server/embeddings/onnx-provider.js';

export const ONNX_LOCK_FILENAME = '.onnx-install.lock';
export const ONNX_FAIL_FILENAME = '.onnx-install-failed.json';
export const LOCK_STALE_MS = 10 * 60 * 1000; // 10 minutes
export const FAILURE_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
export const NPM_INSTALL_ARGS = ['install', '--no-package-lock', '--no-audit', '--no-fund', '--omit=dev'];

// ==========================================
// PURE QUERIES (Zero Side Effects)
// ==========================================

export function getOnnxBootstrapPaths(storageDir, pluginRoot) {
  return {
    mcpServerDir: path.join(pluginRoot, 'mcp-server'),
    lockPath: path.join(storageDir, ONNX_LOCK_FILENAME),
    failPath: path.join(storageDir, ONNX_FAIL_FILENAME)
  };
}

export function isOnnxInstalledInDir(mcpServerDir) {
  if (!mcpServerDir) return false;
  try {
    const pkgPath = path.join(mcpServerDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    const req = createRequire(pkgPath);
    req.resolve('@xenova/transformers');
    return true;
  } catch {
    return false;
  }
}

export function isOnnxAutoInstallDisabled(settings = null, env = process.env) {
  const autoEnv = typeof env?.KC_ONNX_AUTO_INSTALL === 'string'
    ? env.KC_ONNX_AUTO_INSTALL.trim().toLowerCase()
    : '';
  if (autoEnv === '0' || autoEnv === 'false' || autoEnv === 'off' || autoEnv === 'no') {
    return true;
  }

  const engineEnv = typeof env?.KC_EMBEDDING_ENGINE === 'string'
    ? env.KC_EMBEDDING_ENGINE.trim().toLowerCase()
    : '';
  if (engineEnv === 'heuristic') {
    return true;
  }

  const settingEngine = typeof settings?.embeddingEngine === 'string'
    ? settings.embeddingEngine.trim().toLowerCase()
    : '';
  if (settingEngine === 'heuristic') {
    return true;
  }

  if (settings && settings.onnxAutoInstall === false) {
    return true;
  }

  return false;
}

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function getOnnxInstallLockState(lockPath, now = Date.now(), isAliveFn = isProcessAlive) {
  if (!lockPath || !fs.existsSync(lockPath)) {
    return { active: false, stale: false, pid: null, startedAt: null };
  }
  try {
    const data = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const pid = Number(data?.pid);
    const startedAt = Number(data?.startedAt);
    if (!Number.isInteger(pid) || !Number.isFinite(startedAt)) {
      return { active: false, stale: true, pid: null, startedAt: null };
    }
    const age = now - startedAt;
    if (age >= 0 && age < LOCK_STALE_MS && isAliveFn(pid)) {
      return { active: true, stale: false, pid, startedAt };
    }
    return { active: false, stale: true, pid, startedAt };
  } catch {
    return { active: false, stale: true, pid: null, startedAt: null };
  }
}

export function isWithinFailureCooldown(failPath, now = Date.now()) {
  if (!failPath || !fs.existsSync(failPath)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(failPath, 'utf8'));
    const failedAt = Number(data?.failedAt);
    if (!Number.isFinite(failedAt)) return false;
    const age = now - failedAt;
    return age >= 0 && age < FAILURE_COOLDOWN_MS;
  } catch {
    return false;
  }
}

export function evaluateOnnxBootstrapNeed({
  pluginRoot,
  storageDir,
  settings = null,
  env = process.env,
  isInstalledFn = isOnnxPackageAvailable,
  now = Date.now(),
  isAliveFn = isProcessAlive
} = {}) {
  if (!pluginRoot || !storageDir) {
    return { action: 'skip', reason: 'missing_paths' };
  }

  if (isOnnxAutoInstallDisabled(settings, env)) {
    return { action: 'skip', reason: 'disabled' };
  }

  if (isInstalledFn()) {
    return { action: 'skip', reason: 'already_installed' };
  }

  const { mcpServerDir, lockPath, failPath } = getOnnxBootstrapPaths(storageDir, pluginRoot);
  if (!fs.existsSync(path.join(mcpServerDir, 'package.json'))) {
    return { action: 'skip', reason: 'missing_package_json' };
  }

  const lockState = getOnnxInstallLockState(lockPath, now, isAliveFn);
  if (lockState.active) {
    return { action: 'in_progress', reason: 'lock_active' };
  }

  if (isWithinFailureCooldown(failPath, now)) {
    return { action: 'skip', reason: 'failure_cooldown' };
  }

  return { action: 'install', reason: 'missing_package' };
}

export function formatOnnxInstallNotice(status) {
  if (status !== 'started' && status !== 'in_progress') {
    return '';
  }
  return (
    `\n> [!IMPORTANT]\n` +
    `> **Local ONNX Semantic Model Installing:** The local ONNX neural embedding model (\`@xenova/transformers\` / \`all-MiniLM-L6-v2\`, 384-d) is being installed in the background and will be available in the next session.\n` +
    `> **Action Required (Display in Chat):** Include a brief one-line notice in your first reply to the user stating that the Knowledge Capture ONNX semantic search model is currently installing in the background and will be available in their next session (this session continues immediately with the 128-d heuristic engine).\n`
  );
}

// ==========================================
// EXPLICIT COMMANDS (State Mutation & Background Worker)
// ==========================================

function safeUnlink(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {}
}

function recordFailureCooldown(failPath, reason, now = Date.now()) {
  try {
    fs.mkdirSync(path.dirname(failPath), { recursive: true });
    fs.writeFileSync(
      failPath,
      JSON.stringify({ failedAt: now, reason: String(reason || 'unknown') }, null, 2) + '\n',
      'utf8'
    );
  } catch {}
}

export function triggerOnnxBackgroundInstall({
  pluginRoot,
  storageDir,
  settings = null,
  env = process.env,
  isInstalledFn = isOnnxPackageAvailable,
  spawnFn = spawn,
  now = Date.now(),
  isAliveFn = isProcessAlive
} = {}) {
  const decision = evaluateOnnxBootstrapNeed({
    pluginRoot,
    storageDir,
    settings,
    env,
    isInstalledFn,
    now,
    isAliveFn
  });

  if (decision.action === 'skip') {
    return { status: 'skipped', reason: decision.reason, notice: '' };
  }

  if (decision.action === 'in_progress') {
    return {
      status: 'in_progress',
      reason: decision.reason,
      notice: formatOnnxInstallNotice('in_progress')
    };
  }

  const { mcpServerDir, lockPath, failPath } = getOnnxBootstrapPaths(storageDir, pluginRoot);
  fs.mkdirSync(storageDir, { recursive: true });

  const lockState = getOnnxInstallLockState(lockPath, now, isAliveFn);
  if (lockState.stale) {
    safeUnlink(lockPath);
  }

  try {
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, startedAt: now }),
      { encoding: 'utf8', flag: 'wx' }
    );
  } catch (err) {
    if (err?.code === 'EEXIST') {
      return {
        status: 'in_progress',
        reason: 'lock_race',
        notice: formatOnnxInstallNotice('in_progress')
      };
    }
    return { status: 'failed', reason: err?.message || 'lock_write_failed', notice: '' };
  }

  try {
    const workerScript = fileURLToPath(import.meta.url);
    const child = spawnFn(
      process.execPath,
      [workerScript, '--run-install', '--mcp-dir', mcpServerDir, '--storage-dir', storageDir],
      {
        cwd: mcpServerDir,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...env }
      }
    );
    if (child && typeof child.on === 'function') {
      child.on('error', () => {});
    }
    if (Number.isInteger(child?.pid) && child.pid > 0) {
      try {
        fs.writeFileSync(
          lockPath,
          JSON.stringify({ pid: child.pid, startedAt: now }),
          'utf8'
        );
      } catch {}
    }
    if (child && typeof child.unref === 'function') {
      child.unref();
    }
    return {
      status: 'started',
      reason: 'spawned',
      pid: child?.pid ?? null,
      notice: formatOnnxInstallNotice('started')
    };
  } catch (err) {
    safeUnlink(lockPath);
    recordFailureCooldown(failPath, err?.message || 'spawn_failed', now);
    return { status: 'failed', reason: err?.message || 'spawn_failed', notice: '' };
  }
}

export async function runOnnxInstallWorker({
  mcpServerDir,
  storageDir,
  execFn = spawnSync,
  isInstalledFn = null,
  warmModelFn = null,
  platform = process.platform,
  now = Date.now()
} = {}) {
  if (!mcpServerDir || !storageDir) {
    return { ok: false, reason: 'missing_arguments' };
  }

  const lockPath = path.join(storageDir, ONNX_LOCK_FILENAME);
  const failPath = path.join(storageDir, ONNX_FAIL_FILENAME);

  try {
    fs.mkdirSync(storageDir, { recursive: true });
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, startedAt: now }),
      'utf8'
    );

    const isWin = platform === 'win32';
    const npmCmd = isWin ? 'npm.cmd' : 'npm';
    const res = execFn(npmCmd, NPM_INSTALL_ARGS, {
      cwd: mcpServerDir,
      shell: isWin,
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5 * 60 * 1000
    });

    if (res && res.status === 0 && !res.error) {
      const installed = typeof isInstalledFn === 'function'
        ? Boolean(isInstalledFn())
        : (execFn === spawnSync ? isOnnxInstalledInDir(mcpServerDir) : true);
      if (!installed) {
        const reason = 'npm install exited 0 but @xenova/transformers is not installed (optional dependency skipped or failed)';
        recordFailureCooldown(failPath, reason, now);
        return { ok: false, reason };
      }

      safeUnlink(failPath);
      try {
        if (typeof warmModelFn === 'function') {
          await warmModelFn();
        } else {
          resetOnnxState();
          await getOnnxExtractor();
        }
      } catch {
        // Model pre-warm failure is non-fatal; it will download on first inference
      }
      return { ok: true };
    }

    const reason = res?.error?.message || `npm install exited with status ${res?.status ?? 'unknown'}`;
    recordFailureCooldown(failPath, reason, now);
    return { ok: false, reason };
  } catch (err) {
    const reason = err?.message || 'worker_exception';
    recordFailureCooldown(failPath, reason, now);
    return { ok: false, reason };
  } finally {
    try {
      if (fs.existsSync(lockPath)) {
        const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (!Number.isInteger(raw?.pid) || raw.pid === process.pid) {
          safeUnlink(lockPath);
        }
      }
    } catch {
      safeUnlink(lockPath);
    }
  }
}

// ==========================================
// CLI WORKER ENTRYPOINT
// ==========================================

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      'run-install': { type: 'boolean', default: false },
      'mcp-dir': { type: 'string' },
      'storage-dir': { type: 'string' }
    },
    strict: true
  });

  if (values['run-install']) {
    runOnnxInstallWorker({
      mcpServerDir: values['mcp-dir'],
      storageDir: values['storage-dir']
    })
      .then((res) => process.exit(res.ok ? 0 : 1))
      .catch(() => process.exit(1));
  }
}
