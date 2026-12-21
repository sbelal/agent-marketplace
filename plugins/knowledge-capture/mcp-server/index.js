#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  Server,
  CallToolRequestSchema,
  ListToolsRequestSchema,
  RootsListChangedNotificationSchema,
  InitializedNotificationSchema,
  ErrorCode,
  McpError,
  z
} from './vendor/mcp-sdk.mjs';

import {
  getMemorySummary,
  getLayerStatistics,
  getMemoryContent,
  saveMemoryEntry,
  mergeMemoryEntries,
  deleteMemoryEntry,
  syncMemoryLayer,
  prepareTeamPromotion,
  mineGitHistoryMemories,
  ingestTeamAdr,
  bootstrapRepoMemories,
  getTeamRepositories,
  addTeamRepository,
  setTeamRepositoryActive,
  removeTeamRepository,
  applyMemoryPatch,
  auditTeamConflicts,
  resolveTeamConflict
} from './memory-service.js';

import {
  syncSqliteIndex,
  searchMemoriesHybrid,
  searchMemoriesBounded,
  getKnowledgeGraphData,
  detectContradictionsAndDriftAsync,
  recordMemoryEfficacy,
  getMemorySpanningTree,
  renderVisualMemoryStudio,
  dreamMemoryConsolidationAsync,
  correlateTestExecutionEfficacy,
  stopStudioService,
  resetDatabaseInstance,
  flushPendingTelemetry
} from './sqlite-index.js';

function resolveKcPluginVersion() {
  try {
    const pluginJsonPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin.json');
    const data = JSON.parse(fs.readFileSync(pluginJsonPath, 'utf8'));
    if (data && typeof data.version === 'string' && data.version.trim()) {
      return data.version.trim();
    }
  } catch {}
  return '0.0.0';
}
const KC_PLUGIN_VERSION = resolveKcPluginVersion();

const workspaceRootField = z
  .string()
  .optional()
  .describe('Optional path to the project root directory. Defaults to current working directory.');

function toMcpInputSchema(zodSchema) {
  const schema = z.toJSONSchema(zodSchema, { io: 'input', unrepresentable: 'any' });
  delete schema.$schema;
  delete schema.additionalProperties;
  return schema;
}

