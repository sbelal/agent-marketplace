#!/usr/bin/env node

import { getWorkspaceSessionSnapshot } from '../mcp-server/memory-service.js';
import {
  getStdinPayload,
  resolveHookWorkspace,
  detectHookPlatform,
  emitHookMessage,
  flushAndExit
} from './hook-runtime.js';

/**
 * SessionEnd / Stop Lifecycle Hook Handler for Knowledge Capture
 *
 * Pure deterministic sentinel triggered on session exit or compaction to:
 * 1. Inspect uncommitted workspace files via git status
 * 2. Count recent memory writes within the session window
 * 3. Emit a concise reminder to run /kc-capture when code changed without new memory captures
 */

async function main(state) {
  let payload = {};
  try {
    payload = await getStdinPayload();
  } catch {}
  state.payload = payload;
  const workspaceRoot = resolveHookWorkspace(payload);

  const { isAntigravity } = detectHookPlatform(payload);
  const snapshot = getWorkspaceSessionSnapshot(workspaceRoot);

  if (!snapshot.elicitation_prompt_recommended) {
    emitHookMessage('', { isAntigravity });
    return;
  }

  const modifiedCount = snapshot.modified_files.length;
  const topFiles = snapshot.modified_files.slice(0, 5).map(m => `\`${m.file}\``).join(', ');
  const more = modifiedCount > 5 ? ` and ${modifiedCount - 5} more` : '';

  let report = `> [!TIP]\n`;
  report += `> **Knowledge Capture Session-End Sentinel**\n`;
  report += `> You have **${modifiedCount} uncommitted or modified file(s)** (${topFiles}${more}), and zero new memory entries were recorded in the last 3 hours.\n`;
  report += `>\n`;
  report += `> Before closing this session or compacting context, consider capturing durable lessons:\n`;
  report += `> - Run \`/kc-capture\` to review your working-tree diffs and session insights directly.\n`;
  report += `> - Persist approved workspace conventions (\`workspace\`) or personal gotchas/preferences (\`private\`) via \`save_memory_entry\`.\n`;

  emitHookMessage(report, { isAntigravity });
}

const hookState = { payload: {} };
main(hookState)
  .then(() => flushAndExit(0))
  .catch(() => {
    const { isAntigravity } = detectHookPlatform(hookState.payload);
    emitHookMessage('', { isAntigravity });
    flushAndExit(0);
  }); // Fail-safe: never block session exit
