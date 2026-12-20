import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getStorageDir, getGitExecEnv, stripMdExt } from './storage-paths.js';
import { atomicWriteFileSync, parsePorcelainZ } from './memory-store.js';
import { findMarkdownFiles } from '../retrieval/shadow-resolver.js';

const DEFAULT_MIN_TOOL_STEPS = 6;
const STALE_STATE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const MAX_TRANSCRIPT_BYTES = 5 * 1024 * 1024;

const NON_TOOL_ANTIGRAVITY_STEPS = new Set([
  'CORTEX_STEP_TYPE_USER_INPUT',
  'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
  'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
  'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE',
  'CORTEX_STEP_TYPE_CHECKPOINT',
  'CORTEX_STEP_TYPE_CONVERSATION_HISTORY'
]);

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex').slice(0, 16);
}

/**
 * Pure query: Returns the directory holding per-conversation Stop capture gate state files.
 */
export function getCaptureGateDir() {
  return path.join(getStorageDir(), '.capture-gate');
}

/**
 * Pure query: Derives a safe filename key from conversationId / session_id or workspaceRoot.
 */
export function resolveConversationKey(payload = {}, workspaceRoot = process.cwd()) {
  const safePayload = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};
  const rawId = safePayload.conversationId || safePayload.session_id || safePayload.sessionId || '';
  if (typeof rawId === 'string' && rawId.trim()) {
    const cleaned = rawId.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
    if (cleaned) return cleaned;
  }
  const resolvedWs = path.resolve(workspaceRoot || process.cwd());
  return `ws_${sha256Hex(resolvedWs)}`;
}

function getStateFilePath(conversationKey) {
  return path.join(getCaptureGateDir(), `${conversationKey}.json`);
}

function readGitWorkspaceSignals(workspaceRoot) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const gitEnv = getGitExecEnv();
  let insideWorkTree = false;

  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: resolvedRoot,
      encoding: 'utf8',
      timeout: 2000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    insideWorkTree = out === 'true';
  } catch {}

  if (!insideWorkTree) {
    return {
      isGit: false,
      headCommit: null,
      dirtyFingerprint: '',
      modifiedFilesCount: 0,
      modifiedFilesSample: []
    };
  }

  let headCommit = null;
  try {
    const rev = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: resolvedRoot,
      encoding: 'utf8',
      timeout: 2000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (rev) headCommit = rev;
  } catch {}

  let dirtyFingerprint = '';
  let modifiedFilesCount = 0;
  let modifiedFilesSample = [];
  try {
    const statusOut = execFileSync('git', ['status', '--porcelain', '-z'], {
      cwd: resolvedRoot,
      encoding: 'utf8',
      timeout: 2500,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const parsed = parsePorcelainZ(statusOut);
    if (parsed.length > 0) {
      const normalized = parsed
        .map(e => `${(e.status || '').trim()}:${e.file}`)
        .sort()
        .join('\n');
      dirtyFingerprint = sha256Hex(normalized);
      modifiedFilesCount = parsed.length;
      modifiedFilesSample = parsed.slice(0, 5).map(e => e.file);
    }
  } catch {}

  return {
    isGit: true,
    headCommit,
    dirtyFingerprint,
    modifiedFilesCount,
    modifiedFilesSample
  };
}

function readLatestMemoryMtimeMs(workspaceRoot) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const paths = resolveStoragePaths(resolvedRoot);
  let latestMs = 0;

  for (const dir of [paths.workspaceDir, paths.privateDir]) {
    try {
      const files = findMarkdownFiles(dir);
      for (const filePath of files) {
        if (stripMdExt(filePath).toUpperCase() === 'README') continue;
        const stat = fs.statSync(filePath);
        if (stat.mtimeMs > latestMs) {
          latestMs = stat.mtimeMs;
        }
      }
    } catch {}
  }

  return latestMs;
}

/**
 * Pure query: Deterministically counts structured tool invocations in a JSONL or JSON transcript file.
 * Performs zero regex matching over natural-language prose.
 */