function formatZodError(err) {
  if (err && Array.isArray(err.issues) && err.issues.length > 0) {
    return err.issues
      .map((issue) => {
        const pathStr = Array.isArray(issue.path) && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${pathStr}${issue.message}`;
      })
      .join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Declarative tool registry: single source of truth for both MCP tools/list
 * JSON Schema export and Zod runtime validation + unknown-key stripping.
 */
const TOOL_DEFINITIONS = [
  // ==========================================
  // QUERIES
  // ==========================================
  {
    name: 'get_memory_summary',
    description:
      'Scans persistent memory markdown files across layers (Workspace, Private, Team), parses YAML frontmatters, and returns Markdown tables or compact index cards grouped by domain. Respects Workspace > Private > Team precedence and deterministic server-side pagination (default limit: 50, max: 100) to prevent context bloat.',
    schema: z.object({
      layer: z.string().optional().describe("Optional filter for memory layer ('all', 'workspace', 'private', 'team', or a specific team repository slug). Defaults to 'all'."),
      domain: z.string().optional().describe("Optional category filter (e.g., 'kubernetes', 'terraform', 'go', 'ci-cd', 'general')."),
      query: z.string().optional().describe('Optional keyword filter matched case-insensitively against slug, domain, type, overrides, related, or trigger description.'),
      alwaysLoadOnly: z.boolean().optional().describe('When true, returns only entries marked with always_load: true.'),
      format: z.enum(['standard', 'compact']).optional().describe("Summary format. 'standard' (default) returns markdown tables, 'compact' returns low-token index cards (~15 tokens/rule) for hierarchical recall."),
      limit: z.number().int().min(1).max(100).optional().describe('Maximum entries returned per page (integer 1..100, default: 50).'),
      offset: z.number().int().min(0).optional().describe('Zero-based pagination offset for subsequent pages (integer >= 0, default: 0).'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) =>
      getMemorySummary(workspaceRoot, args.layer || 'all', {
        domain: args.domain,
        query: args.query,
        alwaysLoadOnly: args.alwaysLoadOnly,
        format: args.format || 'standard',
        limit: args.limit,
        offset: args.offset
      })
  },
  {
    name: 'search_memories',
    description:
      'Multi-Vector Hybrid Retrieval combining local SQLite FTS5 BM25 with multi-facet embeddings fused via Reciprocal Rank Fusion (RRF). Enforces deterministic per-domain and aggregate always_load read caps with round-robin fairness, surfaces embeddingProvider provenance and verified vs. unverified efficacy status, and stays strictly CQS side-effect free unless recordRecall is explicitly true.',
    schema: z.object({
      query: z.string().optional().describe('Natural language search query (e.g., "how to prevent container oom kills" or "terraform lock timeout").'),
      queries: z.array(z.string()).optional().describe('Optional batch of 2-3 orthogonal aspect queries fused via RRF in a single call.'),
      domains: z.array(z.string()).optional().describe('Optional detected task domains whose always_load: true compact cards (plus general) are listed automatically alongside ranked matches.'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum number of ranked search matches to return (integer 1..50, default: 10).'),
      alwaysLoadLimit: z.number().int().min(0).max(50).optional().describe('Aggregate read cap for always_load cards across queried domains (integer 0..50, default: 30; pass 0 to omit always_load cards).'),
      includeGeneralAlwaysLoad: z.boolean().optional().describe('When true (default), auto-includes up to 10 general always_load guardrails within remaining alwaysLoadLimit slots.'),
      minConfidence: z.number().min(0).max(1).optional().describe('Optional minimum confidence floor strictly in [0.0, 1.0] applied to ranked matches.'),
      mode: z.enum(['hybrid', 'multi_vector', 'lexical']).optional().describe("Search retrieval strategy ('hybrid' via RRF, 'multi_vector' semantic only, or 'lexical' BM25 only). Defaults to 'hybrid'."),
      format: z.enum(['compact', 'full']).optional().describe("Recall format. 'compact' (default) returns indexed metadata and trigger to conserve tokens; 'full' includes full markdown guideline body."),
      recordRecall: z.boolean().optional().describe('When true, records recall telemetry for returned matches. Defaults to false for pure CQS reads.'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const useBounded =
        (Array.isArray(args.queries) && args.queries.length > 0) ||
        (Array.isArray(args.domains) && args.domains.length > 0) ||
        args.minConfidence !== undefined ||
        args.alwaysLoadLimit !== undefined ||
        args.includeGeneralAlwaysLoad !== undefined;
      if (useBounded) {
        return searchMemoriesBounded(workspaceRoot, {
          query: args.query || '',
          queries: args.queries || [],
          domains: args.domains || [],
          limit: args.limit ?? 10,
          alwaysLoadLimit: args.alwaysLoadLimit,
          includeGeneralAlwaysLoad: args.includeGeneralAlwaysLoad,
          minConfidence: args.minConfidence,
          mode: args.mode || 'hybrid',
          format: args.format || 'compact',
          recordRecall: args.recordRecall === true
        });
      }
      if (!args.query || !args.query.trim()) {
        throw new Error('search_memories requires at least one of query, queries, or domains.');
      }
      return searchMemoriesHybrid(workspaceRoot, args.query, {
        limit: args.limit ?? 10,
        mode: args.mode || 'hybrid',
        format: args.format || 'compact',
        recordRecall: args.recordRecall === true
      });
    }
  },
  {
    name: 'get_layer_statistics',
    description:
      'Returns entry counts per layer (Workspace, Private, Team), per-domain breakdown across active layers, stale entry counts (verified > 180 days or missing), live pluginVersion, embedding configuration, and uncommitted Git changes warnings.',
    schema: z.object({
      workspaceRoot: workspaceRootField
    }),
    handler: async (_args, workspaceRoot) => getLayerStatistics(workspaceRoot)
  },
  {
    name: 'get_memory_content',
    description:
      'Retrieves full markdown content, YAML frontmatter, and resolved 1-hop related memory graph footer for one or more memory slugs from Workspace, Private, or Team storage. Strictly CQS side-effect free unless recordRecall is explicitly true.',
    schema: z.object({
      layer: z.string().optional().describe("The memory layer ('all', 'workspace', 'private', 'team', or a specific team repository slug) containing the target file, or 'all' to resolve highest-precedence layer automatically."),
      slug: z.string().optional().describe('A single memory slug (or filename) to retrieve.'),
      slugs: z.array(z.string().trim().min(1)).optional().describe('Optional array of memory slugs to retrieve in a single batch call.'),
      depth: z.number().int().min(1).max(3).optional().describe('GraphRAG multi-hop spanning tree depth (integer 1 to 3, default: 1). When depth > 1, traverses the memory reference graph and appends a GraphRAG Spanning Tree Context Envelope.'),
      recordRecall: z.boolean().optional().describe('When true, records recall telemetry for retrieved entries. Defaults to false for pure CQS reads.'),
      workspaceRoot: workspaceRootField
    }).refine(
      (data) => Boolean((typeof data.slug === 'string' && data.slug.trim().length > 0) || (Array.isArray(data.slugs) && data.slugs.length > 0)),
      { message: 'get_memory_content requires a non-empty "slug" or non-empty "slugs" array.' }
    ),
    handler: async (args, workspaceRoot) => {
      const contentObj = getMemoryContent(
        workspaceRoot,
        args.layer || 'all',
        args.slug,
        args.slugs,
        { depth: args.depth || 1, recordRecall: args.recordRecall === true }
      );
      return contentObj.content;
    }
  },
  {
    name: 'get_memory_spanning_tree',
    description:
      'GraphRAG Multi-Hop Spanning Tree Recall. Traverses the bi-directional memory reference and override graph starting from a root slug up to a specified depth (1 to 3) with cycle detection, returning connected subgraph nodes, edges, and a formatted Context Envelope.',
    schema: z.object({
      slug: z.string().trim().min(1).describe('Root memory slug to traverse from.'),
      depth: z.number().int().min(1).max(3).optional().describe('Maximum traversal depth (integer 1 to 3, default: 2).'),
      maxNodes: z.number().int().min(1).max(100).optional().describe('Maximum total nodes to include in the spanning tree (integer 1 to 100, default: 15).'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) =>
      getMemorySpanningTree(workspaceRoot, args.slug, {
        depth: args.depth || 2,
        maxDepth: args.depth || 2,
        maxNodes: args.maxNodes || 15
      })
  },
  {
    name: 'get_memory_graph',
    description:
      'Returns complete node-and-link graph dataset (nodes with domain, layer, staleness, and applied counts; edges with related and overrides connections) for D3/SVG canvas rendering.',
    schema: z.object({
      workspaceRoot: workspaceRootField
    }),
    handler: async (_args, workspaceRoot) => getKnowledgeGraphData(workspaceRoot)
  },
  {
    name: 'mine_git_history_memories',
    description:
      'Deterministic Git commit signal scanner (/kc-bootstrap history). Scans recent non-merge commits for bug fixes, reverts, workarounds, and resource issues, returning structured commit records for host-agent analysis.',
    schema: z.object({
      workspaceRoot: workspaceRootField,
      maxCommits: z.number().int().min(1).max(500).optional().describe('Maximum commits to scan (integer 1 to 500, default: 100).'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum matched commits to return (integer 1 to 50, default: 10).')
    }),
    handler: async (args, workspaceRoot) =>
      mineGitHistoryMemories(workspaceRoot, {
        maxCommits: args.maxCommits,
        limit: args.limit
      })
  },

  // ==========================================
  // COMMANDS (State Mutations)
  // ==========================================
  {
    name: 'save_memory_entry',
    description:
      'Creates or updates a memory entry with strict YAML frontmatter validation (explicit type and domain required) and automatic reference re-wiring if renamed.',
    schema: z.object({
      layer: z.enum(['workspace', 'private']).describe("Target layer ('workspace' or 'private')."),
      slug: z.string().trim().min(1).describe('Canonical kebab-case slug for the memory.'),
      oldSlug: z.string().optional().describe('If renaming an existing memory, provide the old slug so references are cleanly re-wired.'),
      title: z.string().optional().describe('Human-readable title for the guideline (# Title).'),
      why: z.string().optional().describe('Root cause or architectural rationale (## Why).'),
      howToApply: z.string().optional().describe('Actionable instructions, code snippets, or commands (## How to apply).'),
      body: z.string().optional().describe('Alternative full raw Markdown body (if not using title/why/howToApply).'),
      type: z.enum(['convention', 'platform-fact', 'tool-gotcha', 'preference']).describe('Required classification type.'),
      domain: z.string().trim().min(1).describe("Required taxonomic domain (e.g., 'kubernetes', 'terraform', 'go', 'ci-cd', 'general')."),
      always_load: z.boolean().optional().describe('When true, marks this memory as always-load within its domain (hard cap: 20 per domain, 10 for general).'),
      description: z.string().trim().min(1).describe('One-line trigger condition describing WHEN this memory must be recalled.'),
      verified: z.string().optional().describe('Verification date in YYYY-MM-DD format (defaults to today).'),
      related: z.array(z.string()).optional().describe('Array of related memory slugs.'),
      overrides: z.union([z.string(), z.array(z.string())]).optional().describe('Lower-tier slug superseded by this entry.'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = saveMemoryEntry(workspaceRoot, args);
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'merge_memory_entries',
    description:
      'Merges 2 or more memory entries into a single cohesive target slug, deleting the source files and re-wiring all incoming links.',
    schema: z.object({
      layer: z.enum(['workspace', 'private']).describe("Target layer ('workspace' or 'private')."),
      targetSlug: z.string().trim().min(1).describe('The new consolidated target slug.'),
      sourceSlugs: z.array(z.string().trim().min(1)).min(1).describe('List of obsolete slugs being merged into targetSlug.'),
      title: z.string().optional().describe('Title of the merged guideline.'),
      why: z.string().optional().describe('Consolidated rationale.'),
      howToApply: z.string().optional().describe('Consolidated instructions.'),
      body: z.string().optional().describe('Alternative full body.'),
      type: z.enum(['convention', 'tool-gotcha', 'platform-fact', 'preference']).describe('Required guideline type.'),
      domain: z.string().trim().min(1).describe('Required taxonomic category.'),
      always_load: z.boolean().optional().describe('Optional explicit always_load flag (if omitted, inherits true when any merged source was always_load).'),
      description: z.string().trim().min(1).describe('Expanded trigger description covering merged scenarios.'),
      verified: z.string().optional().describe('Verification date (YYYY-MM-DD).'),
      related: z.array(z.string()).optional(),
      overrides: z.union([z.string(), z.array(z.string())]).optional().describe('Comma-separated lower-tier memory slugs superseded by this merged entry.'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = mergeMemoryEntries(workspaceRoot, args);
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'delete_memory_entry',
    description:
      'Deletes a memory file and cleans dangling references across remaining files in the layer.',
    schema: z.object({
      layer: z.enum(['workspace', 'private']).describe("Layer containing the target file ('workspace' or 'private')."),
      slug: z.string().trim().min(1).describe('Slug of the memory file to delete.'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = deleteMemoryEntry(workspaceRoot, args);
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'sync_memory_layer',
    description:
      'Safely synchronizes Git remotes for Private and Team layers (including specific team repository slugs) using fast-forward git pull.',
    schema: z.object({
      layer: z.string().optional().describe("Layer to synchronize ('all', 'private', 'team', or a specific '<team-slug>'). Defaults to 'all'."),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = syncMemoryLayer(workspaceRoot, { layer: args.layer });
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'prepare_team_promotion',
    description:
      'Prepares an isolated promotion branch in the Team memory repository and persists sanitized memory content (with PII scrubbed, voice neutralized, and paths generalized by the Host Agent).',
    schema: z.object({
      slug: z.string().trim().min(1).describe('Slug in Private memory to promote to Team layer.'),
      teamSlug: z.string().optional().describe('Optional target team repository slug (e.g., "core-platform"). Defaults to the first active team repository.'),
      content: z.string().optional().describe('Optional LLM-sanitized markdown body or full markdown content (with PII scrubbed, first-person narrative generalized, and workstation paths converted to generic paths).'),
      frontmatter: z.record(z.string(), z.any()).optional().describe('Optional sanitized frontmatter object (type, domain, description, verified, related).'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = prepareTeamPromotion(workspaceRoot, {
        slug: args.slug,
        teamSlug: args.teamSlug,
        content: args.content,
        frontmatter: args.frontmatter
      });
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'ingest_team_adr',
    description:
      'Ingests an Architectural Decision Record (ADR) markdown file into a target memory layer (defaults to workspace; supports workspace, private, or team).',
    schema: z.object({
      adrPath: z.string().trim().min(1).describe('Path to the local ADR file.'),
      targetLayer: z.enum(['workspace', 'private', 'team']).optional().describe("Target layer to ingest the ADR into ('workspace', 'private', or 'team'). Defaults to 'workspace'."),
      teamSlug: z.string().optional().describe('Optional target team repository slug when targetLayer is "team".'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = ingestTeamAdr(workspaceRoot, args.adrPath, {
        targetLayer: args.targetLayer || 'workspace',
        teamSlug: args.teamSlug,
        allowExternalPath: false
      });
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'bootstrap_workspace_memories',
    description:
      'Deterministic repository governance inventory scanner (/kc-bootstrap). Discovers ADRs, CI workflows, linters, runtime pins, Dockerfiles, and docs with file metadata so the host agent can inspect them and author grounded Workspace memories.',
    schema: z.object({
      workspaceRoot: workspaceRootField
    }),
    handler: async (_args, workspaceRoot) => bootstrapRepoMemories(workspaceRoot)
  },
  {
    name: 'render_visual_memory_studio',
    description:
      'Launches or renders the interactive Visual Memory Studio with dual-platform environment adaptation. In Antigravity: generates an in-chat Generative UI artifact (<agent-embed> inline widget or standalone artifact) with full D3/Canvas physics, domain filtering, and connect mode. In Claude Code: launches the local HTTP studio server daemon on localhost:4242, opens the default desktop browser, and provides clickable URLs and terminal fallbacks.',
    schema: z.object({
      workspaceRoot: workspaceRootField,
      mode: z.enum(['auto', 'in_chat', 'browser']).optional().describe("Target mode: 'auto' (auto-detects Antigravity vs Claude Code), 'in_chat' (generates in-chat Generative UI artifact), or 'browser' (launches local HTTP server and opens browser)."),
      compact: z.boolean().optional().describe('If true, formats a compact (<= 450px) widget optimized for inline chat embedding.'),
      port: z.number().int().min(0).max(65535).optional().describe('Optional local HTTP server port in browser mode (integer 0..65535, default: 4242).'),
      strictPort: z.boolean().optional().describe('If true, fail instead of auto-incrementing when the requested port is busy.'),
      autoOpen: z.boolean().optional().describe('If true, automatically open the browser when starting the Studio server.')
    }),
    handler: async (args, workspaceRoot) =>
      renderVisualMemoryStudio(workspaceRoot, {
        mode: args.mode,
        compact: args.compact,
        port: args.port,
        strictPort: args.strictPort,
        autoOpen: args.autoOpen
      })
  },
  {
    name: 'detect_contradictions_and_drift',
    description:
      'Deterministic codebase drift and overlapping-pair audit (/kc-consolidate). Detects staleness (>180d), missing/invalid verified dates, dangling overrides, broken related links, missing referenced config files, Node runtime mismatches, and high-similarity overlapping memory pairs for host-agent semantic contradiction adjudication.',
    schema: z.object({
      workspaceRoot: workspaceRootField,
      domain: z.string().optional().describe('Optional category filter to isolate checks to a specific domain.'),
      threshold: z.number().min(0).max(1).optional().describe('Vector similarity threshold in [0.0, 1.0] for surfacing overlapping pairs (default: 0.65).')
    }),
    handler: async (args, workspaceRoot) =>
      detectContradictionsAndDriftAsync(workspaceRoot, {
        domain: args.domain,
        threshold: args.threshold
      })
  },
  {
    name: 'record_memory_efficacy',
    description:
      'Records explicit verification feedback and telemetry for a memory guideline (test_pass, test_fail, applied, recall) and returns verified vs. unverified efficacy status.',
    schema: z.object({
      slug: z.string().trim().min(1).describe('Slug of the memory entry.'),
      feedbackType: z.enum(['test_pass', 'test_fail', 'applied', 'apply', 'recall']).describe('Type of feedback event.'),
      workspaceRoot: workspaceRootField,
      layer: z.enum(['workspace', 'private', 'team']).optional().describe('Optional explicit memory layer partition for scoped telemetry.'),
      teamSlug: z.string().optional().describe('Optional team repository slug when layer is "team".'),
      details: z.record(z.string(), z.any()).optional().describe('Optional details (e.g. { message: "Test passed" }).')
    }),
    handler: async (args, workspaceRoot) => {
      const details = args.details ? { ...args.details } : {};
      if (details.workspaceRoot === undefined) details.workspaceRoot = workspaceRoot;
      if (args.layer !== undefined && details.layer === undefined) details.layer = args.layer;
      if (args.teamSlug !== undefined && details.teamSlug === undefined) details.teamSlug = args.teamSlug;
      return recordMemoryEfficacy(args.slug, args.feedbackType, details);
    }
  },
  {
    name: 'manage_team_repositories',
    description:
      'Manages multi-team knowledge repository registrations configured by unique slugs. Actions: "list", "add" (requires slug or url), "activate" (requires slug), "deactivate" (requires slug), and "remove" (requires slug, optional cleanDisk). Use sync_memory_layer for Git fast-forward pulls.',
    schema: z.object({
      action: z.enum(['list', 'add', 'activate', 'deactivate', 'remove']).describe('Action to execute on team repositories.'),
      slug: z.string().optional().describe('Unique slug identifier for the team repository (required for activate, deactivate, remove; optional for add if url is supplied).'),
      url: z.string().optional().describe('Remote Git URL for the team repository (used with add).'),
      name: z.string().optional().describe('Human-readable name or description for the team repository.'),
      cleanDisk: z.boolean().optional().describe('When action is "remove", whether to also delete the local clone directory (defaults to false).'),
      workspaceRoot: workspaceRootField
    }).superRefine((data, ctx) => {
      const hasSlug = typeof data.slug === 'string' && data.slug.trim().length > 0;
      const hasUrl = typeof data.url === 'string' && data.url.trim().length > 0;
      if (data.action === 'add' && !hasSlug && !hasUrl) {
        ctx.addIssue({
          code: 'custom',
          path: ['slug'],
          message: 'Action "add" requires either a non-empty "slug" or a Git "url".'
        });
      }
      if ((data.action === 'activate' || data.action === 'deactivate' || data.action === 'remove') && !hasSlug) {
        ctx.addIssue({
          code: 'custom',
          path: ['slug'],
          message: `Action "${data.action}" requires a non-empty "slug".`
        });
      }
    }),
    handler: async (args, workspaceRoot) => {
      const { action, slug, url, name, cleanDisk } = args;
      if (action === 'list') {
        return getTeamRepositories(workspaceRoot);
      }
      if (action === 'add') {
        const res = addTeamRepository(workspaceRoot, { slug, url, name });
        await syncSqliteIndex(workspaceRoot);
        return res;
      }
      if (action === 'activate') {
        const res = setTeamRepositoryActive(workspaceRoot, { slug, active: true });
        await syncSqliteIndex(workspaceRoot);
        return res;
      }
      if (action === 'deactivate') {
        const res = setTeamRepositoryActive(workspaceRoot, { slug, active: false });
        await syncSqliteIndex(workspaceRoot);
        return res;
      }
      if (action === 'remove') {
        const res = removeTeamRepository(workspaceRoot, { slug, cleanDisk: cleanDisk === true });
        await syncSqliteIndex(workspaceRoot);
        return res;
      }
      throw new Error(`Unknown action for manage_team_repositories: ${action}`);
    }
  },
  {
    name: 'apply_memory_patch',
    description:
      'Applies a structured memory patch (such as exported from the Bidirectional Memory Studio UI). Atomically updates memory frontmatter fields (domain, type, description, verified) and re-wires directional links (related, overrides) on disk, then synchronizes the SQLite index.',
    schema: z.object({
      patch: z.record(z.string(), z.any()).describe('The JSON patch object containing modified_nodes, added_links, and removed_links.'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = applyMemoryPatch(workspaceRoot, args.patch);
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'audit_team_conflicts',
    description:
      'Audits multi-repository and team synchronization for structural divergence between private and team layers (explicit overrides vs. same-slug edits). Returns deterministic diff metadata for host-agent resolution.',
    schema: z.object({
      workspaceRoot: workspaceRootField
    }),
    handler: async (_args, workspaceRoot) => auditTeamConflicts(workspaceRoot)
  },
  {
    name: 'resolve_team_conflict',
    description:
      'Resolves a detected team memory conflict by choosing a resolution strategy ("adopt_team", "keep_private", or "merge_both") and updates persistent disk files, followed by index resynchronization.',
    schema: z.object({
      slug: z.string().trim().min(1).describe('Unique slug of the conflicting memory entry.'),
      privateSlug: z.string().optional().describe('Optional private memory slug when overriding a differently named team slug.'),
      privatePath: z.string().optional().describe('Optional direct file path to the private memory entry.'),
      resolution: z.enum(['adopt_team', 'keep_private', 'merge_both']).describe('Conflict resolution strategy.'),
      mergedContent: z.string().optional().describe('Merged markdown content or rule body (required when resolution is "merge_both").'),
      mergedFrontmatter: z.record(z.string(), z.any()).optional().describe('Optional YAML frontmatter overrides for the merged entry.'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) => {
      const result = resolveTeamConflict(workspaceRoot, args);
      await syncSqliteIndex(workspaceRoot);
      return result;
    }
  },
  {
    name: 'dream_memory_consolidation',
    description:
      'Deterministic vector clustering and always_load telemetry audit (/kc-consolidate). Clusters overlapping writable memories with exact cosine similarity statistics, embeddingProvider provenance, and always_load governance recommendations for host-agent synthesis.',
    schema: z.object({
      domain: z.string().optional().describe('Optional category filter to isolate clustering to a specific domain.'),
      threshold: z.number().min(0).max(1).optional().describe('Cosine similarity threshold in [0.0, 1.0] for clustering (default: 0.65).'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) =>
      dreamMemoryConsolidationAsync(workspaceRoot, {
        domain: args.domain,
        threshold: args.threshold
      })
  },
  {
    name: 'correlate_test_efficacy',
    description:
      'Explicit closed-loop test efficacy verification command. Updates test_pass or test_fail efficacy scores strictly for caller-specified memory slugs (implicit attribution is not permitted).',
    schema: z.object({
      command: z.string().optional().describe('Test command executed (e.g. "npm test" or "go test ./...").'),
      exitCode: z.number().finite().describe('Exit code of the test command (0 for pass, non-zero for failure).'),
      stdout: z.string().optional().describe('Standard output captured from test execution.'),
      stderr: z.string().optional().describe('Standard error captured from test execution.'),
      slugs: z.array(z.string().trim().min(1)).min(1).describe('Required non-empty list of explicit memory slugs exercised by the test run.'),
      workspaceRoot: workspaceRootField
    }),
    handler: async (args, workspaceRoot) =>
      correlateTestExecutionEfficacy(workspaceRoot, {
        command: args.command,
        exitCode: args.exitCode,
        stdout: args.stdout,
        stderr: args.stderr,
        slugs: args.slugs
      })
  }
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
const MCP_TOOLS_LIST = TOOL_DEFINITIONS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: toMcpInputSchema(tool.schema)
}));

/**
 * Stdio JSON-RPC transport adapter for @modelcontextprotocol/sdk Server.
 * Preserves strict JSON-RPC -32700 / -32600 error responses, FIFO ordering for
 * pipelined client requests, immediate non-blocking dispatch for client responses
 * (preventing roots/list deadlocks), and clean EOF draining.
 */
class OrderedStdioTransport {
  constructor(stdin = process.stdin, stdout = process.stdout) {
    this._stdin = stdin;
    this._stdout = stdout;
    this._rl = null;
    this._requestQueue = Promise.resolve();
    this._pendingReplyResolvers = new Map();
    this._started = false;
    this.onmessage = undefined;
    this.onerror = undefined;
    this.onclose = undefined;
    this.onInitializeMessage = undefined;
  }

  _writeRaw(payload) {
    const json = JSON.stringify(payload) + '\n';
    return new Promise((resolve) => {
      if (this._stdout.write(json)) {
        resolve();
      } else {
        this._stdout.once('drain', resolve);
      }
    });
  }

  async send(message) {
    await this._writeRaw(message);
    if (
      message &&
      typeof message === 'object' &&
      !message.method &&
      message.id !== undefined &&
      message.id !== null
    ) {
      const done = this._pendingReplyResolvers.get(message.id);
      if (done) {
        this._pendingReplyResolvers.delete(message.id);
        done();
      }
    }
  }

  async start() {
    if (this._started) return;
    this._started = true;
    this._rl = readline.createInterface({
      input: this._stdin,
      terminal: false
    });

    this._rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        this._requestQueue = this._requestQueue.then(() =>
          this._writeRaw({
            jsonrpc: '2.0',
            id: null,
            error: {
              code: ErrorCode.ParseError,
              message: 'Parse error: Invalid JSON'
            }
          })
        );
        return;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this._requestQueue = this._requestQueue.then(() =>
          this._writeRaw({
            jsonrpc: '2.0',
            id: null,
            error: {
              code: ErrorCode.InvalidRequest,
              message: 'Invalid Request'
            }
          })
        );
        return;
      }

      const isValidId = (id) => typeof id === 'string' || (typeof id === 'number' && Number.isInteger(id));
      const hasRawId = parsed.id !== undefined && parsed.id !== null;
      if (hasRawId && !isValidId(parsed.id)) {
        this._requestQueue = this._requestQueue.then(() =>
          this._writeRaw({
            jsonrpc: '2.0',
            id: null,
            error: {
              code: ErrorCode.InvalidRequest,
              message: 'Invalid Request: id must be a string or integer'
            }
          })
        );
        return;
      }

      const hasId = hasRawId && isValidId(parsed.id);
      const replyId = hasId ? parsed.id : null;

      if (parsed.jsonrpc !== '2.0') {
        this._requestQueue = this._requestQueue.then(() =>
          this._writeRaw({
            jsonrpc: '2.0',
            id: replyId,
            error: {
              code: ErrorCode.InvalidRequest,
              message: 'Invalid Request: jsonrpc must be "2.0"'
            }
          })
        );
        return;
      }

      const isClientResponse = !parsed.method && hasId && ('result' in parsed || 'error' in parsed);

      // Dispatch client responses immediately so server-to-client requests (e.g. roots/list)
      // never deadlock behind an in-flight tools/call handler.
      if (isClientResponse) {
        try {
          this.onmessage?.(parsed);
        } catch (err) {
          this.onerror?.(err instanceof Error ? err : new Error(String(err)));
        }
        return;
      }

      if (
        typeof parsed.method !== 'string' ||
        parsed.method.length === 0 ||
        'result' in parsed ||
        'error' in parsed ||
        (parsed.params !== undefined && (parsed.params === null || typeof parsed.params !== 'object' || Array.isArray(parsed.params)))
      ) {
        if (hasId) {
          this._requestQueue = this._requestQueue.then(() =>
            this._writeRaw({
              jsonrpc: '2.0',
              id: parsed.id,
              error: {
                code: ErrorCode.InvalidRequest,
                message: 'Invalid Request'
              }
            })
          );
        }
        return;
      }

      if (parsed.method === 'initialize') {
        if (parsed.params && typeof parsed.params === 'object' && !Array.isArray(parsed.params)) {
          if (!parsed.params.clientInfo || typeof parsed.params.clientInfo !== 'object' || Array.isArray(parsed.params.clientInfo)) {
            parsed.params = {
              ...parsed.params,
              clientInfo: { name: 'unknown-client', version: '0.0.0' }
            };
          }
          if (!parsed.params.capabilities || typeof parsed.params.capabilities !== 'object' || Array.isArray(parsed.params.capabilities)) {
            parsed.params = { ...parsed.params, capabilities: {} };
          }
        }
        this.onInitializeMessage?.();
      }

      // Notifications (no id) have no response; requests (with id) wait for their reply to flush.
      if (!hasId) {
        this._requestQueue = this._requestQueue.then(() => {
          try {
            this.onmessage?.(parsed);
          } catch (err) {
            this.onerror?.(err instanceof Error ? err : new Error(String(err)));
          }
        });
        return;
      }

      this._requestQueue = this._requestQueue.then(
        () =>
          new Promise((resolve) => {
            if (typeof this.onmessage !== 'function') {
              resolve();
              return;
            }
            this._pendingReplyResolvers.set(parsed.id, resolve);
            try {
              this.onmessage(parsed);
            } catch (err) {
              this._pendingReplyResolvers.delete(parsed.id);
              this.onerror?.(err instanceof Error ? err : new Error(String(err)));
              resolve();
            }
          })
      );
    });

    this._rl.on('close', () => {
      const keepAlive = setInterval(() => {}, 1000);
      this._requestQueue
        .catch(() => {})
        .finally(() => {
          clearInterval(keepAlive);
          this.onclose?.();
        });
    });
  }

  async drain(timeoutMs = 2000) {
    await Promise.race([
      this._requestQueue.catch(() => {}),
      new Promise((resolve) => {
        const t = setTimeout(resolve, timeoutMs);
        if (typeof t.unref === 'function') t.unref();
      })
    ]);
  }

  async close() {
    try {
      this._rl?.close();
    } catch {}
    for (const [reqId, resolve] of this._pendingReplyResolvers.entries()) {
      this._pendingReplyResolvers.delete(reqId);
      try {
        resolve();
      } catch {}
    }
  }
}

const server = new Server(
  {
    name: 'knowledge-capture',
    version: KC_PLUGIN_VERSION
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

let cachedClientWorkspaceRoots = [];
let rootsQueryInFlight = null;
let rootsGeneration = 0;
let hasQueriedRoots = false;

function resetRootsCache() {
  rootsGeneration++;
  hasQueriedRoots = false;
  cachedClientWorkspaceRoots = [];
}

async function refreshClientRoots(timeoutMs = 500) {
  if (rootsQueryInFlight) return rootsQueryInFlight;
  const gen = rootsGeneration;
  rootsQueryInFlight = (async () => {
    try {
      const result = await server.listRoots({}, { timeout: timeoutMs });
      const roots = Array.isArray(result?.roots) ? result.roots : [];
      const parsedPaths = [];
      for (const r of roots) {
        if (!r || typeof r.uri !== 'string') continue;
        if (r.uri.startsWith('file://')) {
          try {
            parsedPaths.push(fileURLToPath(r.uri));
          } catch {}
        }
      }
      if (rootsGeneration === gen) {
        cachedClientWorkspaceRoots = parsedPaths;
        hasQueriedRoots = true;
      }
    } catch {
      if (rootsGeneration === gen) {
        hasQueriedRoots = true;
      }
    } finally {
      rootsQueryInFlight = null;
    }
    if (rootsGeneration !== gen) {
      return refreshClientRoots(timeoutMs);
    }
    return cachedClientWorkspaceRoots;
  })();
  return rootsQueryInFlight;
}

async function resolveWorkspaceRoot(args = {}) {
  if (typeof args.workspaceRoot === 'string' && args.workspaceRoot.trim()) return args.workspaceRoot.trim();
  if (typeof process.env.WORKSPACE_ROOT === 'string' && process.env.WORKSPACE_ROOT.trim()) return process.env.WORKSPACE_ROOT.trim();
  if (typeof process.env.WORKSPACE_DIR === 'string' && process.env.WORKSPACE_DIR.trim()) return process.env.WORKSPACE_DIR.trim();
  if (cachedClientWorkspaceRoots.length > 0) return cachedClientWorkspaceRoots[0];
  if (server.getClientCapabilities()?.roots && !hasQueriedRoots) {
    const roots = await refreshClientRoots(400);
    if (roots.length > 0) return roots[0];
  }
  return process.cwd();
}

server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
  resetRootsCache();
  refreshClientRoots().catch(() => {});
});

server.setNotificationHandler(InitializedNotificationSchema, async () => {
  if (server.getClientCapabilities()?.roots) {
    refreshClientRoots().catch(() => {});
  }
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: MCP_TOOLS_LIST
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const toolName = request.params?.name;
  const toolDef = TOOL_MAP.get(toolName);
  if (!toolDef) {
    throw new McpError(ErrorCode.InvalidParams, `Invalid params: Unknown tool '${toolName}'.`);
  }

  const rawArgs =
    request.params?.arguments && typeof request.params.arguments === 'object' && !Array.isArray(request.params.arguments)
      ? request.params.arguments
      : {};

  try {
    const parsedArgs = toolDef.schema.parse(rawArgs);
    const workspaceRoot = await resolveWorkspaceRoot(parsedArgs);
    const resultData = await toolDef.handler(parsedArgs, workspaceRoot);

    const formattedText = typeof resultData === 'string' ? resultData : JSON.stringify(resultData ?? null, null, 2);
    const isSyncLayerFailure = Boolean(
      toolName === 'sync_memory_layer' &&
      resultData &&
      typeof resultData === 'object' &&
      (
        (resultData.private?.attempted && resultData.private.success === false && (!resultData.team?.attempted || resultData.team.success === false)) ||
        (resultData.team?.attempted && resultData.team.success === false && (!resultData.private?.attempted || resultData.private.success === false))
      )
    );
    const isErrorResult = Boolean(
      resultData &&
      typeof resultData === 'object' &&
      !Array.isArray(resultData) &&
      (
        resultData.ok === false ||
        (resultData.success === false && !('rewiredReferences' in resultData)) ||
        resultData.status === 'error' ||
        resultData.status === 'GIT_ERROR' ||
        isSyncLayerFailure
      )
    );

    return {
      content: [
        {
          type: 'text',
          text: formattedText
        }
      ],
      ...(isErrorResult ? { isError: true } : {})
    };
  } catch (err) {
    const msg = formatZodError(err);
    return {
      content: [
        {
          type: 'text',
          text: `Error executing tool '${toolName}': ${msg}`
        }
      ],
      isError: true
    };
  }
});

const transport = new OrderedStdioTransport(process.stdin, process.stdout);
transport.onInitializeMessage = () => resetRootsCache();

let isShuttingDown = false;
async function shutdownServer(code = 0, { drainQueue = false } = {}) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  if (drainQueue) {
    await transport.drain(2000);
  }

  try {
    await server.close();
  } catch {}

  try {
    await stopStudioService();
  } catch {}

  try {
    flushPendingTelemetry();
  } catch {}

  try {
    resetDatabaseInstance();
  } catch {}

  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 250);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      process.stdout.write('', () => {
        clearTimeout(timer);
        resolve();
      });
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });

  process.exit(code);
}

process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') {
    shutdownServer(0);
  }
});

process.on('SIGINT', () => {
  shutdownServer(0, { drainQueue: true });
});
process.on('SIGTERM', () => {
  shutdownServer(0, { drainQueue: true });
});

await server.connect(transport);
transport.onclose = () => {
  shutdownServer(0);
};
