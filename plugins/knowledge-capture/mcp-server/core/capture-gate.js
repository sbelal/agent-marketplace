import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getStorageDir, getGitExecEnv, stripMdExt } from './storage-paths.js';
import { atomicWriteFileSync, parsePorcelainZ } from './memory-store.js';
import { findMarkdownFiles } from '../retrieval/shadow-resolver.js';

const STALE_STATE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const MAX_TRANSCRIPT_BYTES = 5 * 1024 * 1024;
const MAX_STREAM_TRANSCRIPT_BYTES = 100 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 1024 * 1024;
const MAX_FOLLOWUPS_PER_MILESTONE = 1;
const SAFE_CONVERSATION_KEY_RE = /^[a-zA-Z0-9_-]{1,120}$/;

const MUTATING_TOOL_NAMES = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write',
  'edit',
  'multiedit',
  'notebookedit'
]);

const MUTATING_ANTIGRAVITY_STEP_TYPES = new Set([
  'CORTEX_STEP_TYPE_WRITE_FILE',
  'CORTEX_STEP_TYPE_EDIT_FILE',
  'CORTEX_STEP_TYPE_WRITE_TO_FILE',
  'CORTEX_STEP_TYPE_REPLACE_FILE_CONTENT',
  'CORTEX_STEP_TYPE_MULTI_REPLACE_FILE_CONTENT'
]);

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex').slice(0, 16);
}

function hashUserInput(payload) {
  const raw = payload && typeof payload.lastUserInput === 'string' ? payload.lastUserInput.trim() : '';
  return raw ? sha256Hex(raw) : null;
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
  if (typeof conversationKey !== 'string' || !SAFE_CONVERSATION_KEY_RE.test(conversationKey)) {
    throw new Error(`Invalid conversationKey "${String(conversationKey || '')}": must match ${SAFE_CONVERSATION_KEY_RE}.`);
  }
  const gateDir = path.resolve(getCaptureGateDir());
  const filePath = path.resolve(gateDir, `${conversationKey}.json`);
  const rel = path.relative(gateDir, filePath);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`Security error: conversationKey "${conversationKey}" escapes capture-gate directory.`);
  }
  return filePath;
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

  let repoTopLevel = resolvedRoot;
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: resolvedRoot,
      encoding: 'utf8',
      timeout: 2000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    if (top) repoTopLevel = top;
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
      const sorted = [...parsed].sort((a, b) => a.file.localeCompare(b.file));
      const normalized = sorted
        .map((e, idx) => {
          let sig = '';
          if (idx < 50) {
            const fullPath = path.resolve(repoTopLevel, e.file);
            try {
              const st = fs.statSync(fullPath);
              if (st.isFile()) {
                sig = st.size <= 256 * 1024
                  ? crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex').slice(0, 12)
                  : `${st.size}:${Math.trunc(st.mtimeMs)}`;
              } else if (st.isDirectory()) {
                sig = 'dir';
              }
            } catch {
              sig = 'deleted';
            }
          }
          return `${(e.status || '').trim()}:${e.file}:${sig}`;
        })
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

function isMutatingToolName(name) {
  if (typeof name !== 'string' || !name.trim()) return false;
  const normalized = name.trim().toLowerCase().replace(/^default_api:/, '');
  return MUTATING_TOOL_NAMES.has(normalized);
}

/**
 * Pure query: Deterministically inspects structured transcript JSONL/JSON entries for:
 * - file-mutating tool invocations (excludes read-only Q&A exploration tools)
 * - structured tool/command error events (detects trial-and-error debugging recoveries)
 * - transcript byte size (detects new user turns)
 * Performs zero regex matching over natural-language prose.
 */
