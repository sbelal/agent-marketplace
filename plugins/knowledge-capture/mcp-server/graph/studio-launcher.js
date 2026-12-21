import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { generateKnowledgeGraphHtml } from './memory-studio-html.js';
import { getKnowledgeGraphData } from './graph-service.js';
import { resolveStoragePaths } from '../core/storage-paths.js';
import { startStudioServer, openBrowser } from '../../bin/studio.js';

let activeStudioInstance = null;
let activeStudioWorkspace = null;
let studioStartLock = Promise.resolve();

function sanitizeHtmlFileName(rawName) {
  const candidate = String(rawName || 'memory-studio.html').trim();
  if (!candidate || candidate.includes('\0') || candidate.includes('/') || candidate.includes('\\') || candidate.includes('..')) {
    throw new Error(`Invalid Studio HTML fileName: "${rawName}". Must be a plain filename without path separators or traversal.`);
  }
  const base = path.basename(candidate);
  if (!base || base === '.' || base === '..' || !/\.html?$/i.test(base)) {
    throw new Error(`Invalid Studio HTML fileName: "${rawName}". Must end with .html.`);
  }
  return base;
}

function resolveNearestRealPath(targetPath) {
  const resolved = path.resolve(targetPath);
  let current = resolved;
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  const realBase = fs.existsSync(current) ? fs.realpathSync(current) : current;
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

function assertFileInDir(dirPath, filePath) {
  const resolvedDir = path.resolve(dirPath);
  const resolvedFile = path.resolve(filePath);
  const rel = path.relative(resolvedDir, resolvedFile);
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`Security error: Studio artifact path "${filePath}" escapes "${resolvedDir}".`);
  }

  try {
    const lstat = fs.lstatSync(resolvedFile);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      throw new Error(`Security error: Studio artifact path "${filePath}" must not be a symlink or non-regular file.`);
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }

  const realDir = resolveNearestRealPath(resolvedDir);
  const realFile = resolveNearestRealPath(resolvedFile);
  const realRel = path.relative(realDir, realFile);
  if (!realRel || realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {
    throw new Error(`Security error: Studio artifact realpath "${realFile}" escapes "${realDir}".`);
  }
  return resolvedFile;
}

/**
 * Universal Visual Memory Studio Launcher.
 *
 * Provides native dual-platform dispatch:
 * - Google Antigravity: Generates self-contained Generative UI HTML artifact and returns <agent-embed> inline widget.
 * - Anthropic Claude Code: Launches background HTTP persistence server (127.0.0.1:4242), automatically opens browser,
 *   and provides clickable CLI fallbacks with direct browser-to-disk persistence (/api/patch).
 *
 * @param {string} [workspaceRoot=process.cwd()] Project root directory
 * @param {Object} [options={}] Options { mode: 'auto'|'in_chat'|'browser', compact: boolean, autoOpen: boolean, port: number }
 * @returns {Promise<Object>} Execution status and launch metadata
 */
