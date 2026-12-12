# Repository Engineering Guidelines (`AGENTS.md`)

This repository (`agent-marketplace`) distributes plugins for Google Antigravity and Claude Code directly from Git (`main`).

## 1. Zero-Runtime-Dependency Plugin Rule
- Plugins under `plugins/*` are copied or linked directly by marketplace installers **without running `npm install`**.
- **Never add required `dependencies`** to root `package.json` or any `plugins/*/mcp-server/package.json`.
  - Use Node.js built-ins (`node:fs`, `node:http`, `node:sqlite`, `node:util` `parseArgs`, etc.) whenever possible.
  - Heavy optional runtime enhancements (such as `@xenova/transformers`) belong strictly in `optionalDependencies` with a working zero-dependency fallback.
  - Required third-party JS libraries must be **vendored at build time** (see Section 2).

## 2. Vendor Bundling (`bin/build-vendor.js`)
Third-party libraries used by plugins are installed as root `devDependencies` and bundled into self-contained files committed under `plugins/<plugin>/mcp-server/vendor/`:

- **Current vendored bundles (`plugins/knowledge-capture/mcp-server/vendor/`):**
  - `js-yaml.mjs` — bundled from `js-yaml` (YAML 1.2 frontmatter parser/serializer)
  - `d3-studio.min.js` — bundled from `d3-selection`, `d3-force`, `d3-zoom`, `d3-drag` (inlined offline into Memory Studio HTML; no external CDN requests)
  - `mcp-sdk.mjs` — bundled from `@modelcontextprotocol/sdk` and `zod` (MCP JSON-RPC server runtime & tool schema validation)
  - `vendor-manifest.json` — tracks source package versions, licenses, byte sizes, and SHA-256 checksums
- **Rules:**
  1. **Never hand-edit** any file inside `plugins/**/vendor/`.
  2. **Day-to-day plugin source edits** (`mcp-server/**/*.js`, `bin/*.js`) stay plain unbundled ESM and do **not** require rebuilding vendor bundles.
  3. **When adding or upgrading a vendored library:**
     - Update root `package.json` `devDependencies` (and `package-lock.json` via `npm install`).
     - Register/update the bundle spec in `bin/build-vendor.js` (keep bundles minimal, deterministic, and licensed compatibly with Apache-2.0).
     - Run `npm run build:vendor` and commit the updated vendor bundle(s), `vendor-manifest.json`, `package.json`, and `package-lock.json`.
  4. **Always verify** with `npm run check:vendor` before committing:
     - Verifies SHA-256 checksums against `vendor-manifest.json` even when `node_modules` is absent.
     - Rebuilds in memory via `esbuild` and verifies byte-for-byte parity when root `devDependencies` are installed.

## 3. Canonical Manifests & Hook Limits
- Whenever plugin metadata, versions, hooks, or MCP config changes, run:
  ```bash
  npm run sync-manifests
  npm run sync-manifests -- --check
  ```
- Keep `plugins/knowledge-capture/rules/AGENTS.md` under Claude Code's 10,000-character hook stdout limit.

## 4. Verification Before Committing / Opening a PR
Run the full verification pipeline from the repository root and confirm exit code `0`:
```bash
npm run check:vendor && npm run sync-manifests -- --check && npm test
```
