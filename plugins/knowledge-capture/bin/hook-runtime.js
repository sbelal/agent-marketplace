import path from 'node:path';

/**
 * Canonical Hook Runtime Adapter for Knowledge Capture.
 * Unifies stdin payload parsing, workspace root discovery, dual-platform
 * detection (Antigravity vs. Claude Code), and stdout message emission
 * across SessionStart, SessionEnd, and claude-rules hooks.
 */

const MAX_STDIN_BYTES = 1024 * 1024;

export async function getStdinPayload(timeoutMs = 150) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY || process.stdin.readableEnded) {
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
      if (data.length < MAX_STDIN_BYTES) {
        data += chunk.slice(0, MAX_STDIN_BYTES - data.length);
      }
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
  const isAntigravityPayload = Boolean(payload && (payload.conversationId || Array.isArray(payload.workspacePaths)));
  const isClaudeEnv = Boolean(process.env.CLAUDE_PLUGIN_ROOT || process.env.CLAUDECODE || process.env.CLAUDE_CODE);
  const isClaudePayload = Boolean(payload && (payload.session_id || payload.hook_event_name));
  const isClaudeCode = (isClaudeEnv || isClaudePayload) && !isAntigravityPayload;
  const isAntigravity = !isClaudeCode;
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

export function flushAndExit(code = 0) {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    process.exit(code);
  };
  const timer = setTimeout(finish, 250);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    process.stdout.write('', () => {
      clearTimeout(timer);
      finish();
    });
  } catch {
    clearTimeout(timer);
    finish();
  }
}