export function inspectTranscriptSignals(transcriptPath) {
  const empty = { sizeBytes: 0, mutatingToolCount: 0, toolErrorCount: 0 };
  if (!transcriptPath || typeof transcriptPath !== 'string') return empty;
  const resolvedPath = transcriptPath.trim();
  if (!resolvedPath || !fs.existsSync(resolvedPath)) return empty;

  try {
    const stat = fs.statSync(resolvedPath);
    if (!stat.isFile() || stat.size === 0) return empty;
    const sizeBytes = stat.size;

    let mutatingToolCount = 0;
    let toolErrorCount = 0;

    const inspectEntry = (obj) => {
      if (!obj || typeof obj !== 'object') return;

      // Inspect Claude Code / nested content block arrays
      const contentBlocks = Array.isArray(obj.message?.content)
        ? obj.message.content
        : (Array.isArray(obj.content) ? obj.content : null);
      if (contentBlocks) {
        for (const block of contentBlocks) {
          if (!block || typeof block !== 'object') continue;
          if (block.type === 'tool_use' && isMutatingToolName(block.name)) {
            mutatingToolCount++;
          }
          if (block.toolCall && isMutatingToolName(block.toolCall.name)) {
            mutatingToolCount++;
          }
          if (block.type === 'tool_result' && block.is_error === true) {
            toolErrorCount++;
          }
        }
      }

      // Inspect top-level structured tool records (Antigravity & generic JSONL)
      if (obj.type === 'tool_use' && isMutatingToolName(obj.name)) {
        mutatingToolCount++;
      } else if (obj.toolCall && isMutatingToolName(obj.toolCall.name)) {
        mutatingToolCount++;
      } else if (obj.functionCall && isMutatingToolName(obj.functionCall.name)) {
        mutatingToolCount++;
      } else if (typeof obj.type === 'string' && MUTATING_ANTIGRAVITY_STEP_TYPES.has(obj.type)) {
        mutatingToolCount++;
      }

      const hasExplicitErrorStr = typeof obj.error === 'string' && obj.error.trim().length > 0;
      const hasErrorStatus = obj.status === 'ERROR' || obj.status === 'CORTEX_STEP_STATUS_ERROR';
      const hasNonZeroExit = typeof obj.exitCode === 'number' && Number.isFinite(obj.exitCode) && obj.exitCode !== 0;
      if (obj.is_error === true || hasExplicitErrorStr || hasErrorStatus || hasNonZeroExit) {
        toolErrorCount++;
      }
    };

    if (sizeBytes <= MAX_TRANSCRIPT_BYTES) {
      const raw = fs.readFileSync(resolvedPath, 'utf8');
      const trimmed = raw.trim();
      if (!trimmed) return { sizeBytes, mutatingToolCount: 0, toolErrorCount: 0 };

      if (trimmed.startsWith('[')) {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          for (const item of parsed) inspectEntry(item);
        }
        return { sizeBytes, mutatingToolCount, toolErrorCount };
      }

      const lines = trimmed.split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          inspectEntry(JSON.parse(line));
        } catch {}
      }
      return { sizeBytes, mutatingToolCount, toolErrorCount };
    }

    // Streaming O(1)-memory scan for large transcripts (>5 MB) so monotonic totals never drop on tail-window eviction
    const fd = fs.openSync(resolvedPath, 'r');
    try {
      const headBuf = Buffer.alloc(64);
      const headRead = fs.readSync(fd, headBuf, 0, 64, 0);
      const headText = headBuf.subarray(0, headRead).toString('utf8').trimStart();
      if (headText.startsWith('[')) {
        // Large JSON array transcript: parse full array up to 25 MB cap
        if (sizeBytes <= 25 * 1024 * 1024) {
          const fullRaw = fs.readFileSync(resolvedPath, 'utf8').trim();
          const parsed = JSON.parse(fullRaw);
          if (Array.isArray(parsed)) {
            for (const item of parsed) inspectEntry(item);
          }
        }
        return { sizeBytes, mutatingToolCount, toolErrorCount };
      }

      const buf = Buffer.alloc(STREAM_CHUNK_BYTES);
      let offset = 0;
      let carry = '';
      const scanLimit = Math.min(sizeBytes, MAX_STREAM_TRANSCRIPT_BYTES);
      while (offset < scanLimit) {
        const toRead = Math.min(STREAM_CHUNK_BYTES, scanLimit - offset);
        const bytesRead = fs.readSync(fd, buf, 0, toRead, offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
        const text = carry + buf.subarray(0, bytesRead).toString('utf8');
        const lines = text.split(/\r?\n/);
        carry = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            inspectEntry(JSON.parse(line));
          } catch {}
        }
      }
      if (carry.trim()) {
        try {
          inspectEntry(JSON.parse(carry));
        } catch {}
      }
    } finally {
      fs.closeSync(fd);
    }

    return { sizeBytes, mutatingToolCount, toolErrorCount };
  } catch {
    return empty;
  }
}

