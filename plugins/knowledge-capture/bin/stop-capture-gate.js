#!/usr/bin/env node

import {
  evaluateStopCaptureGate,
  recordStopGatePrompt,
  clearCaptureGateFollowup
} from '../mcp-server/memory-service.js';
import {
  getStdinPayload,
  resolveHookWorkspace,
  detectHookPlatform,
  emitStopDecision,
  flushAndExit
} from './hook-runtime.js';

/**
 * Cross-Platform Deterministic Stop Capture Gate for Knowledge Capture.
 *
 * Runs on the Stop lifecycle event (supported natively by both Antigravity and Claude Code).
 * Strictly silent on read-only Q&A exploration turns. Checks deterministic Tier 1/2/3 signals
 * (post-work user confirmation follow-up, structured tool-error recovery, Git HEAD/dirty deltas,
 * and file-mutating tool calls) with loop, debounce, and already-captured suppression guards.
 * Never fabricates memory candidates or writes memory files without explicit user approval.
 */

async function main(state) {
  let payload = {};
  try {
    payload = await getStdinPayload();
  } catch {}
  state.payload = payload;

  const workspaceRoot = resolveHookWorkspace(payload);
  const { isAntigravity } = detectHookPlatform(payload);

  const evaluation = evaluateStopCaptureGate(workspaceRoot, payload);
  if (!evaluation.shouldContinue) {
    if (evaluation.clearFollowup || evaluation.recordCaptureCheckpoint) {
      clearCaptureGateFollowup(evaluation.conversationKey, evaluation);
    }
    emitStopDecision({ shouldContinue: false, isAntigravity });
    return;
  }

  recordStopGatePrompt(evaluation.conversationKey, evaluation, workspaceRoot);
  emitStopDecision({
    shouldContinue: true,
    reason: evaluation.reason,
    isAntigravity
  });
}

const hookState = { payload: {} };
main(hookState)
  .then(() => flushAndExit(0))
  .catch(() => {
    const { isAntigravity } = detectHookPlatform(hookState.payload);
    emitStopDecision({ shouldContinue: false, isAntigravity });
    flushAndExit(0);
  }); // Fail-open: never block agent stop on unexpected hook errors
