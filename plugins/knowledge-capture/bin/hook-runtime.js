import path from 'node:path';

/**
 * Canonical Hook Runtime Adapter for Knowledge Capture.
 * Unifies stdin payload parsing, workspace root discovery, dual-platform
 * detection (Antigravity vs. Claude Code), and stdout message emission
 * across SessionStart, SessionEnd, and claude-rules hooks.
 */

export async function getStdinPayload(timeoutMs = 150) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      return resolve({});
    }
    let settled = false;
    let data = '';

    const parseBuffered = () => {
      try {
        return data.trim() ? JSON.parse(data.trim()) : {};
      } catch {
        return {};
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', onEnd);
      process.stdin.removeListener('error', onError);
      process.stdin.pause();
      resolve(result);
    };

    const onData = (chunk) => {
      data += chunk;
    };

    const onEnd = () => {
      finish(parseBuffered());
    };

    const onError = () => {
      finish({});
    };

    const timer = setTimeout(() => {
      finish(parseBuffered());
    }, timeoutMs);

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.on('error', onError);
    process.stdin.resume();
  });
}

export function resolveHookWorkspace(payload = {}) {
  const envWs = process.env.WORKSPACE_ROOT || process.env.WORKSPACE_DIR;
  if (envWs) {
    return path.resolve(envWs);
  }
  if (Array.isArray(payload?.workspacePaths) && payload.workspacePaths.length > 0) {
    return path.resolve(payload.workspacePaths[0]);
  }
  if (typeof payload?.cwd === 'string' && payload.cwd.trim()) {
    return path.resolve(payload.cwd);
  }
  return process.cwd();
}

export function detectHookPlatform(payload = {}) {
  const isClaudeCode = Boolean(process.env.CLAUDE_PLUGIN_ROOT || process.env.CLAUDE_CODE);
  const isAntigravity = !isClaudeCode || Boolean(payload && payload.conversationId);
  return { isClaudeCode, isAntigravity };
}

export function emitHookMessage(message, { isAntigravity, stdout = process.stdout } = {}) {
  if (isAntigravity) {
    const injectSteps = message
      ? [{ systemMessage: { systemMessage: message } }]
      : [];
    stdout.write(JSON.stringify({ injectSteps }) + '\n');
  } else if (message) {
    stdout.write(message.endsWith('\n') ? message : `${message}\n`);
  }
}
