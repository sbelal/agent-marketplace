#!/usr/bin/env node

/**
 * build-vendor.js
 *
 * Deterministic build-time vendor bundler for zero-runtime-dependency plugins.
 * Bundles vetted npm libraries from root devDependencies into committed,
 * self-contained files under plugins/knowledge-capture/mcp-server/vendor/.
 *
 * Usage:
 *   node ./bin/build-vendor.js          # Rebuild vendor bundles and manifest
 *   node ./bin/build-vendor.js --check  # Verify committed bundles match manifest (and rebuild when devDeps installed)
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(REPO_ROOT, 'plugins', 'knowledge-capture', 'mcp-server', 'vendor');
const MANIFEST_PATH = path.join(VENDOR_DIR, 'vendor-manifest.json');

const BUNDLE_SPECS = [
  {
    id: 'js-yaml',
    outRelPath: 'plugins/knowledge-capture/mcp-server/vendor/js-yaml.mjs',
    packages: ['js-yaml'],
    license: 'MIT',
    stdinContents: [
      'export {',
      '  load,',
      '  dump,',
      '  parseEvents,',
      '  constructFromEvents,',
      '  FAILSAFE_SCHEMA,',
      '  JSON_SCHEMA,',
      '  CORE_SCHEMA,',
      '  EVENT_SCALAR,',
      '  SCALAR_STYLE_LITERAL_BLOCK,',
      '  SCALAR_STYLE_FOLDED_BLOCK,',
      '  CHOMPING_CLIP,',
      '  CHOMPING_STRIP',
      '} from "js-yaml";'
    ].join('\n'),
    esbuildOptions: {
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: ['node20'],
      minify: true,
      legalComments: 'none'
    }
  },
  {
    id: 'd3-studio',
    outRelPath: 'plugins/knowledge-capture/mcp-server/vendor/d3-studio.min.js',
    packages: ['d3-selection', 'd3-force', 'd3-zoom', 'd3-drag'],
    license: 'ISC',
    stdinContents: [
      'export { select } from "d3-selection";',
      'export { zoom } from "d3-zoom";',
      'export { drag } from "d3-drag";',
      'export { forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide } from "d3-force";'
    ].join('\n'),
    esbuildOptions: {
      bundle: true,
      format: 'iife',
      globalName: '__kcD3',
      platform: 'browser',
      target: ['es2020'],
      minify: true,
      legalComments: 'none',
      footer: {
        js: 'window.__KC_VENDOR_D3__=true;window.d3=Object.assign(window.d3||{},__kcD3);'
      }
    }
  },
  {
    id: 'mcp-sdk',
    outRelPath: 'plugins/knowledge-capture/mcp-server/vendor/mcp-sdk.mjs',
    packages: ['@modelcontextprotocol/sdk', 'zod'],
    license: 'MIT',
    stdinContents: [
      'export { Server } from "@modelcontextprotocol/sdk/server/index.js";',
      'export {',
      '  CallToolRequestSchema,',
      '  ListToolsRequestSchema,',
      '  ListRootsRequestSchema,',
      '  RootsListChangedNotificationSchema,',
      '  InitializedNotificationSchema,',
      '  ErrorCode,',
      '  McpError',
      '} from "@modelcontextprotocol/sdk/types.js";',
      'export { z } from "zod";'
    ].join('\n'),
    esbuildOptions: {
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: ['node20'],
      minify: true,
      legalComments: 'none'
    }
  }
];

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readPackageVersion(pkgName) {
  const pkgJsonPath = path.join(REPO_ROOT, 'node_modules', ...pkgName.split('/'), 'package.json');
  if (!fs.existsSync(pkgJsonPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    return parsed.version || null;
  } catch {
    return null;
  }
}

function tryLoadEsbuild() {
  try {
    return require('esbuild');
  } catch {
    return null;
  }
}

async function buildBundleInMemory(esbuild, spec) {
  const pkgVersions = {};
  for (const pkg of spec.packages) {
    const ver = readPackageVersion(pkg);
    if (!ver) {
      throw new Error(`Missing devDependency "${pkg}". Run "npm install" at the repository root first.`);
    }
    pkgVersions[pkg] = ver;
  }

  const versionSummary = Object.entries(pkgVersions)
    .map(([name, ver]) => `${name}@${ver}`)
    .join(', ');

  const bannerText = `/* GENERATED FILE - DO NOT EDIT. Built by bin/build-vendor.js (${versionSummary}; License: ${spec.license}) */`;

  const result = await esbuild.build({
    stdin: {
      contents: spec.stdinContents,
      resolveDir: REPO_ROOT,
      loader: 'js'
    },
    write: false,
    ...spec.esbuildOptions,
    banner: {
      js: bannerText
    }
  });

  if (!result.outputFiles || result.outputFiles.length !== 1) {
    throw new Error(`Unexpected esbuild output count for "${spec.id}"`);
  }

  const contentBuf = Buffer.from(result.outputFiles[0].contents);
  return {
    id: spec.id,
    outRelPath: spec.outRelPath,
    outAbsPath: path.join(REPO_ROOT, spec.outRelPath),
    packages: pkgVersions,
    license: spec.license,
    contentBuf,
    sha256: sha256(contentBuf),
    bytes: contentBuf.length
  };
}

function formatManifest(bundleRecords) {
  return JSON.stringify({
    generator: 'bin/build-vendor.js',
    bundles: bundleRecords.map(b => ({
      id: b.id,
      path: b.outRelPath,
      packages: b.packages,
      license: b.license,
      bytes: b.bytes,
      sha256: b.sha256
    }))
  }, null, 2) + '\n';
}

async function runCheck() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`\x1b[31m✖ Missing vendor manifest at ${path.relative(REPO_ROOT, MANIFEST_PATH)}. Run "npm run build:vendor".\x1b[0m`);
    process.exit(1);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch (err) {
    console.error(`\x1b[31m✖ Invalid vendor manifest JSON: ${err.message}\x1b[0m`);
    process.exit(1);
  }

  const manifestById = new Map((manifest.bundles || []).map(b => [b.id, b]));
  const errors = [];

  for (const spec of BUNDLE_SPECS) {
    const absPath = path.join(REPO_ROOT, spec.outRelPath);
    const entry = manifestById.get(spec.id);
    if (!entry) {
      errors.push(`Manifest is missing bundle entry "${spec.id}"`);
      continue;
    }
    if (!fs.existsSync(absPath)) {
      errors.push(`Missing vendor bundle: ${spec.outRelPath}`);
      continue;
    }
    const diskBuf = fs.readFileSync(absPath);
    const diskHash = sha256(diskBuf);
    if (diskHash !== entry.sha256 || diskBuf.length !== entry.bytes) {
      errors.push(`Checksum mismatch for ${spec.outRelPath} (committed file was edited or out of sync with vendor-manifest.json)`);
    }
  }

  // If devDependencies are installed locally, also verify byte-for-byte rebuild parity
  const esbuild = tryLoadEsbuild();
  const hasAllPkgs = esbuild && BUNDLE_SPECS.every(spec => spec.packages.every(p => Boolean(readPackageVersion(p))));

  if (hasAllPkgs) {
    const rebuilt = [];
    for (const spec of BUNDLE_SPECS) {
      const built = await buildBundleInMemory(esbuild, spec);
      rebuilt.push(built);
      if (fs.existsSync(built.outAbsPath)) {
        const diskBuf = fs.readFileSync(built.outAbsPath);
        if (!diskBuf.equals(built.contentBuf)) {
          errors.push(`Stale vendor bundle: ${built.outRelPath} differs from fresh build of installed devDependencies`);
        }
      }
    }
    const expectedManifest = formatManifest(rebuilt);
    const diskManifest = fs.readFileSync(MANIFEST_PATH, 'utf8');
    if (diskManifest !== expectedManifest) {
      errors.push(`Stale vendor manifest: ${path.relative(REPO_ROOT, MANIFEST_PATH)} differs from fresh build`);
    }
  }

  if (errors.length > 0) {
    console.error('\x1b[31m✖ Vendor bundle verification failed:\x1b[0m');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    console.error('Run "npm run build:vendor" and commit the updated vendor bundles.');
    process.exit(1);
  }

  const modeNote = hasAllPkgs ? 'checksum + fresh esbuild rebuild verified' : 'checksum verified (devDependencies not installed)';
  console.log(`\x1b[32m✔ All vendor bundles are in sync (${modeNote})!\x1b[0m`);
}

async function runBuild() {
  const esbuild = tryLoadEsbuild();
  if (!esbuild) {
    console.error('\x1b[31m✖ esbuild is not installed. Run "npm install" at the repository root first.\x1b[0m');
    process.exit(1);
  }

  fs.mkdirSync(VENDOR_DIR, { recursive: true });
  const builtBundles = [];
  for (const spec of BUNDLE_SPECS) {
    const built = await buildBundleInMemory(esbuild, spec);
    fs.writeFileSync(built.outAbsPath, built.contentBuf);
    builtBundles.push(built);
    console.log(`  ✔ Built ${built.outRelPath} (${(built.bytes / 1024).toFixed(1)} KB)`);
  }

  const manifestJson = formatManifest(builtBundles);
  fs.writeFileSync(MANIFEST_PATH, manifestJson, 'utf8');
  console.log(`  ✔ Updated ${path.relative(REPO_ROOT, MANIFEST_PATH)}`);
}

async function main() {
  const isCheck = process.argv.includes('--check');
  if (isCheck) {
    await runCheck();
  } else {
    await runBuild();
  }
}

main().catch((err) => {
  console.error(`\x1b[31m✖ build-vendor failed: ${err.message}\x1b[0m`);
  process.exit(1);
});