export function countTranscriptToolSteps(transcriptPath) {
  if (!transcriptPath || typeof transcriptPath !== 'string') return 0;
  const resolvedPath = transcriptPath.trim();
  if (!resolvedPath || !fs.existsSync(resolvedPath)) return 0;

  try {
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size === 0) return 0;

    let raw = '';
    if (stat.size <= MAX_TRANSCRIPT_BYTES) {
      raw = fs.readFileSync(resolvedPath, 'utf8');
    } else {
      const fd = fs.openSync(resolvedPath, 'r');
      try {
        const buf = Buffer.alloc(MAX_TRANSCRIPT_BYTES);
        const bytesRead = fs.readSync(fd, buf, 0, MAX_TRANSCRIPT_BYTES, stat.size - MAX_TRANSCRIPT_BYTES);
        raw = buf.subarray(0, bytesRead).toString('utf8');
        const firstNl = raw.indexOf('\n');
        if (firstNl !== -1) raw = raw.slice(firstNl + 1);
      } finally {
        fs.closeSync(fd);
      }
    }

    const trimmed = raw.trim();
    if (!trimmed) return 0;

    const countInEntry = (obj) => {
      if (!obj || typeof obj !== 'object') return 0;
      // Claude Code assistant message with content blocks
      const contentBlocks = Array.isArray(obj.message?.content)
        ? obj.message.content
        : (Array.isArray(obj.content) ? obj.content : null);
      if (contentBlocks) {
        let blockTools = 0;
        for (const block of contentBlocks) {
          if (block && typeof block === 'object' && (block.type === 'tool_use' || block.toolCall)) {
            blockTools++;
          }
        }
        if (blockTools > 0) return blockTools;
      }

      // Direct structured tool-call records (Antigravity & generic JSONL)
      if (obj.type === 'tool_use' || obj.toolCall || obj.functionCall) {
        return 1;
      }
      if (typeof obj.type === 'string' && obj.type.startsWith('CORTEX_STEP_TYPE_')) {
        return NON_TOOL_ANTIGRAVITY_STEPS.has(obj.type) ? 0 : 1;
      }
      return 0;
    };

    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) return 0;
      let total = 0;
      for (const item of parsed) total += countInEntry(item);
      return total;
    }

    let total = 0;
    const lines = trimmed.split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        total += countInEntry(JSON.parse(line));
      } catch {}
    }
    return total;
  } catch {
    return 0;
  }
}

/**
 * Pure query: Reads persisted per-conversation capture gate state if present.
 */
