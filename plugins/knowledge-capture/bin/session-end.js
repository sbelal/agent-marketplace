#!/usr/bin/env node

import { autoElicitSessionKnowledge } from '../mcp-server/memory-service.js';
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
 * Runs upon session termination, turn stop, or compaction warning to:
 * 1. Audit uncommitted changes in the workspace
 * 2. Check if knowledge was captured during this session
 * 3. Proactively prompt the agent or developer to capture tacit knowledge before context loss
 * 4. Outputs injectSteps system message (Antigravity) or plaintext (Claude Code)
 */

async function main(state) {
  let payload = {};
  try {
    payload = await getStdinPayload();
  } catch {}
  state.payload = payload;
  const workspaceRoot = resolveHookWorkspace(payload);

  const { isAntigravity } = detectHookPlatform(payload);
  const audit = autoElicitSessionKnowledge(workspaceRoot, payload);

  if (!audit.elicitation_needed) {
    emitHookMessage('', { isAntigravity });
    return;
  }

  const modifiedCount = audit.modified_files.length;
  const topFiles = audit.modified_files.slice(0, 5).map(m => `\`${m.file}\``).join(', ');
  const more = modifiedCount > 5 ? ` and ${modifiedCount - 5} more` : '';

  let report = `> [!TIP]\n`;
  report += `> **Knowledge Capture Session-End Sentinel**\n`;
  if (modifiedCount > 0) {
    if ((audit.recent_memory_captures || 0) > 0) {
      report += `> You have **${modifiedCount} uncommitted or modified file(s)** (${topFiles}${more}) and additional tacit insights were detected in this session.\n`;
    } else {
      report += `> You have **${modifiedCount} uncommitted or modified file(s)** (${topFiles}${more}), but no new knowledge was recorded in this session.\n`;
    }
  } else {
    report += `> Tacit insights (debugging breakthroughs or user working preferences) were identified in this session without code modifications.\n`;
  }
  report += `>\n`;
  report += `> Before closing this session or compacting context, consider capturing critical decisions:\n`;
  report += `> - Run \`/kc-elicit\` to review automated memory candidate proposals based on your diffs.\n`;
  report += `> - Ask the agent to capture workspace conventions (\`save_memory_entry\` to \`workspace\`) or personal gotchas/workarounds (\`private\`).\n`;

  if (audit.suggested_candidates.length > 0) {
    report += `>\n> **Suggested Session Memories:**\n`;
    for (const c of audit.suggested_candidates) {
      report += `> - **${c.title}** (\`${c.slug}\`): ${c.description}\n`;
    }
  }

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