export async function renderVisualMemoryStudio(workspaceRoot = process.cwd(), options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const isClaudeCode = Boolean(
    process.env.CLAUDE_PLUGIN_ROOT ||
    process.env.CLAUDECODE ||
    process.env.CLAUDE_CODE ||
    safeOpts.mode === 'browser' ||
    safeOpts.platform === 'claude'
  );

  const resolvedWorkspace = path.resolve(workspaceRoot || process.cwd());
  const requestedMode = (safeOpts.mode && safeOpts.mode !== 'auto') ? safeOpts.mode : null;
  const mode = requestedMode || (isClaudeCode ? 'browser' : 'in_chat');
  const graphData = getKnowledgeGraphData(resolvedWorkspace);
  const paths = resolveStoragePaths(resolvedWorkspace);

  // Determine artifact directory for HTML persistence
  let artifactDir = safeOpts.artifactDir || process.env.ARTIFACT_DIR || process.env.JETSKI_BRAIN_DIR;
  if (!artifactDir) {
    if (process.env.ANTIGRAVITY_CONVERSATION_ID) {
      const convId = String(process.env.ANTIGRAVITY_CONVERSATION_ID).trim();
      if (!convId || convId.includes('..') || convId.includes('\0') || convId.includes('/') || convId.includes('\\') || path.isAbsolute(convId)) {
        artifactDir = path.join(paths.baseDir, 'artifacts');
      } else {
        const appDataBase = process.env.GEMINI_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'jetski');
        artifactDir = path.join(appDataBase, 'brain', convId);
      }
    } else if (process.env.GEMINI_HOME) {
      artifactDir = path.join(process.env.GEMINI_HOME, 'artifacts');
    } else {
      artifactDir = path.join(paths.baseDir, 'artifacts');
    }
  }

  const htmlFileName = sanitizeHtmlFileName(safeOpts.fileName || 'memory-studio.html');
  const htmlPath = assertFileInDir(artifactDir, path.join(artifactDir, htmlFileName));

  // Start or reuse Studio HTTP server BEFORE rendering HTML in browser mode so the resolved port & token are embedded
  const hasExplicitPort = safeOpts.port !== undefined && safeOpts.port !== null;
  const requestedPort = hasExplicitPort ? safeOpts.port : 4242;
  let serverInfo = null;
  if (mode === 'browser' || (isClaudeCode && mode !== 'in_chat')) {
    const startTask = studioStartLock.catch(() => {}).then(async () => {
      let current = activeStudioInstance;
      const portChanged = hasExplicitPort && Number(requestedPort) !== 0 && current && current.port !== Number(requestedPort);
      if (current && (activeStudioWorkspace !== resolvedWorkspace || current.server?.listening === false || portChanged)) {
        await stopStudioService();
        current = null;
      }
      if (!current) {
        try {
          current = await startStudioServer({
            workspaceRoot: resolvedWorkspace,
            port: requestedPort,
            strictPort: safeOpts.strictPort ?? false,
            autoOpen: safeOpts.autoOpen ?? true
          });
          activeStudioInstance = current;
          activeStudioWorkspace = resolvedWorkspace;
        } catch (err) {
          current = { url: `http://127.0.0.1:${requestedPort}`, studioToken: '', serverStarted: false, error: err.message };
        }
      } else if (safeOpts.autoOpen !== false) {
        openBrowser(current.url);
      }
      return current;
    });
    studioStartLock = startTask;
    serverInfo = await startTask;
  } else if (
    activeStudioInstance &&
    activeStudioWorkspace === resolvedWorkspace &&
    activeStudioInstance.server?.listening !== false
  ) {
    serverInfo = activeStudioInstance;
  }

  const resolvedServerUrl = serverInfo?.server ? serverInfo.url : '';
  const isCompact = Boolean(safeOpts.compact ?? (mode === 'in_chat'));
  const htmlContent = generateKnowledgeGraphHtml(resolvedWorkspace, {
    compact: isCompact,
    serverUrl: resolvedServerUrl,
    studioToken: serverInfo?.server ? (serverInfo?.studioToken || '') : '',
    graphData
  });

  let resolvedHtmlPath = htmlPath;
  let htmlWritten = false;
  let htmlWriteError = null;
  try {
    fs.mkdirSync(artifactDir, { recursive: true });
    assertFileInDir(artifactDir, resolvedHtmlPath);
    fs.writeFileSync(resolvedHtmlPath, htmlContent, 'utf8');
    htmlWritten = true;
  } catch (err1) {
    try {
      const fallbackDir = path.join(paths.baseDir, 'artifacts');
      fs.mkdirSync(fallbackDir, { recursive: true });
      const fallbackPath = assertFileInDir(fallbackDir, path.join(fallbackDir, htmlFileName));
      fs.writeFileSync(fallbackPath, htmlContent, 'utf8');
      resolvedHtmlPath = fallbackPath;
      htmlWritten = true;
    } catch (err2) {
      htmlWriteError = err2?.message || err1?.message || 'Failed to persist Studio HTML artifact';
    }
  }

  // 1. Claude Code Fallback: Local HTTP persistence daemon + automatic browser open
  if (mode === 'browser' || (isClaudeCode && mode !== 'in_chat')) {
    const serverStarted = Boolean(serverInfo?.server);
    return {
      status: serverStarted ? 'ready' : (htmlWritten ? 'offline_fallback' : 'error'),
      serverStarted,
      platform: 'claude_code',
      mode: 'browser',
      compact: isCompact,
      workspace: resolvedWorkspace,
      serverUrl: serverInfo.url,
      offlineHtmlPath: htmlWritten ? resolvedHtmlPath : null,
      ...(serverInfo?.error ? { error: serverInfo.error } : {}),
      ...(htmlWriteError ? { artifactWarning: htmlWriteError } : {}),
      stats: {
        nodes: graphData.nodes.length,
        links: graphData.links.length,
        staleCount: graphData.summary.staleNodesCount,
        domains: graphData.summary.domains
      },
      message: serverStarted
        ? `Visual Memory Studio listening on ${serverInfo.url} with direct persistence via /api/patch (use port forwarding or open offlineHtmlPath ${resolvedHtmlPath} when running on a remote VM).`
        : `Visual Memory Studio HTTP server could not start (${serverInfo?.error || 'unknown error'}). ${htmlWritten ? `Generated offline HTML at ${resolvedHtmlPath}.` : `Offline HTML write failed: ${htmlWriteError}`}`
    };
  }

  // 2. Antigravity In-Chat Generative UI: Flush, compact interactive widget embed
  if (!htmlWritten) {
    return {
      ok: false,
      status: 'error',
      platform: 'antigravity',
      mode: 'in_chat',
      compact: isCompact,
      error: htmlWriteError || 'Failed to write Studio HTML artifact.',
      stats: {
        nodes: graphData.nodes.length,
        links: graphData.links.length,
        staleCount: graphData.summary.staleNodesCount,
        domains: graphData.summary.domains
      }
    };
  }

  const embedCode = `<agent-embed src="${pathToFileURL(resolvedHtmlPath).href}"></agent-embed>`;
  return {
    status: 'ready',
    platform: 'antigravity',
    mode: 'in_chat',
    compact: isCompact,
    artifactPath: resolvedHtmlPath,
    embedTag: embedCode,
    stats: {
      nodes: graphData.nodes.length,
      links: graphData.links.length,
      staleCount: graphData.summary.staleNodesCount,
      domains: graphData.summary.domains
    },
    message: `Visual Memory Studio artifact generated for in-chat Generative UI rendering. Embed with ${embedCode}`
  };
}

/**
 * Cleanly stops any active Studio HTTP server instance.
 */
export async function stopStudioService() {
  if (activeStudioInstance && typeof activeStudioInstance.close === 'function') {
    await activeStudioInstance.close();
  }
  activeStudioInstance = null;
  activeStudioWorkspace = null;
}
