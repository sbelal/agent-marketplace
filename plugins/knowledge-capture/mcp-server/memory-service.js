/**
 * Façade for Knowledge Capture Storage & Inspection Service.
 * Decomposed under core/, retrieval/, and audit/ following the Single Responsibility Principle.
 */

export {
  getHomeDir,
  resolveStoragePaths,
  getStorageDir,
  getDbPath,
  getTelemetryJsonPath,
  normalizeWorkspaceId,
  getSettings,
  deriveTeamRepoSlug
} from './core/storage-paths.js';

export {
  MAX_ALWAYS_LOAD_PER_DOMAIN,
  MAX_ALWAYS_LOAD_GENERAL,
  SIZE_AWARE_SUMMARY_THRESHOLD,
  DEFAULT_SUMMARY_LIMIT,
  MAX_SUMMARY_LIMIT,
  DEFAULT_ALWAYS_LOAD_READ_LIMIT,
  MAX_ALWAYS_LOAD_READ_LIMIT,
  getAlwaysLoadLimitForDomain,
  compareAlwaysLoadPriority,
  getAlwaysLoadSummary,
  atomicWriteFileSync,
  evaluateEntryStaleness,
  queryGitRepoStatus,
  getMemorySummary,
  getLayerStatistics,
  getMemoryContent,
  rewireMemoryReferences,
  cleanDanglingReferences,
  filterDirtyEntriesForSubdirs,
  saveMemoryEntry,
  mergeMemoryEntries,
  deleteMemoryEntry,
  syncMemoryLayer,
  prepareTeamPromotion,
  applyMemoryPatch
} from './core/memory-store.js';

export {
  parseYamlFrontmatter,
  serializeYamlFrontmatter,
  stripQuotes,
  parseInlineArrayOrList,
  parseBooleanFlag
} from './core/yaml-parser.js';

export {
  getTeamRepositories,
  addTeamRepository,
  setTeamRepositoryActive,
  removeTeamRepository,
  syncTeamRepositories,
  auditTeamConflicts,
  resolveTeamConflict
} from './core/team-sync.js';

export {
  getWorkspaceSessionSnapshot
} from './core/session-sentinel.js';

export {
  getCaptureGateDir,
  resolveConversationKey,
  readCaptureGateState,
  inspectTranscriptSignals,
  recordSessionBaseline,
  recordStopGatePrompt,
  clearCaptureGateFollowup,
  pruneStaleCaptureGateStates,
  evaluateStopCaptureGate
} from './core/capture-gate.js';

export {
  findMarkdownFiles,
  scanLayerEntries
} from './retrieval/shadow-resolver.js';

export {
  mineGitHistoryMemories
} from './audit/archeology-scanner.js';

export {
  ingestTeamAdr,
  bootstrapRepoMemories
} from './audit/bootstrap-scanner.js';

export {
  dreamMemoryConsolidation
} from './audit/dream-synthesizer.js';

export {
  recordMemoryEfficacy,
  correlateTestExecutionEfficacy
} from './db/telemetry.js';

export {
  getMemorySpanningTree
} from './graph/graph-service.js';

export {
  renderVisualMemoryStudio,
  stopStudioService
} from './graph/studio-launcher.js';