export function readCaptureGateState(conversationKey) {
  if (!conversationKey || typeof conversationKey !== 'string') return null;
  const filePath = getStateFilePath(conversationKey);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Explicit command: Records session-start baseline state for deterministic delta detection on Stop.
 */
export function recordSessionBaseline(workspaceRoot = process.cwd(), payload = {}) {
  const safePayload = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const conversationKey = resolveConversationKey(safePayload, resolvedRoot);
  const gitSignals = readGitWorkspaceSignals(resolvedRoot);
  const transcriptPath = safePayload.transcriptPath || safePayload.transcript_path || null;
  const baselineToolSteps = countTranscriptToolSteps(transcriptPath);
  const baselineMemoryLatestMtimeMs = readLatestMemoryMtimeMs(resolvedRoot);

  const state = {
    conversationKey,
    workspaceRoot: resolvedRoot,
    startedAtMs: Date.now(),
    baselineHeadCommit: gitSignals.headCommit,
    baselineDirtyFingerprint: gitSignals.dirtyFingerprint,
    baselineMemoryLatestMtimeMs,
    baselineToolSteps,
    lastCheckedToolSteps: baselineToolSteps,
    lastPromptedFingerprint: null,
    lastPromptedAtMs: null,
    promptCount: 0
  };

  const gateDir = getCaptureGateDir();
  if (!fs.existsSync(gateDir)) {
    fs.mkdirSync(gateDir, { recursive: true });
  }
  atomicWriteFileSync(getStateFilePath(conversationKey), JSON.stringify(state, null, 2), 'utf8');
  return state;
}

/**
 * Explicit command: Records that the Stop capture gate prompted for the current milestone fingerprint.
 */
export function recordStopGatePrompt(conversationKey, evaluation, workspaceRoot = process.cwd()) {
  if (!conversationKey || !evaluation || typeof evaluation !== 'object') return null;
  const existing = readCaptureGateState(conversationKey) || {
    conversationKey,
    workspaceRoot: path.resolve(workspaceRoot || process.cwd()),
    startedAtMs: Date.now(),
    baselineHeadCommit: evaluation.currentHeadCommit ?? null,
    baselineDirtyFingerprint: evaluation.currentDirtyFingerprint ?? '',
    baselineMemoryLatestMtimeMs: evaluation.latestMemoryMtimeMs ?? 0,
    baselineToolSteps: 0,
    promptCount: 0
  };

  const updated = {
    ...existing,
    lastCheckedToolSteps: evaluation.currentToolSteps ?? existing.lastCheckedToolSteps ?? 0,
    lastPromptedFingerprint: evaluation.milestoneFingerprint || null,
    lastPromptedAtMs: Date.now(),
    promptCount: (existing.promptCount || 0) + 1
  };

  const gateDir = getCaptureGateDir();
  if (!fs.existsSync(gateDir)) {
    fs.mkdirSync(gateDir, { recursive: true });
  }
  atomicWriteFileSync(getStateFilePath(conversationKey), JSON.stringify(updated, null, 2), 'utf8');
  return updated;
}

/**
 * Explicit command: Prunes stale capture-gate state files older than maxAgeMs.
 */
export function pruneStaleCaptureGateStates(maxAgeMs = STALE_STATE_MAX_AGE_MS) {
  const gateDir = getCaptureGateDir();
  if (!fs.existsSync(gateDir)) return 0;
  let removed = 0;
  const cutoff = Date.now() - maxAgeMs;
  try {
    const entries = fs.readdirSync(gateDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const fullPath = path.join(gateDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
          removed++;
        }
      } catch {}
    }
  } catch {}
  return removed;
}

/**
 * Pure query: Deterministically evaluates whether the Stop lifecycle hook should trigger
 * one host-agent kc-capture review pass. Side-effect free (caller persists state via recordStopGatePrompt).
 */
