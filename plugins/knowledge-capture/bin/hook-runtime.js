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
    const maxTotalMs = Math.max(timeoutMs, 1000);
    const startTs = Date.now();

    const parseBuffered = () => {
      try {
        if (!data.trim()) return {};
        const parsed = JSON.parse(data.trim());
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
      } catch {
        return {};
      }
    };

    let timer = null;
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

    const scheduleTimer = (delay) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        finish(parseBuffered());
      }, delay);
    };

    const onData = (chunk) => {
      if (data.length < MAX_STDIN_BYTES) {
        data += chunk.slice(0, MAX_STDIN_BYTES - data.length);
      }
      const remaining = maxTotalMs - (Date.now() - startTs);
      if (remaining > 0) {
        scheduleTimer(Math.min(timeoutMs, remaining));
      }
    };

    const onEnd = () => {
      finish(parseBuffered());
    };

    const onError = () => {
      finish({});
    };

    scheduleTimer(timeoutMs);

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.on('error', onError);
    process.stdin.resume();
  });
}

export function resolveHookWorkspace(payload = {}) {
  const safePayload = (payload && typeof payload === 'object' && !Array.isArray(payload)) ? payload : {};
  const rawEnvWs = process.env.WORKSPACE_ROOT || process.env.WORKSPACE_DIR;
  if (typeof rawEnvWs === 'string' && rawEnvWs.trim()) {
    return path.resolve(rawEnvWs.trim());
  }
  if (Array.isArray(safePayload.workspacePaths)) {
    const firstValid = safePayload.workspacePaths.find(p => typeof p === 'string' && p.trim());
    if (firstValid) {
      return path.resolve(firstValid.trim());
    }
  }
  if (typeof safePayload.cwd === 'string' && safePayload.cwd.trim()) {
    return path.resolve(safePayload.cwd.trim());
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

/**
 * Emits a strict platform-native Stop hook decision JSON payload:
 * - Antigravity: {"decision":"continue","reason":"..."} or {"decision":"allow"}
 * - Claude Code: {"decision":"block","reason":"..."} or {}
 */
export function emitStopDecision({ shouldContinue = false, reason = '', isAntigravity = true, stdout = process.stdout } = {}) {
  if (isAntigravity) {
    const payload = shouldContinue
      ? { decision: 'continue', ...(reason ? { reason } : {}) }
      : { decision: 'allow' };
    stdout.write(JSON.stringify(payload) + '\n');
  } else {
    const payload = shouldContinue
      ? { decision: 'block', ...(reason ? { reason } : {}) }
      : {};
    stdout.write(JSON.stringify(payload) + '\n');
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