/**
 * Pure query: Reads persisted per-conversation capture gate state if present.
 */
export function readCaptureGateState(conversationKey) {
  if (!conversationKey || typeof conversationKey !== 'string') return null;
  let filePath;
  try {
    filePath = getStateFilePath(conversationKey);
  } catch {
    return null;
  }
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
  const transcriptSignals = inspectTranscriptSignals(transcriptPath);
  const baselineMemoryLatestMtimeMs = readLatestMemoryMtimeMs(resolvedRoot);

  const state = {
    conversationKey,
    workspaceRoot: resolvedRoot,
    startedAtMs: Date.now(),
    baselineHeadCommit: gitSignals.headCommit,
    baselineDirtyFingerprint: gitSignals.dirtyFingerprint,
    baselineMemoryLatestMtimeMs,
    baselineMutatingToolCount: transcriptSignals.mutatingToolCount,
    baselineToolErrorCount: transcriptSignals.toolErrorCount,
    lastCheckedMutatingToolCount: transcriptSignals.mutatingToolCount,
    lastCheckedToolErrorCount: transcriptSignals.toolErrorCount,
    lastPromptedFingerprint: null,
    lastPromptedAtMs: null,
    lastPromptedUserInputHash: null,
    lastPromptedTranscriptBytes: transcriptSignals.sizeBytes,
    awaitingFollowupCheck: false,
    followupCountForMilestone: 0,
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
 * Explicit command: Records that the Stop capture gate prompted for a milestone or follow-up check.
 */
export function recordStopGatePrompt(conversationKey, evaluation, workspaceRoot = process.cwd()) {
  if (!conversationKey || !evaluation || typeof evaluation !== 'object') return null;
  const statePath = getStateFilePath(conversationKey);
  const existing = readCaptureGateState(conversationKey) || {
    conversationKey,
    workspaceRoot: path.resolve(workspaceRoot || process.cwd()),
    startedAtMs: Date.now(),
    baselineHeadCommit: evaluation.currentHeadCommit ?? null,
    baselineDirtyFingerprint: evaluation.currentDirtyFingerprint ?? '',
    baselineMemoryLatestMtimeMs: evaluation.latestMemoryMtimeMs ?? 0,
    baselineMutatingToolCount: 0,
    baselineToolErrorCount: 0,
    promptCount: 0
  };

  const updated = {
    ...existing,
    lastCheckedMutatingToolCount: evaluation.currentMutatingToolCount ?? existing.lastCheckedMutatingToolCount ?? 0,
    lastCheckedToolErrorCount: evaluation.currentToolErrorCount ?? existing.lastCheckedToolErrorCount ?? 0,
    lastPromptedFingerprint: evaluation.milestoneFingerprint ?? existing.lastPromptedFingerprint ?? null,
    lastPromptedAtMs: Date.now(),
    lastPromptedUserInputHash: evaluation.currentUserInputHash ?? existing.lastPromptedUserInputHash ?? null,
    lastPromptedTranscriptBytes: evaluation.currentTranscriptBytes ?? existing.lastPromptedTranscriptBytes ?? 0,
    awaitingFollowupCheck: Boolean(evaluation.nextAwaitingFollowup),
    followupCountForMilestone: evaluation.nextFollowupCount ?? 0,
    promptCount: (existing.promptCount || 0) + 1
  };

  const gateDir = getCaptureGateDir();
  if (!fs.existsSync(gateDir)) {
    fs.mkdirSync(gateDir, { recursive: true });
  }
  atomicWriteFileSync(statePath, JSON.stringify(updated, null, 2), 'utf8');
  return updated;
}

/**
 * Explicit command: Clears awaitingFollowupCheck and, when evaluation checkpoint data is supplied
 * (e.g. after memory_already_captured), advances baseline memory/git/transcript checkpoints so
 * subsequent work in the same conversation is not permanently suppressed.
 */
export function clearCaptureGateFollowup(conversationKey, evaluation = null) {
  if (!conversationKey) return null;
  const statePath = getStateFilePath(conversationKey);
  const existing = readCaptureGateState(conversationKey);
  if (!existing) return null;
  const hasCheckpointAdvance = Boolean(
    evaluation &&
    typeof evaluation === 'object' &&
    evaluation.recordCaptureCheckpoint === true
  );
  if (!existing.awaitingFollowupCheck && !hasCheckpointAdvance) return existing;
  const updated = {
    ...existing,
    awaitingFollowupCheck: false,
    followupCountForMilestone: 0
  };
  if (hasCheckpointAdvance) {
    if (typeof evaluation.latestMemoryMtimeMs === 'number' && Number.isFinite(evaluation.latestMemoryMtimeMs)) {
      updated.baselineMemoryLatestMtimeMs = Math.max(
        existing.baselineMemoryLatestMtimeMs || 0,
        evaluation.latestMemoryMtimeMs
      );
    }
    if (evaluation.currentHeadCommit !== undefined) {
      updated.baselineHeadCommit = evaluation.currentHeadCommit;
    }
    if (typeof evaluation.currentDirtyFingerprint === 'string') {
      updated.baselineDirtyFingerprint = evaluation.currentDirtyFingerprint;
    }
    if (typeof evaluation.currentMutatingToolCount === 'number' && Number.isFinite(evaluation.currentMutatingToolCount)) {
      updated.lastCheckedMutatingToolCount = evaluation.currentMutatingToolCount;
    }
    if (typeof evaluation.currentToolErrorCount === 'number' && Number.isFinite(evaluation.currentToolErrorCount)) {
      updated.lastCheckedToolErrorCount = evaluation.currentToolErrorCount;
    }
    if (evaluation.milestoneFingerprint) {
      updated.lastPromptedFingerprint = evaluation.milestoneFingerprint;
    }
    if (evaluation.currentUserInputHash !== undefined) {
      updated.lastPromptedUserInputHash = evaluation.currentUserInputHash;
    }
    if (typeof evaluation.currentTranscriptBytes === 'number' && Number.isFinite(evaluation.currentTranscriptBytes)) {
      updated.lastPromptedTranscriptBytes = evaluation.currentTranscriptBytes;
    }
  }
  atomicWriteFileSync(statePath, JSON.stringify(updated, null, 2), 'utf8');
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
 * one host-agent kc-capture review pass. Side-effect free.
 *
 * Strictly silent during pure Q&A / read-only exploration turns (zero writes, zero Git deltas,
 * zero tool errors). Triggers on:
 * - Tier 1 (Highest): post_work_user_followup (user's confirmation turn after a work/revision milestone)
 * - Tier 2 (Targeted): error_recovery_detected (structured tool error resolved cleanly)
 * - Tier 3 (Lower): commits_advanced, uncommitted_changes, or artifact_mutated (strict anti-fatigue bar)
 */
export function evaluateStopCaptureGate(workspaceRoot = process.cwd(), payload = {}) {
  const safePayload = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};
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

  const state = readCaptureGateState(conversationKey);
  const gitSignals = readGitWorkspaceSignals(resolvedRoot);
  const transcriptPath = safePayload.transcriptPath || safePayload.transcript_path || null;
  const transcriptSignals = inspectTranscriptSignals(transcriptPath);
  const latestMemoryMtimeMs = readLatestMemoryMtimeMs(resolvedRoot);
  const currentUserInputHash = hashUserInput(safePayload);

  const milestoneFingerprint = sha256Hex(JSON.stringify({
    head: gitSignals.headCommit,
    dirty: gitSignals.dirtyFingerprint,
    mut: transcriptSignals.mutatingToolCount,
    err: transcriptSignals.toolErrorCount
  }));

  // 3. Suppression if a memory entry was saved after the session started / last prompt
  const checkpointMs = state
    ? Math.max(state.startedAtMs || 0, state.lastPromptedAtMs || 0, state.baselineMemoryLatestMtimeMs || 0)
    : 0;
  if (state && latestMemoryMtimeMs > checkpointMs) {
    return {
      shouldContinue: false,
      skipReason: 'memory_already_captured',
      clearFollowup: Boolean(state.awaitingFollowupCheck),
      recordCaptureCheckpoint: true,
      conversationKey,
      signals: [],
      milestoneFingerprint,
      currentHeadCommit: gitSignals.headCommit,
      currentDirtyFingerprint: gitSignals.dirtyFingerprint,
      currentMutatingToolCount: transcriptSignals.mutatingToolCount,
      currentToolErrorCount: transcriptSignals.toolErrorCount,
      currentTranscriptBytes: transcriptSignals.sizeBytes,
      currentUserInputHash,
      latestMemoryMtimeMs
    };
  }

  // 4. Deterministic primary work / recovery signals (pure Q&A reads trigger NONE of these)
  const primarySignals = [];

  if (state && gitSignals.headCommit && gitSignals.headCommit !== state.baselineHeadCommit) {
    primarySignals.push('commits_advanced');
  }

  if (gitSignals.modifiedFilesCount > 0) {
    const baselineDirty = state ? (state.baselineDirtyFingerprint || '') : '';
    if (!state || gitSignals.dirtyFingerprint !== baselineDirty) {
      primarySignals.push('uncommitted_changes');
    }
  }

  const refMutating = state ? (state.lastCheckedMutatingToolCount ?? state.baselineMutatingToolCount ?? 0) : 0;
  if (transcriptSignals.mutatingToolCount > refMutating) {
    primarySignals.push('artifact_mutated');
  }

  const refErrors = state ? (state.lastCheckedToolErrorCount ?? state.baselineToolErrorCount ?? 0) : 0;
  if (transcriptSignals.toolErrorCount > refErrors) {
    primarySignals.push('error_recovery_detected');
  }

  // Case A: New primary work or debugging recovery milestone
  if (primarySignals.length > 0 && (!state || state.lastPromptedFingerprint !== milestoneFingerprint)) {
    const isDebuggingRecovery = primarySignals.includes('error_recovery_detected');
    const priorityTier = isDebuggingRecovery ? 'tier2_debugging_recovery' : 'tier3_task_discovery';
    const signalSummary = primarySignals.join(', ');

    const reason = isDebuggingRecovery
      ? [
          `Knowledge Capture Tier 2 Debugging Recovery Gate (signals: ${signalSummary}; 0 memory updates since last checkpoint).`,
          'A tool or command error was resolved during this turn. If a generalizable root cause, environment quirk, or non-obvious workaround emerged, run the kc-capture pre-scan (get_memory_summary or bounded search_memories), prioritize Full-Envelope Repurposing (EXTEND / REPURPOSE-SLUG / MERGE), present the Candidate Approval Table, and halt for explicit human approval (never auto-save).',
          'If you are still awaiting user verification of a fix, or no reusable insight emerged, conclude concisely in one sentence without filler proposals.'
        ].join(' ')
      : [
          `Knowledge Capture Tier 3 Post-Task Gate (signals: ${signalSummary}; 0 memory updates since last checkpoint).`,
          'If you are currently awaiting user confirmation on a revision or fix, do not propose capturing prematurely; conclude concisely and capture once the user confirms alignment.',
          'Otherwise, apply a strict anti-fatigue bar: propose kc-capture candidates ONLY if non-obvious discovery insights, tool quirks, or process-streamlining rules emerged that will speed up future tasks (present the Candidate Approval Table and halt for explicit human approval; never auto-save).',
          'For routine edits with no reusable discovery insight, confirm concisely in one sentence and stop.'
        ].join(' ');

    return {
      shouldContinue: true,
      skipReason: null,
      priorityTier,
      conversationKey,
      signals: primarySignals,
      milestoneFingerprint,
      currentHeadCommit: gitSignals.headCommit,
      currentDirtyFingerprint: gitSignals.dirtyFingerprint,
      currentMutatingToolCount: transcriptSignals.mutatingToolCount,
      currentToolErrorCount: transcriptSignals.toolErrorCount,
      currentTranscriptBytes: transcriptSignals.sizeBytes,
      currentUserInputHash,
      modifiedFilesCount: gitSignals.modifiedFilesCount,
      latestMemoryMtimeMs,
      nextAwaitingFollowup: true,
      nextFollowupCount: 0,
      reason
    };
  }

  // Case B: Tier 1 post-work user follow-up / confirmation turn (highest priority)
  const hasArmedFollowup = Boolean(
    state &&
    state.awaitingFollowupCheck === true &&
    (state.followupCountForMilestone || 0) < MAX_FOLLOWUPS_PER_MILESTONE
  );
  if (hasArmedFollowup) {
    const userInputChanged = Boolean(currentUserInputHash && currentUserInputHash !== state.lastPromptedUserInputHash);
    const transcriptGrew = transcriptSignals.sizeBytes > (state.lastPromptedTranscriptBytes || 0);
    const isNewUserTurn = userInputChanged || transcriptGrew;

    if (isNewUserTurn) {
      const reason = [
        'Knowledge Capture Tier 1 Confirmation Gate (signal: post_work_user_followup; highest priority).',
        'The user responded immediately after a work, revision, or debugging turn with 0 memories saved yet.',
        'Evaluate whether the user confirmed alignment on a corrective action, refined requirement, or durable preference.',
        'If YES: run the kc-capture pre-scan (get_memory_summary or bounded search_memories), prioritize Full-Envelope Repurposing (EXTEND / REPURPOSE-SLUG / MERGE / DELETE if an existing memory proved outdated), present the Candidate Approval Table, and halt for explicit human approval (never auto-save).',
        'If the user declined, shifted to unrelated Q&A, or no durable lesson applies: conclude concisely in one sentence.'
      ].join(' ');

      return {
        shouldContinue: true,
        skipReason: null,
        priorityTier: 'tier1_confirmed_correction',
        conversationKey,
        signals: ['post_work_user_followup'],
        milestoneFingerprint: state.lastPromptedFingerprint || milestoneFingerprint,
        currentHeadCommit: gitSignals.headCommit,
        currentDirtyFingerprint: gitSignals.dirtyFingerprint,
        currentMutatingToolCount: transcriptSignals.mutatingToolCount,
        currentToolErrorCount: transcriptSignals.toolErrorCount,
        currentTranscriptBytes: transcriptSignals.sizeBytes,
        currentUserInputHash,
        modifiedFilesCount: gitSignals.modifiedFilesCount,
        latestMemoryMtimeMs,
        nextAwaitingFollowup: false,
        nextFollowupCount: (state.followupCountForMilestone || 0) + 1,
        reason
      };
    }
  }

  const skipReason = primarySignals.length > 0 ? 'already_prompted_for_milestone' : 'no_substantive_signals';
  return {
    shouldContinue: false,
    skipReason,
    conversationKey,
    signals: primarySignals,
    milestoneFingerprint,
    currentHeadCommit: gitSignals.headCommit,
    currentDirtyFingerprint: gitSignals.dirtyFingerprint,
    currentMutatingToolCount: transcriptSignals.mutatingToolCount,
    currentToolErrorCount: transcriptSignals.toolErrorCount,
    currentTranscriptBytes: transcriptSignals.sizeBytes,
    currentUserInputHash,
    latestMemoryMtimeMs
  };
}