export function evaluateStopCaptureGate(workspaceRoot = process.cwd(), payload = {}, options = {}) {
  const safePayload = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};
  const safeOptions = (options && typeof options === 'object' && !Array.isArray(options)) ? options : {};
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const conversationKey = resolveConversationKey(safePayload, resolvedRoot);

  // 1. Kill switch via environment variable
  const envEnabled = String(process.env.KC_STOP_GATE_ENABLED ?? '1').trim().toLowerCase();
  if (envEnabled === '0' || envEnabled === 'false' || envEnabled === 'off') {
    return { shouldContinue: false, skipReason: 'disabled_by_env', conversationKey, signals: [] };
  }

  // 2. Mandatory loop & non-idle guards (Antigravity + Claude Code)
  if (safePayload.continuationActive === true) {
    return { shouldContinue: false, skipReason: 'continuation_active', conversationKey, signals: [] };
  }
  if (safePayload.stop_hook_active === true) {
    return { shouldContinue: false, skipReason: 'stop_hook_active', conversationKey, signals: [] };
  }
  if (safePayload.fullyIdle === false) {
    return { shouldContinue: false, skipReason: 'not_fully_idle', conversationKey, signals: [] };
  }
  if (typeof safePayload.terminationReason === 'string' && safePayload.terminationReason && safePayload.terminationReason !== 'NO_TOOL_CALL') {
    return { shouldContinue: false, skipReason: 'non_normal_termination', conversationKey, signals: [] };
  }

  const rawMinSteps = safeOptions.minToolSteps ?? process.env.KC_STOP_GATE_MIN_TOOL_STEPS;
  const parsedMinSteps = Number(rawMinSteps);
  const minToolSteps = (Number.isInteger(parsedMinSteps) && parsedMinSteps >= 2)
    ? parsedMinSteps
    : DEFAULT_MIN_TOOL_STEPS;

  const state = readCaptureGateState(conversationKey);
  const gitSignals = readGitWorkspaceSignals(resolvedRoot);
  const transcriptPath = safePayload.transcriptPath || safePayload.transcript_path || null;
  const currentToolSteps = countTranscriptToolSteps(transcriptPath);
  const latestMemoryMtimeMs = readLatestMemoryMtimeMs(resolvedRoot);

  // 3. Suppression if a memory entry was saved after the session started / last prompt
  const checkpointMs = state
    ? Math.max(state.startedAtMs || 0, state.lastPromptedAtMs || 0, state.baselineMemoryLatestMtimeMs || 0)
    : 0;
  if (state && latestMemoryMtimeMs > checkpointMs) {
    return {
      shouldContinue: false,
      skipReason: 'memory_already_captured',
      conversationKey,
      signals: [],
      latestMemoryMtimeMs
    };
  }

  // 4. Deterministic substantive-work signals (zero prose regexes)
  const signals = [];

  if (state && gitSignals.headCommit && gitSignals.headCommit !== state.baselineHeadCommit) {
    signals.push('commits_advanced');
  }

  if (gitSignals.modifiedFilesCount > 0) {
    const baselineDirty = state ? (state.baselineDirtyFingerprint || '') : '';
    if (!state || gitSignals.dirtyFingerprint !== baselineDirty) {
      signals.push('uncommitted_changes');
    }
  }

  const refSteps = state ? (state.lastCheckedToolSteps ?? state.baselineToolSteps ?? 0) : 0;
  const deltaToolSteps = Math.max(0, currentToolSteps - refSteps);
  if (deltaToolSteps >= minToolSteps) {
    signals.push('substantive_investigation');
  }

  if (signals.length === 0) {
    return {
      shouldContinue: false,
      skipReason: 'no_substantive_signals',
      conversationKey,
      signals: [],
      currentToolSteps,
      currentHeadCommit: gitSignals.headCommit,
      currentDirtyFingerprint: gitSignals.dirtyFingerprint,
      latestMemoryMtimeMs
    };
  }

  // 5. Milestone fingerprint debounce (fire at most once per unique work milestone)
  const stepBucket = Math.floor(currentToolSteps / minToolSteps);
  const milestoneFingerprint = sha256Hex(JSON.stringify({
    head: gitSignals.headCommit,
    dirty: gitSignals.dirtyFingerprint,
    stepBucket
  }));

  if (state && state.lastPromptedFingerprint === milestoneFingerprint) {
    return {
      shouldContinue: false,
      skipReason: 'already_prompted_for_milestone',
      conversationKey,
      signals,
      milestoneFingerprint,
      currentToolSteps,
      currentHeadCommit: gitSignals.headCommit,
      currentDirtyFingerprint: gitSignals.dirtyFingerprint,
      latestMemoryMtimeMs
    };
  }

  const signalSummary = signals.join(', ');
  const reason = [
    `Knowledge Capture Post-Task Gate triggered (signals: ${signalSummary}; 0 memory updates since last checkpoint).`,
    'Briefly evaluate whether any durable, actionable, novel lessons, tool gotchas, architectural conventions, or user preferences emerged during this session.',
    'If YES: execute the kc-capture pre-scan (get_memory_summary or bounded search_memories), prioritize Full-Envelope Repurposing (EXTEND / REPURPOSE-SLUG / MERGE), present the Candidate Approval Table, and halt for explicit human consent (never write memory files without approval).',
    'If NO durable insights emerged: confirm concisely in one sentence and conclude.'
  ].join(' ');

  return {
    shouldContinue: true,
    skipReason: null,
    conversationKey,
    signals,
    milestoneFingerprint,
    currentToolSteps,
    deltaToolSteps,
    currentHeadCommit: gitSignals.headCommit,
    currentDirtyFingerprint: gitSignals.dirtyFingerprint,
    modifiedFilesCount: gitSignals.modifiedFilesCount,
    latestMemoryMtimeMs,
    reason
  };
}
