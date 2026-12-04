#!/usr/bin/env node

/**
 * Knowledge Capture - Standalone Memory Studio CLI
 *
 * Launches a standalone, zero-dependency HTTP server (node:http) serving the interactive
 * Memory Studio UI with direct browser-to-disk persistence via /api/patch.
 *
 * Usage:
 *   node ./bin/studio.js [--port 4242] [--host 127.0.0.1] [--workspace <path>] [--no-open]
 */

import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  generateKnowledgeGraphHtml,
  getKnowledgeGraphData,
  syncSqliteIndex
} from '../mcp-server/sqlite-index.js';
import { applyMemoryPatch } from '../mcp-server/memory-service.js';

const MAX_PATCH_BODY_BYTES = 1024 * 1024; // 1 MB limit

function formatUrlHost(host) {
  if (!host || typeof host !== 'string') return '127.0.0.1';
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function buildAllowedOrigins(host, port) {
  const set = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`
  ]);
  const formatted = formatUrlHost(host).toLowerCase();
  if (formatted && formatted !== '0.0.0.0' && formatted !== '[::]') {
    set.add(`http://${formatted}:${port}`);
  }
  return set;
}

function isValidHostHeader(req, host, port) {
  const rawHost = req.headers.host;
  if (rawHost === undefined || rawHost === null) {
    return req.httpVersion === '1.0';
  }
  if (typeof rawHost !== 'string' || rawHost.length === 0 || /[\s/\\@?#]/.test(rawHost) || rawHost.endsWith(':')) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(`http://${rawHost}`);
  } catch {
    return false;
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return false;
  }
  const hostname = (parsed.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  const normConfigured = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const validHostnames = new Set(['127.0.0.1', 'localhost', '::1']);
  if (normConfigured && normConfigured !== '0.0.0.0' && normConfigured !== '::') {
    validHostnames.add(normConfigured);
  }
  if (!validHostnames.has(hostname)) return false;

  let explicitPort = '';
  if (rawHost.startsWith('[')) {
    const closeIdx = rawHost.indexOf(']');
    if (closeIdx === -1) return false;
    const rest = rawHost.slice(closeIdx + 1);
    if (rest.startsWith(':')) explicitPort = rest.slice(1);
    else if (rest.length > 0) return false;
  } else {
    const colonIdx = rawHost.lastIndexOf(':');
    if (colonIdx !== -1) explicitPort = rawHost.slice(colonIdx + 1);
  }
  if (explicitPort !== '' && explicitPort !== String(port)) return false;
  return true;
}

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAuthorizedRequest(req, studioToken, allowedOrigins, host, boundPort) {
  if (!isValidHostHeader(req, host, boundPort)) {
    return false;
  }

  const tokenHeader = req.headers['x-studio-token'];
  if (!tokensEqual(tokenHeader, studioToken)) {
    return false;
  }

  const origin = req.headers.origin;
  const secFetchSite = req.headers['sec-fetch-site'];
  const isAllowedOrigin = origin !== undefined && (
    origin === 'null' || allowedOrigins.has(String(origin).toLowerCase())
  );

  if (secFetchSite === 'cross-site') {
    return isAllowedOrigin;
  }

  if (origin !== undefined) {
    return isAllowedOrigin;
  }

  return true;
}

export function parseCliArgs(args) {
  const options = {
    port: 4242,
    host: '127.0.0.1',
    workspace: process.cwd(),
    autoOpen: true,
    strictPort: false
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eqIdx = arg.indexOf('=');
    const flag = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx !== -1 ? arg.slice(eqIdx + 1) : null;

    if (flag === '--port' || flag === '-p') {
      let rawPort;
      if (inlineVal !== null) {
        if (!inlineVal) throw new Error(`Missing value for ${flag}`);
        rawPort = inlineVal;
      } else {
        if (i + 1 >= args.length || !args[i + 1]) {
          throw new Error(`Missing value for ${arg}`);
        }
        rawPort = args[++i];
      }
      if (!/^\d+$/.test(rawPort)) {
        throw new Error(`Invalid port number '${rawPort}'. Must be an integer between 0 and 65535.`);
      }
      const parsedPort = Number(rawPort);
      if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
        throw new Error(`Invalid port number '${rawPort}'. Must be between 0 and 65535.`);
      }
      options.port = parsedPort;
    } else if (flag === '--host' || flag === '-h') {
      let hostVal;
      if (inlineVal !== null) {
        hostVal = inlineVal;
      } else {
        if (i + 1 >= args.length || !args[i + 1] || args[i + 1].startsWith('-')) {
          throw new Error(`Missing value for ${arg}`);
        }
        hostVal = args[++i];
      }
      if (!hostVal || hostVal.startsWith('-') || /\s|[\x00-\x1f]/.test(hostVal)) {
        throw new Error(`Invalid host '${hostVal}'.`);
      }
      options.host = hostVal;
    } else if (flag === '--workspace' || flag === '-w') {
      let wsVal;
      if (inlineVal !== null) {
        if (!inlineVal) throw new Error(`Missing path for ${flag}`);
        wsVal = inlineVal;
      } else {
        if (i + 1 >= args.length || !args[i + 1] || args[i + 1].startsWith('-')) {
          throw new Error(`Missing path for ${arg}`);
        }
        wsVal = args[++i];
      }
      options.workspace = path.resolve(wsVal);
    } else if (arg === '--no-open') {
      options.autoOpen = false;
    } else if (arg === '--strict-port') {
      options.strictPort = true;
    } else if (arg === '--help') {
      console.log(`
Knowledge Capture Studio CLI

Options:
  --port, -p <number>       Port to listen on (default: 4242, 0 for ephemeral)
  --host, -h <string>       Host to bind (default: 127.0.0.1)
  --workspace, -w <path>    Workspace root directory (default: current directory)
  --no-open                 Do not automatically open the browser
  --strict-port             Fail if designated port is in use (do not auto-increment)
  --help                    Show this help message
`);
      process.exit(0);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }

  return options;
}

export function openBrowser(rawUrl) {
  if (process.env.CI || process.env.NODE_ENV === 'test') return;
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return;
    }
  } catch {
    return;
  }

  const safeHref = parsedUrl.href;
  const platform = process.platform;
  let cmd = null;
  let cmdArgs = [];
  if (platform === 'darwin') {
    cmd = 'open';
    cmdArgs = [safeHref];
  } else if (platform === 'win32') {
    if (/[&|<>^"%!\r\n]/.test(safeHref)) return;
    cmd = 'cmd.exe';
    cmdArgs = ['/c', 'start', '', safeHref];
  } else if (platform === 'linux' && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    cmd = 'xdg-open';
    cmdArgs = [safeHref];
  }
  if (!cmd) return;

  try {
    const child = spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    if (typeof child.unref === 'function') {
      child.unref();
    }
  } catch {}
}

export function startStudioServer(arg1 = {}, arg2 = undefined) {
  const options = typeof arg1 === 'string'
    ? { ...(arg2 && typeof arg2 === 'object' ? arg2 : {}), workspaceRoot: arg1 }
    : (arg1 && typeof arg1 === 'object' ? arg1 : {});
  const rawHost = options.host === undefined || options.host === null ? '127.0.0.1' : String(options.host).trim();
  const listenHost = rawHost.replace(/^\[|\]$/g, '') || '127.0.0.1';
  if (/\s|[\x00-\x1f]/.test(listenHost)) {
    return Promise.reject(new Error(`Invalid host '${options.host}'.`));
  }
  const displayHost = listenHost === '0.0.0.0'
    ? '127.0.0.1'
    : (listenHost === '::' ? '::1' : listenHost);
  const urlHost = formatUrlHost(displayHost);
  const rawPort = options.port ?? 4242;
  if (typeof rawPort === 'boolean' || (typeof rawPort === 'string' && rawPort.trim() === '')) {
    return Promise.reject(new Error(`Invalid port number '${rawPort}'. Must be an integer between 0 and 65535.`));
  }
  const initialPort = Number(rawPort);
  if (!Number.isInteger(initialPort) || initialPort < 0 || initialPort > 65535) {
    return Promise.reject(new Error(`Invalid port number '${rawPort}'. Must be an integer between 0 and 65535.`));
  }
  const workspaceRoot = options.workspaceRoot || options.workspace || process.cwd();
  const autoOpen = options.autoOpen ?? true;
  const strictPort = options.strictPort ?? false;
  const studioToken = crypto.randomBytes(24).toString('hex');

  return new Promise((resolve, reject) => {
    let portAttempt = initialPort;
    const maxPortAttempts = (strictPort || initialPort === 0) ? portAttempt : Math.min(65535, portAttempt + 20);

    function tryListen() {
      const server = http.createServer(async (req, res) => {
        const addrInfo = server.address();
        const boundPort = (addrInfo && typeof addrInfo === 'object' && typeof addrInfo.port === 'number')
          ? addrInfo.port
          : portAttempt;

        if (!isValidHostHeader(req, listenHost, boundPort)) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Forbidden host' }));
          return;
        }

        let url;
        try {
          url = new URL(req.url || '/', `http://${urlHost}:${boundPort}`);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid request URL' }));
          return;
        }
        const pathname = url.pathname;
        const origin = req.headers.origin;
        const secFetchSite = req.headers['sec-fetch-site'];
        const allowedOrigins = buildAllowedOrigins(listenHost, boundPort);

        let isAllowedOriginForRoute = false;
        if (origin) {
          const originLower = String(origin).toLowerCase();
          if (pathname === '/api/patch') {
            isAllowedOriginForRoute = allowedOrigins.has(originLower) || origin === 'null';
          } else if (pathname === '/api/graph' || pathname === '/api/health' || pathname === '/health') {
            isAllowedOriginForRoute = allowedOrigins.has(originLower);
          }
        }

        const isFileOriginPatchPreflight =
          req.method === 'OPTIONS' &&
          pathname === '/api/patch' &&
          isAllowedOriginForRoute &&
          String(req.headers['access-control-request-method'] || '').toUpperCase() === 'POST' &&
          String(req.headers['access-control-request-headers'] || '')
            .split(',')
            .map(h => h.trim().toLowerCase())
            .includes('x-studio-token');

        const isAuthorizedCrossSitePatch =
          req.method === 'POST' &&
          pathname === '/api/patch' &&
          isAllowedOriginForRoute &&
          tokensEqual(req.headers['x-studio-token'], studioToken);

        if (origin && isAllowedOriginForRoute && (secFetchSite !== 'cross-site' || isFileOriginPatchPreflight || isAuthorizedCrossSitePatch)) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
        }
        if (pathname.startsWith('/api/') || pathname === '/health' || req.method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Studio-Token');
        }

        if (req.method === 'OPTIONS') {
          if ((secFetchSite === 'cross-site' && !isFileOriginPatchPreflight) || (origin && !isAllowedOriginForRoute)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Forbidden origin' }));
            return;
          }
          res.writeHead(204);
          res.end();
          return;
        }

        try {
          if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
            const html = generateKnowledgeGraphHtml(workspaceRoot, {
              serverUrl: `http://${urlHost}:${boundPort}`,
              studioToken
            });
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; connect-src 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*; img-src 'self' data:;"
            });
            res.end(html);
            return;
          }

          if (req.method === 'GET' && pathname === '/api/graph') {
            const graphData = getKnowledgeGraphData(workspaceRoot);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(graphData));
            return;
          }

          if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              status: 'running',
              workspace: workspaceRoot,
              port: boundPort,
              host: listenHost
            }));
            return;
          }

          if (req.method === 'POST' && pathname === '/api/patch') {
            if (!isAuthorizedRequest(req, studioToken, allowedOrigins, listenHost, boundPort)) {
              res.writeHead(403, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: false, success: false, errors: ['Forbidden: cross-site or unauthorized origin'] }));
              return;
            }

            const chunks = [];
            let totalBytes = 0;
            let abortedTooLarge = false;

            req.on('error', () => {
              if (!res.headersSent) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, success: false, errors: ['Request stream error'] }));
              }
            });

            req.on('data', chunk => {
              if (abortedTooLarge) return;
              totalBytes += chunk.length;
              if (totalBytes > MAX_PATCH_BODY_BYTES) {
                abortedTooLarge = true;
                if (!res.headersSent) {
                  res.writeHead(413, { 'Content-Type': 'application/json', 'Connection': 'close' });
                  res.end(JSON.stringify({ ok: false, success: false, errors: ['Payload too large (max 1MB)'] }), () => {
                    req.destroy();
                  });
                } else {
                  req.destroy();
                }
                return;
              }
              chunks.push(chunk);
            });

            req.on('end', async () => {
              if (abortedTooLarge) return;
              try {
                const body = Buffer.concat(chunks).toString('utf8');
                const patchData = JSON.parse(body || '{}');
                if (!patchData || typeof patchData !== 'object' || Array.isArray(patchData)) {
                  throw new Error('Patch payload must be a JSON object.');
                }
                const patchResult = applyMemoryPatch(workspaceRoot, patchData);
                if (patchResult.nodesUpdated > 0 || patchResult.linksAdded > 0 || patchResult.linksRemoved > 0) {
                  try {
                    await syncSqliteIndex(workspaceRoot);
                  } catch (syncErr) {
                    patchResult.syncWarning = syncErr.message;
                  }
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(patchResult));
              } catch (err) {
                if (!res.headersSent) {
                  res.writeHead(400, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ ok: false, success: false, errors: [err.message] }));
                }
              }
            });
            return;
          }

          // 404 for other routes
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Not found' }));
        } catch (err) {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
          }
        }
      });

      server.on('error', (err) => {
        if (err.code === 'EADDRINUSE' && portAttempt < maxPortAttempts) {
          portAttempt++;
          tryListen();
        } else {
          reject(err);
        }
      });

      server.listen(portAttempt, listenHost, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object' && typeof addr.port === 'number') {
          portAttempt = addr.port;
        }
        const boundUrl = `http://${urlHost}:${portAttempt}`;
        if (autoOpen) {
          openBrowser(boundUrl);
        }
        resolve({
          server,
          port: portAttempt,
          host: listenHost,
          url: boundUrl,
          studioToken,
          close: () => new Promise((r) => {
            server.close(r);
            if (typeof server.closeAllConnections === 'function') {
              server.closeAllConnections();
            }
          })
        });
      });
    }

    tryListen();
  });
}

// Auto-run if executed from CLI
const isDirectCli = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();

if (isDirectCli) {
  let cliOptions;
  try {
    cliOptions = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Invalid arguments: ${err.message}`);
    process.exit(1);
  }
  startStudioServer(cliOptions).then((instance) => {
    console.log(`
🧠 Knowledge Capture Studio
----------------------------------------
✔ Studio running at: ${instance.url}
✔ Workspace: ${cliOptions.workspace}
✔ Persistence: DIRECT BROWSER SAVE ENABLED (/api/patch)

Press Ctrl+C to stop the studio server.
`);

    const shutdown = async () => {
      console.log('\nStopping Knowledge Capture Studio...');
      const timer = setTimeout(() => process.exit(0), 500);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        await instance.close();
      } catch {}
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }).catch(err => {
    console.error(`Failed to start Knowledge Capture Studio: ${err.message}`);
    process.exit(1);
  });
}
