#!/usr/bin/env node

import {
  evaluateStopCaptureGate,
  recordStopGatePrompt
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
 * Checks strictly deterministic work signals (HEAD advancement, new uncommitted changes,
 * structured transcript tool-step count, and recent memory writes) with loop and debounce guards.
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
