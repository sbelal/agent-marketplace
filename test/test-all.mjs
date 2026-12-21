import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const tempRoot = path.join(os.tmpdir(), `kc-test-${Date.now()}`);
fs.mkdirSync(tempRoot, { recursive: true });

// Strictly isolate KC_STORAGE_DIR to temporary directory for all tests
process.env.KC_STORAGE_DIR = path.join(tempRoot, 'kc-storage');
fs.mkdirSync(process.env.KC_STORAGE_DIR, { recursive: true });

import { execFileSync, spawnSync } from 'node:child_process';

import {
  parseYamlFrontmatter,
  serializeYamlFrontmatter,
  saveMemoryEntry,
  deleteMemoryEntry,
  rewireMemoryReferences,
  cleanDanglingReferences,
  bootstrapRepoMemories,
  mineGitHistoryMemories,
  getWorkspaceSessionSnapshot,
  recordSessionBaseline,
  evaluateStopCaptureGate,
  recordStopGatePrompt,
  clearCaptureGateFollowup,
  readCaptureGateState,
  inspectTranscriptSignals,
  pruneStaleCaptureGateStates,
  atomicWriteFileSync,
  getMemoryContent,
  prepareTeamPromotion,
  getTeamRepositories,
  addTeamRepository,
  setTeamRepositoryActive,
  removeTeamRepository,
  syncTeamRepositories,
  getMemorySummary,
  getLayerStatistics,
  deriveTeamRepoSlug,
  applyMemoryPatch,
  auditTeamConflicts,
  resolveTeamConflict,
  resolveStoragePaths,
  syncMemoryLayer,
  ingestTeamAdr
} from '../plugins/knowledge-capture/mcp-server/memory-service.js';

import { mergeMemoryEntries } from '../plugins/knowledge-capture/mcp-server/core/memory-store.js';
import { pullSingleRepo, validateSafeGitUrl } from '../plugins/knowledge-capture/bin/pull.js';
import { setupEnvironment, testRemoteConnectivity } from '../plugins/knowledge-capture/bin/setup.js';
import { startStudioServer, parseCliArgs } from '../plugins/knowledge-capture/bin/studio.js';

import {
  syncSqliteIndex,
  searchMemoriesHybrid,
  getKnowledgeGraphData,
  recordTelemetryEvent,
  generateKnowledgeGraphHtml,
  normalizeWorkspaceId,
  generateDenseEmbedding,
  computeDenseCosineSimilarity,
  generateMultiVector,
  computeMultiVectorSimilarity,
  detectContradictionsAndDrift,
  recordMemoryEfficacy,
  getMemoryGraphNeighbors,
  getMemorySpanningTree,
  generateEmbedding,
  getActiveEmbeddingConfig,
  resetOnnxState,
  isIndexDirty,
  dreamMemoryConsolidation,
  correlateTestExecutionEfficacy,
  renderVisualMemoryStudio,
  stopStudioService
} from '../plugins/knowledge-capture/mcp-server/sqlite-index.js';

import { createLayerProvider } from '../plugins/knowledge-capture/mcp-server/core/layer-provider.js';

import {
  getServerStatus,
  evaluateProbability,
  evaluateArchitecturalTradeoffs
} from '../plugins/syran-persona/mcp-server/logic-service.js';

import {
  syncWorkspaceRepos
} from '../plugins/syran-persona/skills/syran-clean-repos/scripts/clean-repos.mjs';

async function teardown() {
  try {
    await stopStudioService();
  } catch {}
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {}
}

console.log('🧪 Starting agent-marketplace verification suite...\n');

try {
  // ==========================================
  // TEST 1: YAML Frontmatter & Proactive Recall Probe
  // ==========================================
  console.log('Test 1: YAML Frontmatter Clean Schema & Proactive Recall Probe...');
  const testYaml = `---
name: k8s-delete-guard
type: convention
domain: kubernetes
description: Prevent accidental deletion of production namespaces and clusters
verified: 2026-11-01
related: [k8s-pod-governance]
---
# Kubernetes Namespace Protection
Never delete namespaces directly in production without cluster-admin verification.
`;

  const parsed = parseYamlFrontmatter(testYaml);
  assert.equal(parsed.frontmatter.name, 'k8s-delete-guard');
  assert.equal(parsed.frontmatter.domain, 'kubernetes');
  assert.equal(parsed.frontmatter.type, 'convention');
  assert.deepEqual(parsed.frontmatter.related, ['k8s-pod-governance']);
  assert.equal(parsed.frontmatter.applies_to, undefined, 'applies_to must not exist in clean schema');

  // Test Hybrid Recall with Provenance on temp workspace
  const wsDir = path.join(tempRoot, 'ws1', '.agents', 'rules', 'memory');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'k8s-delete-guard.md'), testYaml, 'utf8');

  await syncSqliteIndex(path.join(tempRoot, 'ws1'));

  const recallMatches = await searchMemoriesHybrid(
    path.join(tempRoot, 'ws1'),
    'I want to delete production namespace',
    { limit: 3 }
  );
  assert.ok(recallMatches.length >= 1, 'Hybrid recall should match on trigger prompt');
  assert.ok(recallMatches.some(m => m.slug === 'k8s-delete-guard'), 'Recall must match k8s-delete-guard');
  assert.ok(typeof recallMatches[0].embeddingProvider === 'string', 'Recall must surface embeddingProvider provenance');
  assert.equal(recallMatches[0].efficacyStatus, 'unverified', 'Untested memory must report unverified efficacyStatus');
  assert.equal(recallMatches[0].efficacyScore, null, 'Untested memory must report null efficacyScore instead of 1.0');
  console.log('  ✔ Passed: YAML parser validates clean schema and Hybrid Recall surfaces provenance and unverified efficacy.\n');

  // ==========================================
  // TEST 2: Workspace-Partitioned SQLite Cache
  // ==========================================
  console.log('Test 2: Workspace-Partitioned SQLite Cache...');
  const ws1Root = path.join(tempRoot, 'ws1');
  const ws2Root = path.join(tempRoot, 'ws2');
  const ws2Dir = path.join(ws2Root, '.agents', 'rules', 'memory');
  fs.mkdirSync(ws2Dir, { recursive: true });

  const testYaml2 = `---
name: ws2-unique-rule
type: convention
domain: terraform
description: Lock timeout governance
---
# Terraform Lock
`;
  fs.writeFileSync(path.join(ws2Dir, 'ws2-unique-rule.md'), testYaml2, 'utf8');

  // Sync WS1
  await syncSqliteIndex(ws1Root);
  // Sync WS2
  await syncSqliteIndex(ws2Root);

  // Search WS1: should find k8s-delete-guard, NOT ws2-unique-rule
  const ws1Results = await searchMemoriesHybrid(ws1Root, 'delete namespace');
  assert.ok(ws1Results.some(r => r.slug === 'k8s-delete-guard'), 'WS1 should find its own workspace memory');

  // Verify WS2 search finds its own memory and does not delete WS1
  const ws2Results = await searchMemoriesHybrid(ws2Root, 'lock timeout');
  assert.ok(ws2Results.some(r => r.slug === 'ws2-unique-rule'), 'WS2 should find its own unique rule');

  // Re-verify WS1 still has its memory (not purged by WS2 sync)
  const ws1ResultsAgain = await searchMemoriesHybrid(ws1Root, 'delete namespace');
  assert.ok(ws1ResultsAgain.some(r => r.slug === 'k8s-delete-guard'), 'WS1 records must NOT be deleted by WS2 sync!');
  console.log('  ✔ Passed: Workspace partitioning isolates caches across independent repositories.\n');

  // ==========================================
  // TEST 3: Precedence & Shadowing in Search
  // ==========================================
  console.log('Test 3: Search Precedence (Workspace > Private > Team)...');
  // Put a private memory with same slug as workspace memory in isolated KC_STORAGE_DIR
  const privDir = path.join(process.env.KC_STORAGE_DIR, 'private');
  fs.mkdirSync(privDir, { recursive: true });
  const privShadowFile = path.join(privDir, 'k8s-delete-guard.md');
  const privYaml = `---
name: k8s-delete-guard
type: preference
domain: kubernetes
description: Lower tier private rule that should be shadowed
---
# Private Shadow
`;
  fs.writeFileSync(privShadowFile, privYaml, 'utf8');

  try {
    const searchRes = await searchMemoriesHybrid(ws1Root, 'k8s-delete-guard');
    assert.ok(searchRes.length > 0, 'Should return matching rule');
    assert.equal(searchRes[0].layer, 'workspace', 'Workspace tier must win over Private tier');
  } finally {
    if (fs.existsSync(privShadowFile)) fs.unlinkSync(privShadowFile);
  }
  console.log('  ✔ Passed: Workspace tier deterministically shadows lower-tier rules in search.\n');

  // ==========================================
  // TEST 4: Word Boundary Username Scrubbing
  // ==========================================
  console.log('Test 4: Username Scrubbing with Strict Word Boundaries...');
  const testText = 'This is a standard problem with debian packages for user dan in guidance documents.';
  const username = 'dan';
  const escapedUser = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const scrubbed = testText.replace(new RegExp(`\\b${escapedUser}\\b`, 'gi'), '<developer>');

  assert.ok(scrubbed.includes('standard'), 'standard must not be corrupted');
  assert.ok(scrubbed.includes('problem'), 'problem must not be corrupted');
  assert.ok(scrubbed.includes('debian'), 'debian must not be corrupted');
  assert.ok(scrubbed.includes('guidance'), 'guidance must not be corrupted');
  assert.ok(scrubbed.includes('user <developer>'), 'user dan should become user <developer>');
  console.log('  ✔ Passed: Strict word boundaries prevent substring corruption in team promotion.\n');

  // ==========================================
  // TEST 5: Syran Strict Zero-Default Bayesian Probability Updating
  // ==========================================
  console.log('Test 5: Syran Logic Officer Strict Zero-Default Bayesian Probability...');
  const highPriorRes = evaluateProbability([
    { label: 'Course Alpha', weight: 1.0, risk: 0.2, prior: 0.85, provenance: 'measured' },
    { label: 'Course Beta', weight: 1.0, risk: 0.2, prior: 0.15, provenance: 'measured' }
  ]);
  const lowPriorRes = evaluateProbability([
    { label: 'Course Alpha', weight: 1.0, risk: 0.2, prior: 0.15, provenance: 'estimated' },
    { label: 'Course Beta', weight: 1.0, risk: 0.2, prior: 0.85, provenance: 'estimated' }
  ]);

  assert.equal(highPriorRes.status, 'COMPLETE');
  assert.equal(highPriorRes.optimal_hypothesis, 'Course Alpha', 'Alpha should win with high prior');
  assert.equal(lowPriorRes.optimal_hypothesis, 'Course Beta', 'Beta should win with low prior');
  assert.equal(highPriorRes.provenance_summary.overall, 'measured');
  assert.equal(highPriorRes.provenance_summary.epistemic_warning, null);
  assert.equal(lowPriorRes.provenance_summary.overall, 'estimated');
  assert.ok(typeof lowPriorRes.provenance_summary.epistemic_warning === 'string');
  const alphaHighProb = highPriorRes.evaluations.find(e => e.label === 'Course Alpha').probability;
  const alphaLowProb = lowPriorRes.evaluations.find(e => e.label === 'Course Alpha').probability;
  assert.notEqual(alphaHighProb, alphaLowProb, 'Alpha probability must change based on prior');

  const badSumPriorRes = evaluateProbability([
    { label: 'H1', weight: 1.0, risk: 0.2, prior: 0.4, provenance: 'measured' },
    { label: 'H2', weight: 1.0, risk: 0.2, prior: 0.4, provenance: 'measured' }
  ]);
  assert.equal(badSumPriorRes.status, 'error', 'Priors not summing to 1.0 must return structured error');
  assert.ok(badSumPriorRes.errors.some(e => e.includes('sum to 1.0')));

  const zeroHypoPriorRes = evaluateProbability([
    { label: 'Hypo 1', weight: 1.0, risk: 0.1, prior: 0.0, provenance: 'measured' },
    { label: 'Hypo 2', weight: 1.0, risk: 0.1, prior: 1.0, provenance: 'measured' }
  ]);
  assert.equal(zeroHypoPriorRes.status, 'COMPLETE', 'Explicit prior 0.0 alongside 1.0 must evaluate cleanly without clamping');
  assert.equal(zeroHypoPriorRes.evaluations.find(e => e.label === 'Hypo 1').posterior_probability, 0);
  console.log('  ✔ Passed: Strict zero-default Bayesian updating validates priors, risk, weight, and provenance accurately.\n');

  // ==========================================
  // TEST 6: D3 Knowledge Graph Referential Integrity & Interactive Memory Studio
  // ==========================================
  console.log('Test 6: D3 Knowledge Graph Referential Integrity & Interactive Memory Studio...');
  const graph = getKnowledgeGraphData(ws1Root);
  assert.ok(Array.isArray(graph.nodes), 'Nodes must be an array');
  assert.ok(Array.isArray(graph.links), 'Links must be an array');
  assert.ok(Array.isArray(graph.brokenLinks), 'Broken links must be partitioned separately');

  const validNodeIds = new Set(graph.nodes.map(n => n.id));
  for (const link of graph.links) {
    assert.ok(validNodeIds.has(link.source) && validNodeIds.has(link.target), 'All active links must connect to existing nodes');
  }

  const htmlCanvas = generateKnowledgeGraphHtml(ws1Root);
  assert.ok(htmlCanvas.includes('<!DOCTYPE html>'), 'Graph HTML generator must output valid document');
  assert.ok(htmlCanvas.includes('__KC_VENDOR_D3__'), 'Must inline vendored D3 studio bundle offline');
  assert.equal(/<script\s+[^>]*src=/i.test(htmlCanvas), false, 'Studio HTML must have zero external script CDN references');
  assert.ok(htmlCanvas.includes('Memory Studio'), 'HTML canvas must include Memory Studio');
  assert.ok(htmlCanvas.includes('btn-connect-mode'), 'Must include Connect Mode button');
  assert.ok(htmlCanvas.includes('btn-export-patch'), 'Must include Export Patch button');
  assert.ok(htmlCanvas.includes('Bump to Today'), 'Must include Bump to Today button');
  assert.ok(htmlCanvas.includes('Efficacy Score'), 'Must include Efficacy Score tracking');
  console.log('  ✔ Passed: D3 graph referential integrity and Interactive Memory Studio verified.\n');

  // ==========================================
  // TEST 7: Repo Bootstrapping Scanner
  // ==========================================
  console.log('Test 7: Repository Bootstrapping Scanner (/kc-bootstrap)...');
  // Create mock ADR and workflow in temp workspace
  const mockAdrDir = path.join(tempRoot, 'ws3', 'docs', 'adr');
  fs.mkdirSync(mockAdrDir, { recursive: true });
  fs.writeFileSync(path.join(mockAdrDir, '0001-microservices.md'), '# ADR 1: Microservices Architecture\nDecided on services.', 'utf8');

  const mockWfDir = path.join(tempRoot, 'ws3', '.github', 'workflows');
  fs.mkdirSync(mockWfDir, { recursive: true });
  fs.writeFileSync(path.join(mockWfDir, 'test.yml'), 'name: Test\non: push', 'utf8');

  const bootstrapped = bootstrapRepoMemories(path.join(tempRoot, 'ws3'));
  assert.ok(bootstrapped.discoveredArtifacts.length >= 2, 'Should discover both ADR and CI workflow');
  assert.ok(bootstrapped.discoveredArtifacts.some(b => b.path.includes('0001-microservices.md') && b.category === 'adr'), 'Should inventory ADR file');
  assert.ok(bootstrapped.discoveredArtifacts.some(b => b.path.includes('.github/workflows/test.yml') && b.category === 'ci-cd'), 'Should inventory CI workflow file');
  assert.equal(bootstrapped.discoveredArtifacts.some(b => 'howToApply' in b), false, 'Bootstrap inventory must not fabricate hardcoded howToApply templates');
  console.log('  ✔ Passed: Bootstrapping scanner returns deterministic repository governance inventory.\n');

  // ==========================================
  // TEST 8: Multi-Vector Embeddings & RRF Hybrid Retrieval
  // ==========================================
  console.log('Test 8: Multi-Vector Embeddings & Reciprocal Rank Fusion (RRF)...');
  const vec1 = generateDenseEmbedding('kubernetes pod container crashloop restart', 128);
  const vec2 = generateDenseEmbedding('container pod crash failure', 128);
  const vec3 = generateDenseEmbedding('css flexbox responsive layout styling', 128);

  const simRelated = computeDenseCosineSimilarity(vec1, vec2);
  const simUnrelated = computeDenseCosineSimilarity(vec1, vec3);
  assert.ok(simRelated > simUnrelated, 'Semantic similarity between related topics must exceed unrelated topics');
  assert.ok(simRelated > 0.4, 'Related topics must yield substantial cosine similarity');

  // Multi-Vector Facets
  const testEntry = {
    slug: 'k8s-crashloop-backoff',
    domain: 'kubernetes',
    type: 'tool-gotcha',
    trigger: 'When kubernetes pods enter CrashLoopBackOff state',
    body: 'Increase container memory limits and check OOMKilled events.',
    related: ['docker-oom-limits']
  };
  const multiVec = generateMultiVector(testEntry);
  assert.equal(multiVec.trigger_vector.length, 128);
  assert.equal(multiVec.content_vector.length, 128);
  assert.equal(multiVec.entity_vector.length, 128);

  const queryVec = generateDenseEmbedding('pod oom killed crashloop', 128);
  const facetScore = computeMultiVectorSimilarity(queryVec, multiVec);
  assert.ok(facetScore > 0.25, 'Composite multi-vector score should capture intent and content facets');

  // Write testEntry to ws1 to make it discoverable for docker hybrid retrieval
  fs.writeFileSync(path.join(ws1Root, '.agents', 'rules', 'memory', `${testEntry.slug}.md`), `---
name: ${testEntry.slug}
domain: ${testEntry.domain}
type: ${testEntry.type}
description: ${testEntry.trigger}
related: [${testEntry.related.join(', ')}]
---
${testEntry.body}
`, 'utf8');
  await syncSqliteIndex(ws1Root);

  // Hybrid search execution with RRF
  const hybridMatches = await searchMemoriesHybrid(ws1Root, 'docker', { mode: 'hybrid' });
  assert.ok(Array.isArray(hybridMatches), 'Hybrid search must return array');
  assert.ok(hybridMatches.length > 0, 'Should find matching memories in test workspace');
  assert.ok(hybridMatches[0].confidence > 0, 'Match confidence must be positive');
  console.log('  ✔ Passed: Multi-vector embeddings and Reciprocal Rank Fusion provide robust semantic matching.\n');

  // ==========================================
  // TEST 9: Session-End Deterministic Workspace Snapshot Sentinel
  // ==========================================
  console.log('Test 9: Session-End Deterministic Workspace Snapshot Sentinel...');
  const snapshotResult = getWorkspaceSessionSnapshot(process.cwd());
  assert.ok(typeof snapshotResult === 'object', 'getWorkspaceSessionSnapshot must return result object');
  assert.ok(Array.isArray(snapshotResult.modified_files), 'modified_files must be an array');
  assert.ok(typeof snapshotResult.elicitation_prompt_recommended === 'boolean', 'elicitation_prompt_recommended must be boolean');
  assert.equal('suggested_candidates' in snapshotResult, false, 'Snapshot must not emit hardcoded boilerplate suggested_candidates');

  // Test bin/session-end.js execution
  const sessionEndPath = path.resolve('plugins/knowledge-capture/bin/session-end.js');
  assert.ok(fs.existsSync(sessionEndPath), 'bin/session-end.js must exist');
  console.log('  ✔ Passed: Session-End deterministic snapshot sentinel audits workspace modifications without boilerplate.\n');

  // ==========================================
  // TEST 10: Semantic Contradiction & Drift Engine (/kc-consolidate)
  // ==========================================
  console.log('Test 10: Semantic Contradiction & Codebase Drift Detection Engine...');
  const driftWs = path.join(tempRoot, 'drift-ws');
  const driftMemoryDir = path.join(driftWs, '.agents', 'rules', 'memory');
  fs.mkdirSync(driftMemoryDir, { recursive: true });

  // Create package.json with Node >=26 requirement
  fs.writeFileSync(path.join(driftWs, 'package.json'), JSON.stringify({
    name: 'drift-test-project',
    engines: { node: '>=26.0.0' }
  }), 'utf8');

  // Rule A: Mandates pnpm, mentions missing .eslintrc.json and old Node 18, verified 2 years ago
  fs.writeFileSync(path.join(driftMemoryDir, 'pkg-pnpm-standards.md'), `---
name: pkg-pnpm-standards
domain: javascript
type: convention
description: When managing dependencies and package installations
verified: 2023-01-01
---

# Package Management Standards

Always use pnpm for package installations and lockfile consistency.
Requires Node 18 runtime. Check configuration in .eslintrc.json.
`, 'utf8');

  // Rule B: Contradictory rule mandating npm
  fs.writeFileSync(path.join(driftMemoryDir, 'pkg-npm-standards.md'), `---
name: pkg-npm-standards
domain: javascript
type: convention
description: When managing dependencies and installing node packages
verified: 2026-05-01
---

# NPM Package Standards

Never use pnpm, always enforce npm install with package-lock.json.
`, 'utf8');

  const driftAudit = detectContradictionsAndDrift(driftWs);
  assert.equal(driftAudit.status, 'DRIFT_DETECTED', 'Audit must detect issues in drift workspace');
  assert.ok(Array.isArray(driftAudit.overlapping_pairs) && driftAudit.overlapping_pairs.length >= 1, 'Must surface overlapping memory pairs for host-agent semantic contradiction adjudication');
  assert.equal('contradictions' in driftAudit, false, 'Fragile regex contradictions array must be removed in favor of deterministic overlapping_pairs');
  assert.ok(typeof driftAudit.embedding_provider === 'string', 'Drift audit must report embedding_provider');

  // Verify drift detection categories
  assert.ok(driftAudit.drifts.some(d => d.type === 'staleness_drift'), 'Must detect staleness drift (> 180 days)');
  assert.ok(driftAudit.drifts.some(d => d.type === 'referenced_file_missing'), 'Must detect missing .eslintrc.json');
  assert.ok(driftAudit.drifts.some(d => d.type === 'runtime_engine_drift'), 'Must detect Node 18 vs >=26.0.0 engine mismatch');
  assert.equal(
    driftAudit.drifts.some(d => d.type === 'dangling_override_drift' && d.slug === 'pkg-pnpm-standards'),
    false,
    'Valid rules must not trigger false dangling override drift'
  );
  console.log('  ✔ Passed: Deterministic Drift & Overlap Engine detects codebase divergence and overlapping pairs accurately.\n');

  // ==========================================
  // TEST 11: Deterministic Git Commit Signal Scanner (/kc-bootstrap history)
  // ==========================================
  console.log('Test 11: Deterministic Git Commit Signal Scanner (/kc-bootstrap history)...');
  const archeologyResult = mineGitHistoryMemories(process.cwd(), { maxCommits: 50 });
  assert.equal(archeologyResult.status, 'SUCCESS', 'Archeology scan must return SUCCESS status');
  assert.ok(typeof archeologyResult.commits_analyzed === 'number', 'commits_analyzed must be a number');
  assert.ok(Array.isArray(archeologyResult.commits), 'commits must be an array');
  if (archeologyResult.commits.length > 0) {
    const firstCommit = archeologyResult.commits[0];
    assert.ok(firstCommit.hash && firstCommit.shortHash, 'Commit must include hash and shortHash');
    assert.ok(firstCommit.subject, 'Commit must include subject');
    assert.ok(Array.isArray(firstCommit.matchedSignals) && firstCommit.matchedSignals.length >= 1, 'Commit must report matchedSignals');
    assert.equal('howToApply' in firstCommit, false, 'Archeology scanner must not emit placeholder howToApply prose');
  }
  console.log('  ✔ Passed: Git history scanner returns deterministic commit signal records.\n');

  // ==========================================
  // TEST 12: Memory Efficacy & Verification Scoring Telemetry
  // ==========================================
  console.log('Test 12: Memory Efficacy & Verification Scoring Telemetry...');
  const initialRow = recordMemoryEfficacy('k8s-delete-guard', 'apply');
  assert.ok(initialRow, 'Initial telemetry row must exist');

  const passRow = recordMemoryEfficacy('k8s-delete-guard', 'test_pass', { message: 'Passed unit tests' });
  assert.ok(passRow.test_pass_count >= 1, 'test_pass_count must increment');
  assert.ok(passRow.efficacy_score >= 0.9, 'Efficacy score should remain high or boost');

  const failRow = recordMemoryEfficacy('k8s-delete-guard', 'test_fail', { message: 'Failed regression test' });
  assert.ok(failRow.test_fail_count >= 1, 'test_fail_count must increment');
  assert.ok(failRow.efficacy_score < passRow.efficacy_score, 'Efficacy score must decrease after test failure');

  const graphDataAfter = getKnowledgeGraphData(ws1Root);
  assert.ok(typeof graphDataAfter.summary.avgEfficacyScore === 'number', 'Summary must include avgEfficacyScore');
  console.log('  ✔ Passed: Memory efficacy telemetry accurately tracks verification feedback.\n');

  // ==========================================
  // TEST 13: Atomic File Persistence Pattern
  // ==========================================
  console.log('Test 13: Atomic File Persistence Pattern (Write-Temp-and-Rename)...');
  const atomicTarget = path.join(tempRoot, 'atomic-test.md');
  atomicWriteFileSync(atomicTarget, '# Atomic Content\nWritten safely.\n');
  assert.ok(fs.existsSync(atomicTarget), 'Target file must exist after atomic write');
  assert.equal(fs.readFileSync(atomicTarget, 'utf8'), '# Atomic Content\nWritten safely.\n');
  const tempFiles = fs.readdirSync(tempRoot).filter(f => f.includes('.tmp.'));
  assert.equal(tempFiles.length, 0, 'No temporary staging files should linger after write');
  console.log('  ✔ Passed: atomicWriteFileSync guarantees POSIX atomic persistence without lingering temp files.\n');

  // ==========================================
  // TEST 14: Bi-Directional Knowledge Graph with Backlink Traversal
  // ==========================================
  console.log('Test 14: Bi-Directional Knowledge Graph with Backlink Traversal...');
  const podGovYaml = `---
name: k8s-pod-governance
domain: kubernetes
type: convention
description: Pod scheduling and governance
---
# Pod Governance
`;
  fs.writeFileSync(path.join(wsDir, 'k8s-pod-governance.md'), podGovYaml, 'utf8');
  await syncSqliteIndex(ws1Root);

  const neighbors = getMemoryGraphNeighbors(ws1Root, 'k8s-pod-governance');
  assert.equal(neighbors.slug, 'k8s-pod-governance');
  assert.ok(neighbors.incoming.some(l => l.source_slug === 'k8s-delete-guard'), 'k8s-pod-governance must have k8s-delete-guard as incoming backlink');

  const contentWithBacklinks = getMemoryContent(ws1Root, 'workspace', 'k8s-pod-governance');
  assert.ok(contentWithBacklinks.backlinks.some(b => b.slug === 'k8s-delete-guard'), 'getMemoryContent must return backlinks array');
  assert.ok(contentWithBacklinks.content.includes('Incoming Backlinks (Referenced By)'), 'Enriched content must render Incoming Backlinks footer');
  console.log('  ✔ Passed: Bi-directional knowledge graph resolves both forward references and incoming backlinks.\n');

  // ==========================================
  // TEST 15: LLM-Driven Team Promotion Architecture
  // ==========================================
  console.log('Test 15: LLM-Driven Team Promotion Architecture...');
  const teamRepoDir = path.join(process.env.KC_STORAGE_DIR, 'team');
  fs.mkdirSync(teamRepoDir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: teamRepoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test Agent'], { cwd: teamRepoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: teamRepoDir, stdio: 'ignore' });
  fs.writeFileSync(path.join(teamRepoDir, 'README.md'), '# Team Memory\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: teamRepoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: teamRepoDir, stdio: 'ignore' });

  const llmSanitizedBody = `## Why\nIn containerized environments, pod memory limits must align with cgroup thresholds.\n\n## How to apply\nConfigure resources.limits.memory equal to or greater than requests.memory.\n`;
  const promotionRes = prepareTeamPromotion(ws1Root, {
    slug: 'k8s-pod-governance',
    content: llmSanitizedBody,
    frontmatter: {
      domain: 'kubernetes',
      type: 'convention',
      description: 'When defining pod container memory limits and cgroup allocations'
    }
  });

  assert.equal(promotionRes.success, true);
  assert.ok(promotionRes.branch.startsWith('promote/'));
  assert.ok(fs.existsSync(promotionRes.stagedFile));
  const promotedContent = fs.readFileSync(promotionRes.stagedFile, 'utf8');
  assert.ok(promotedContent.includes('When defining pod container memory limits'), 'Must use LLM-refined trigger');
  assert.ok(promotedContent.includes('cgroup thresholds'), 'Must persist LLM-sanitized content');
  console.log('  ✔ Passed: prepareTeamPromotion successfully stages LLM-sanitized memory content.\n');

  // ==========================================
  // TEST 16: Single-Source Manifest Build & Sync
  // ==========================================
  console.log('Test 16: Single-Source Manifest Build & Sync Validation...');
  const syncScript = path.resolve('bin/sync-manifests.js');
  assert.ok(fs.existsSync(syncScript), 'bin/sync-manifests.js must exist');
  const checkOut = execFileSync(process.execPath, [syncScript, '--check'], { encoding: 'utf8' });
  assert.ok(checkOut.includes('in sync'), 'All derived plugin configuration files must be synchronized');
  console.log('  ✔ Passed: Single-source manifest generator validates zero configuration drift.\n');

  // ==========================================
  // TEST 17: Local ONNX Semantic Embeddings & Heuristic Fallback
  // ==========================================
  console.log('Test 17: Local ONNX Transformer, Adaptive Dimension Storage & Graceful Fallback...');
  
  // 17.1 Verify ONNX primary engine generates 384-dimensional dense semantic vectors
  process.env.KC_EMBEDDING_ENGINE = 'onnx';
  resetOnnxState();
  const onnxConfig = getActiveEmbeddingConfig();
  assert.equal(onnxConfig.engine, 'onnx');
  assert.equal(onnxConfig.dimensions, 384);

  const onnxVec1 = await generateEmbedding('docker container orchestrator');
  assert.equal(onnxVec1.length, 384, 'Local ONNX embedding must produce 384-dimensional dense vector');

  // Verify semantic synonym similarity: 'docker container orchestrator' vs 'kubernetes cluster management'
  const onnxVecSynonym = await generateEmbedding('kubernetes cluster management');
  const onnxVecUnrelated = await generateEmbedding('chocolate cake baking recipe');
  const simOnnxSynonym = computeDenseCosineSimilarity(onnxVec1, onnxVecSynonym);
  const simOnnxUnrelated = computeDenseCosineSimilarity(onnxVec1, onnxVecUnrelated);
  assert.ok(simOnnxSynonym > simOnnxUnrelated, 'Semantic synonym similarity must exceed unrelated text similarity');

  // 17.2 Verify Adaptive Dimension Storage in SQLite:
  // Syncing with ONNX should record 384 dimensions in SQLite meta table
  await syncSqliteIndex(ws1Root);
  const { getDatabase } = await import('../plugins/knowledge-capture/mcp-server/sqlite-index.js');
  const db = getDatabase();
  const metaOnnx = db.prepare('SELECT val FROM meta WHERE key = ?').get('embedding_dim');
  assert.equal(metaOnnx?.val, '384', 'SQLite meta table must record 384-d when ONNX engine is active');

  // 17.3 Switch to Heuristic Vector Engine:
  // Must adaptively transition to 128 dimensions without error
  process.env.KC_EMBEDDING_ENGINE = 'heuristic';
  const heuristicConfig = getActiveEmbeddingConfig();
  assert.equal(heuristicConfig.engine, 'heuristic');
  assert.equal(heuristicConfig.dimensions, 128);

  const heuristicVec = await generateEmbedding('docker container orchestrator');
  assert.equal(heuristicVec.length, 128, 'Heuristic embedding must produce 128-dimensional dense vector');

  await syncSqliteIndex(ws1Root);
  const metaHeuristic = db.prepare('SELECT val FROM meta WHERE key = ?').get('embedding_dim');
  assert.equal(metaHeuristic?.val, '128', 'Adaptive Dimension Storage must update SQLite meta table to 128-d');

  // 17.4 Graceful Fallback:
  // If an unsupported or invalid engine is set, must default to 128-d heuristic without crashing
  process.env.KC_EMBEDDING_ENGINE = 'unsupported_test_provider';
  const fallbackVec = await generateEmbedding('testing resilient fallback');
  assert.ok(Array.isArray(fallbackVec), 'Fallback must return a valid array');
  assert.equal(fallbackVec.length, 128, 'Unsupported engine must safely fall back to 128-d heuristic');

  // Reset environment
  delete process.env.KC_EMBEDDING_ENGINE;
  console.log('  ✔ Passed: Local ONNX transformer, adaptive dimensions (384/128-d), and heuristic fallback verified.\n');

  // ==========================================
  // TEST 18: Multi-Team Repositories by Slug
  // ==========================================
  console.log('Test 18: Multi-Team Repositories by Slug & Dynamic Activation...');
  
  // 18.0 Verify Auto-Derivation of slug from URL (<org_id>-<repo_slug> or <account_id>-<repo_slug>)
  assert.equal(deriveTeamRepoSlug('git@github.com:acme-corp/platform-rules.git'), 'acme-corp-platform-rules');
  assert.equal(deriveTeamRepoSlug('https://github.com/my-org/backend-memory.git'), 'my-org-backend-memory');
  assert.equal(deriveTeamRepoSlug('https://github.com/sbelal/agent-marketplace'), 'sbelal-agent-marketplace');

  // 18.1 Add new team repository with slug 'platform-eng'
  const addRes = addTeamRepository('platform-eng', 'https://github.com/org/platform-memory.git', 'Platform Engineering', ws1Root);
  assert.equal(addRes.ok, true, 'addTeamRepository must return ok: true');
  assert.equal(addRes.slug, 'platform-eng');
  assert.ok(fs.existsSync(addRes.dir), 'Team repository directory must be scaffolded');

  // Verify list includes platform-eng
  let reposList = getTeamRepositories(ws1Root);
  const foundRepo = reposList.find(r => r.slug === 'platform-eng');
  assert.ok(foundRepo, 'Team repo platform-eng must be listed in getTeamRepositories');
  assert.equal(foundRepo.active, true, 'Newly added repo must be active by default');

  // 18.2 Write a memory entry under platform-eng directory
  const teamMemPath = path.join(addRes.dir, 'platform-ci-standard.md');
  const teamMemContent = `---
name: platform-ci-standard
type: convention
domain: ci-cd
description: When configuring GitHub Actions CI runners for platform services
verified: 2026-03-01
---
# Platform CI Standard
## Why
Standardizes runner tags across platform engineering repos.
## How to apply
Always specify runs-on: [self-hosted, linux, x64].
`;
  fs.writeFileSync(teamMemPath, teamMemContent, 'utf8');

  // Sync index and verify team memory is discoverable with slug
  await syncSqliteIndex(ws1Root);
  let teamSearchResult = await searchMemoriesHybrid(ws1Root, 'GitHub Actions CI runners', { format: 'compact' });
  const foundTeamMem = teamSearchResult.find(m => m.slug === 'platform-ci-standard');
  assert.ok(foundTeamMem, 'Team memory under platform-eng must be discoverable in hybrid search');
  assert.equal(foundTeamMem.layer, 'team');

  const teamSummary = getMemorySummary(ws1Root, { layer: 'platform-eng' });
  assert.ok(teamSummary.includes('platform-ci-standard'), 'getMemorySummary with team slug should discover team entries');

  // 18.3 Deactivate platform-eng
  const deactRes = setTeamRepositoryActive('platform-eng', false, ws1Root);
  assert.equal(deactRes.ok, true);
  await syncSqliteIndex(ws1Root);

  teamSearchResult = await searchMemoriesHybrid(ws1Root, 'GitHub Actions CI runners', { format: 'compact' });
  const deactTeamMem = teamSearchResult.find(m => m.slug === 'platform-ci-standard');
  assert.equal(deactTeamMem, undefined, 'Deactivated team repository memories must be excluded from search');

  // 18.4 Re-activate and verify restoration
  setTeamRepositoryActive('platform-eng', true, ws1Root);
  await syncSqliteIndex(ws1Root);
  teamSearchResult = await searchMemoriesHybrid(ws1Root, 'GitHub Actions CI runners', { format: 'compact' });
  assert.ok(teamSearchResult.find(m => m.slug === 'platform-ci-standard'), 'Re-activated team repository must restore searchability');

  // 18.5 Remove team repository
  const remRes = removeTeamRepository('platform-eng', true, ws1Root);
  assert.equal(remRes.ok, true);
  await syncSqliteIndex(ws1Root);
  reposList = getTeamRepositories(ws1Root);
  assert.equal(reposList.find(r => r.slug === 'platform-eng'), undefined, 'Removed repo must not be in list');

  // 18.6 Verify bin/pull.js handles invalid team slug gracefully with error code 1
  let pullErr = null;
  try {
    const pullBinPath = path.resolve('plugins/knowledge-capture/bin/pull.js');
    execFileSync(process.execPath, [pullBinPath, 'invalid-slug'], {
      cwd: ws1Root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    pullErr = err;
  }
  assert.ok(pullErr, 'Pulling an invalid team slug must exit with non-zero status');
  assert.equal(pullErr.status, 1);
  assert.ok(pullErr.stderr.includes("Team repository with slug 'invalid-slug' not found"));
  console.log('  ✔ Passed: Multi-team repository addition, scoping, activation toggling, invalid-slug validation, and removal verified.\n');

  // ==========================================
  // TEST 19: Command-Query Separation (CQS) in Hybrid Search
  // ==========================================
  console.log('Test 19: Command-Query Separation (CQS) in Hybrid Search...');
  
  // Index is clean after previous syncSqliteIndex
  assert.equal(isIndexDirty(ws1Root), false, 'Index must be clean after synchronization');

  // Performing a search query must remain a pure query (zero state mutation, index remains clean)
  const queryResult = await searchMemoriesHybrid(ws1Root, 'docker');
  assert.ok(Array.isArray(queryResult), 'Search query must return result array');
  assert.equal(isIndexDirty(ws1Root), false, 'Read-only search query must not mutate index or dirty state');

  // Create a new memory file on disk in workspace
  const cqsEntryPath = path.join(ws1Root, '.agents', 'rules', 'memory', 'cqs-test-gotcha.md');
  fs.writeFileSync(cqsEntryPath, `---
name: cqs-test-gotcha
type: tool-gotcha
domain: general
description: When testing command-query separation behavior
verified: 2026-03-01
---
# CQS Test Gotcha
## Why
Verifies that index detects modified files.
## How to apply
Test only.
`, 'utf8');

  // isIndexDirty should now detect the modification without requiring a query
  assert.equal(isIndexDirty(ws1Root), true, 'isIndexDirty must detect when files on disk have changed');

  // Running explicit sync command resets dirty state
  await syncSqliteIndex(ws1Root);
  assert.equal(isIndexDirty(ws1Root), false, 'syncSqliteIndex command resets dirty state');

  // Cleanup
  fs.unlinkSync(cqsEntryPath);
  await syncSqliteIndex(ws1Root);
  console.log('  ✔ Passed: CQS compliance verified - search is a pure read query and sync is an explicit command.\n');

  // ==========================================
  // TEST 20: Token-Budgeted Hierarchical Recall
  // ==========================================
  console.log('Test 20: Token-Budgeted Hierarchical Recall (Compact Index vs Full Body)...');

  // 20.1 Compact summary vs standard tabular summary
  const compactSummary = getMemorySummary(ws1Root, 'all', { format: 'compact' });
  assert.ok(typeof compactSummary === 'string', 'Compact summary must be a string');
  assert.ok(compactSummary.includes('Memory Summary (Compact Index)'), 'Compact summary must output index card header');
  assert.ok(compactSummary.includes('k8s-delete-guard'), 'Compact summary must list entries');
  assert.ok(!compactSummary.includes('| Slug | Layer | Type |'), 'Compact summary must omit wide markdown tables');

  const standardSummary = getMemorySummary(ws1Root, 'all', { format: 'standard' });
  assert.ok(standardSummary.includes('| Slug | Layer | Type |'), 'Standard summary must contain tabular format');

  // 20.2 Compact search vs full body search
  const compactSearch = await searchMemoriesHybrid(ws1Root, 'docker', { format: 'compact' });
  assert.ok(compactSearch.length > 0, 'Compact search must return results');
  assert.equal(compactSearch[0].content, undefined, 'Compact search results must omit full content body to save token budget');
  assert.ok(compactSearch[0].slug, 'Compact search results must contain slug');
  assert.ok(compactSearch[0].description, 'Compact search results must contain trigger description');

  const fullSearch = await searchMemoriesHybrid(ws1Root, 'docker', { format: 'full' });
  assert.ok(fullSearch.length > 0, 'Full search must return results');
  assert.ok(typeof fullSearch[0].content === 'string' && fullSearch[0].content.length > 0, 'Full search results must expand markdown content body');
  console.log('  ✔ Passed: Token-budgeted hierarchical recall provides compact index cards and full body expansion on demand.\n');

  // ==========================================
  // TEST 21: Bidirectional Memory Studio Patch Application & Persistence
  // ==========================================
  console.log('Test 21: Bidirectional Memory Studio Patch Application & Persistence...');

  const patchPayload = {
    modified_nodes: [
      {
        slug: 'k8s-delete-guard',
        domain: 'security',
        type: 'convention',
        description: 'WHEN deleting production namespace or ingress THEN verify manual confirmation and rollback plan',
        verified: '2026-03-15'
      }
    ],
    added_links: [
      {
        source: 'k8s-delete-guard',
        target: 'k8s-crashloop-backoff',
        type: 'related'
      }
    ],
    removed_links: [
      {
        source: 'k8s-delete-guard',
        target: 'k8s-pod-governance',
        type: 'related'
      }
    ]
  };

  const patchResult = applyMemoryPatch(ws1Root, patchPayload);
  assert.equal(patchResult.ok, true, 'applyMemoryPatch must succeed');
  assert.equal(patchResult.nodesUpdated, 1, 'Should update 1 node');
  assert.equal(patchResult.linksAdded, 1, 'Should add 1 link');
  assert.equal(patchResult.linksRemoved, 1, 'Should remove 1 link');

  // Verify case-insensitive patch update
  const casePatchResult = applyMemoryPatch(ws1Root, {
    modified_nodes: [{ slug: 'K8S-DELETE-GUARD', domain: 'security' }]
  });
  assert.equal(casePatchResult.ok, true, 'Case-insensitive patch should succeed');

  // Verify on-disk file content
  const updatedFile = fs.readFileSync(path.join(ws1Root, '.agents', 'rules', 'memory', 'k8s-delete-guard.md'), 'utf8');
  const parsedUpdated = parseYamlFrontmatter(updatedFile);
  assert.equal(parsedUpdated.frontmatter.domain, 'security', 'Frontmatter domain should be updated to security');
  assert.equal(parsedUpdated.frontmatter.verified, '2026-03-15', 'Frontmatter verified date should be updated');
  assert.ok(parsedUpdated.frontmatter.related.includes('k8s-crashloop-backoff'), 'New related link must be present');
  assert.ok(!parsedUpdated.frontmatter.related.includes('k8s-pod-governance'), 'Removed related link must not be present');

  // Sync SQLite and verify query reflection
  await syncSqliteIndex(ws1Root);
  const updatedSearch = await searchMemoriesHybrid(ws1Root, 'security ingress rollback', { format: 'compact' });
  assert.ok(updatedSearch.some(m => m.slug === 'k8s-delete-guard'), 'Updated memory must be discoverable with new domain/trigger');
  console.log('  ✔ Passed: Memory Studio patch successfully persisted to markdown frontmatter and synced to SQLite.\n');

  // ==========================================
  // TEST 22: Standalone Memory Studio CLI & Direct Browser Persistence Server
  // ==========================================
  console.log('Test 22: Standalone Memory Studio CLI & Direct Browser Persistence Server...');
  const studioServer = await startStudioServer({
    port: 54321,
    host: '127.0.0.1',
    workspaceRoot: ws1Root,
    autoOpen: false,
    strictPort: true
  });

  try {
    assert.equal(studioServer.port, 54321, 'Studio server must bind to requested port');

    // 22.1 Test GET / (HTML canvas)
    const indexRes = await fetch(`${studioServer.url}/`);
    assert.equal(indexRes.status, 200, 'GET / must return 200 OK');
    const indexHtml = await indexRes.text();
    assert.ok(indexHtml.includes('Memory Studio'), 'HTML response must include Memory Studio UI');
    assert.ok(indexHtml.includes('btn-save-disk'), 'HTML response must include direct browser save button');

    // 22.2 Test GET /api/graph
    const graphRes = await fetch(`${studioServer.url}/api/graph`);
    assert.equal(graphRes.status, 200, 'GET /api/graph must return 200 OK');
    const graphJson = await graphRes.json();
    assert.ok(Array.isArray(graphJson.nodes), 'Graph response must contain nodes array');
    assert.ok(Array.isArray(graphJson.links), 'Graph response must contain links array');

    // 22.3 Test POST /api/patch (direct browser save)
    const directPatchPayload = {
      modified_nodes: [
        {
          slug: 'k8s-delete-guard',
          domain: 'devops',
          type: 'tool-gotcha',
          description: 'WHEN deleting ingress or cluster pods THEN check active traffic routes',
          verified: '2026-03-20'
        }
      ],
      added_links: [],
      removed_links: []
    };

    const patchRes = await fetch(`${studioServer.url}/api/patch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Studio-Token': studioServer.studioToken
      },
      body: JSON.stringify(directPatchPayload)
    });
    assert.equal(patchRes.status, 200, 'POST /api/patch must return 200 OK');
    const patchJson = await patchRes.json();
    assert.equal(patchJson.ok, true, 'Patch response must indicate success');
    assert.equal(patchJson.nodesUpdated, 1, 'Patch response must report 1 node updated');

    // Verify on disk
    const savedFile = fs.readFileSync(path.join(ws1Root, '.agents', 'rules', 'memory', 'k8s-delete-guard.md'), 'utf8');
    const parsedSaved = parseYamlFrontmatter(savedFile);
    assert.equal(parsedSaved.frontmatter.domain, 'devops', 'Direct browser save must update markdown frontmatter domain');
    assert.equal(parsedSaved.frontmatter.verified, '2026-03-20', 'Direct browser save must update verified date');

    // 22.4 Test GET /api/health
    const healthRes = await fetch(`${studioServer.url}/api/health`);
    assert.equal(healthRes.status, 200, 'GET /api/health must return 200 OK');
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'running', 'Health endpoint must report running status');
  } finally {
    await studioServer.close();
  }
  console.log('  ✔ Passed: Standalone Memory Studio CLI server provides direct browser-to-disk persistence via /api/patch.\n');

  // ==========================================
  // TEST 23: 3-Way Conflict Resolution & Visual Diff for Team Layer
  // ==========================================
  console.log('Test 23: 3-Way Conflict Resolution & Visual Diff for Team Layer...');
  
  // 23.1 Register team repo and setup rule
  const addConflictRes = addTeamRepository('core-platform', 'https://github.com/org/core-platform.git', 'Core Platform', ws1Root);
  const teamRulePath = path.join(addConflictRes.dir, 'k8s-pod-governance.md');
  fs.writeFileSync(teamRulePath, `---
name: k8s-pod-governance
type: convention
domain: kubernetes
description: Pod governance standards across core platform
verified: 2026-03-25
---
# Pod Governance
## Why
Standardize pod security context.
## How to apply
Always set runAsNonRoot: true.
`, 'utf8');

  // Setup divergent private rule
  const privateDir = path.join(process.env.KC_STORAGE_DIR, 'private');
  fs.mkdirSync(privateDir, { recursive: true });
  const privateRulePath = path.join(privateDir, 'k8s-pod-governance.md');
  fs.writeFileSync(privateRulePath, `---
name: k8s-pod-governance
type: convention
domain: kubernetes
description: Local custom pod governance rule
verified: 2026-01-01
---
# Pod Governance
## Why
Local override for development testing.
## How to apply
Local dev pods may use runAsNonRoot: false.
`, 'utf8');

  // 23.2 Audit conflicts
  const conflictAudit = auditTeamConflicts(ws1Root);
  assert.equal(conflictAudit.status, 'CONFLICTS_DETECTED', 'Conflict audit must detect divergence between private and team');
  assert.ok(conflictAudit.conflictsCount >= 1, 'Should find at least 1 conflict');
  const targetConflict = conflictAudit.conflicts.find(c => c.slug === 'k8s-pod-governance');
  assert.ok(targetConflict, 'Conflict list must contain k8s-pod-governance');
  assert.ok(targetConflict.diffSummary, 'Conflict must contain visual diffSummary');
  assert.equal('recommendedResolution' in targetConflict, false, 'auditTeamConflicts must not guess recommendedResolution from timestamp math');

  // 23.3 Resolve via keep_private
  const keepRes = resolveTeamConflict(ws1Root, { slug: 'k8s-pod-governance', resolution: 'keep_private' });
  assert.equal(keepRes.ok, true, 'resolveTeamConflict with keep_private must succeed');
  assert.equal(keepRes.action, 'kept_private_override');
  assert.ok(fs.existsSync(privateRulePath), 'Private file must remain after keep_private');

  // 23.4 Resolve via merge_both
  const mergedRule = `---
name: k8s-pod-governance
type: convention
domain: kubernetes
description: Unified pod governance for both prod and local dev
verified: 2026-03-25
---
# Pod Governance
## Why
Standardize pod security context while supporting dev exceptions.
## How to apply
Enforce runAsNonRoot: true in production, allow exceptions in dev.
`;
  const mergeRes = resolveTeamConflict(ws1Root, {
    slug: 'k8s-pod-governance',
    resolution: 'merge_both',
    mergedContent: mergedRule
  });
  assert.equal(mergeRes.ok, true, 'resolveTeamConflict with merge_both must succeed');
  assert.equal(mergeRes.action, 'merged_both_versions');
  const mergedContentDisk = fs.readFileSync(privateRulePath, 'utf8');
  assert.ok(mergedContentDisk.includes('Unified pod governance'), 'Disk file must contain merged content');

  // 23.5 Resolve via adopt_team (unlinks private copy)
  const adoptRes = resolveTeamConflict(ws1Root, { slug: 'k8s-pod-governance', resolution: 'adopt_team' });
  assert.equal(adoptRes.ok, true, 'resolveTeamConflict with adopt_team must succeed');
  assert.equal(adoptRes.action, 'adopted_team_standard');
  assert.equal(fs.existsSync(privateRulePath), false, 'Private file must be removed after adopting team standard');

  // Cleanup conflict repo
  removeTeamRepository('core-platform', true, ws1Root);
  console.log('  ✔ Passed: 3-way conflict detection, visual diff summary, and resolution strategies verified.\n');

  // ==========================================
  // TEST 24: Memory Dreaming & Autonomous Semantic Synthesis (/kc-consolidate)
  // ==========================================
  console.log('Test 24: Memory Dreaming & Autonomous Semantic Synthesis (/kc-consolidate)...');

  // Create two closely related, fragmented memories in workspace
  const dreamDir = path.join(ws1Root, '.agents', 'rules', 'memory');
  fs.writeFileSync(path.join(dreamDir, 'k8s-cpu-throttling.md'), `---
name: k8s-cpu-throttling
type: tool-gotcha
domain: kubernetes
description: When detecting CFS CPU throttling in Kubernetes pods
verified: 2026-03-01
---
# CPU Throttling
## Why
CFS quota throttling causes latency spikes.
## How to apply
Increase CPU limits or disable quotas.
`, 'utf8');

  fs.writeFileSync(path.join(dreamDir, 'k8s-memory-oom-guard.md'), `---
name: k8s-memory-oom-guard
type: tool-gotcha
domain: kubernetes
description: When preventing Kubernetes pod container OOM kills and cgroup memory exhaustion
verified: 2026-03-01
---
# Memory OOM Guard
## Why
Container OOM kills drop traffic abruptly.
## How to apply
Set memory request equal to limit.
`, 'utf8');

  await syncSqliteIndex(ws1Root);

  const dreamResult = dreamMemoryConsolidation(ws1Root, { domain: 'kubernetes', threshold: 0.45 });
  assert.ok(dreamResult.totalMemoriesAnalyzed >= 2, 'Should analyze at least 2 memories');
  assert.ok(typeof dreamResult.embeddingProvider === 'string', 'Dream result must report embeddingProvider');
  assert.equal(dreamResult.thresholdUsed, 0.45);
  assert.ok(Array.isArray(dreamResult.clusters), 'Dream result must contain clusters array');
  assert.ok(dreamResult.clusters.length >= 1, 'Should discover at least 1 consolidation cluster');
  const dreamCluster = dreamResult.clusters[0];
  assert.ok(dreamCluster.memberSlugs.length >= 2, 'Cluster must contain multiple member slugs');
  assert.ok(Array.isArray(dreamCluster.members) && dreamCluster.members.length >= 2, 'Cluster must include deterministic member metadata');
  assert.ok(dreamCluster.similarityStats && typeof dreamCluster.similarityStats.maxTriggerSim === 'number', 'Cluster must report exact similarityStats');
  assert.equal('estimatedTokenSavingsPct' in dreamCluster, false, 'Cluster must not emit fabricated estimatedTokenSavingsPct');
  assert.equal('synthesizedBody' in dreamCluster, false, 'Cluster must not emit mechanical synthesizedBody concatenation');
  assert.equal('consolidationPotential' in dreamResult, false, 'Dream result must not emit coarse hardcoded consolidationPotential');

  // Cleanup dream memories
  fs.unlinkSync(path.join(dreamDir, 'k8s-cpu-throttling.md'));
  fs.unlinkSync(path.join(dreamDir, 'k8s-memory-oom-guard.md'));
  await syncSqliteIndex(ws1Root);
  console.log('  ✔ Passed: Automated memory dreaming, semantic clustering, and proposal synthesis verified.\n');

  // ==========================================
  // TEST 25: Closed-Loop Execution-Driven Efficacy Hook
  // ==========================================
  console.log('Test 25: Closed-Loop Execution-Driven Efficacy Hook & Confidence Modulation...');

  // 25.1 Create test memory
  fs.writeFileSync(path.join(dreamDir, 'test-runner-guideline.md'), `---
name: test-runner-guideline
type: convention
domain: testing
description: When configuring unit and integration test runner environments
verified: 2026-03-01
---
# Test Runner Guideline
## Why
Ensure deterministic test execution.
## How to apply
Always execute tests with timeout guards.
`, 'utf8');
  await syncSqliteIndex(ws1Root);

  // Initial baseline efficacy
  recordMemoryEfficacy('test-runner-guideline', 'applied');

  // 25.2 Correlate successful test run
  const passHookResult = correlateTestExecutionEfficacy(ws1Root, {
    command: 'npm test',
    exitCode: 0,
    stdout: 'All 24 test suites passed successfully in 3.2s',
    slugs: ['test-runner-guideline']
  });
  assert.equal(passHookResult.outcome, 'PASSED', 'Hook outcome must be PASSED');
  assert.ok(passHookResult.correlatedSlugs.includes('test-runner-guideline'));
  assert.ok(passHookResult.updatedScores['test-runner-guideline'] >= 1.0, 'Efficacy score must remain high on pass');

  // 25.3 Correlate failed test run
  const failHookResult = correlateTestExecutionEfficacy(ws1Root, {
    command: 'npm test',
    exitCode: 1,
    stderr: 'Failure in test-runner-guideline: timeout exceeded',
    slugs: ['test-runner-guideline']
  });
  assert.equal(failHookResult.outcome, 'FAILED', 'Hook outcome must be FAILED');
  assert.ok(failHookResult.correlatedSlugs.includes('test-runner-guideline'));
  assert.ok(failHookResult.updatedScores['test-runner-guideline'] < 1.0, 'Efficacy score must be penalized on fail');

  // Repeat failures to bring score below 0.6 threshold
  for (let i = 0; i < 4; i++) {
    correlateTestExecutionEfficacy(ws1Root, {
      command: 'npm test',
      exitCode: 1,
      stderr: 'Repeated assertion failure on test-runner-guideline',
      slugs: ['test-runner-guideline']
    });
  }

  // 25.4 Verify hybrid search confidence modulation and warning
  const modulatedSearch = await searchMemoriesHybrid(ws1Root, 'test runner environments');
  const targetResult = modulatedSearch.find(m => m.slug === 'test-runner-guideline');
  assert.ok(targetResult, 'Target memory must be found in hybrid search');
  assert.ok(targetResult.efficacyScore < 0.6, 'Efficacy score must reflect penalized state');
  assert.ok(targetResult.lowEfficacyWarning, 'Search must attach lowEfficacyWarning when score < 0.6');

  // Cleanup
  fs.unlinkSync(path.join(dreamDir, 'test-runner-guideline.md'));
  await syncSqliteIndex(ws1Root);
  console.log('  ✔ Passed: Execution-driven efficacy hook adjusts telemetry and modulates search confidence.\n');

  // ==========================================
  // TEST 26: Syran First-Principles Pareto Architectural Trade-Off Matrix
  // ==========================================
  console.log('Test 26: Syran First-Principles Pareto Architectural Trade-Off Matrix...');

  const architecturalOptions = [
    {
      name: 'Direct SQLite FTS + Vector',
      description: 'Embedded single-binary database with FTS5 and in-process vector cosine calculation',
      scores: { latency: 5, operational_overhead: 1, implementation_cost: 2, extensibility: 8 }
    },
    {
      name: 'External Elastic Cluster',
      description: 'Distributed external cluster with dedicated REST coordinator nodes',
      scores: { latency: 45, operational_overhead: 9, implementation_cost: 8, extensibility: 9 }
    },
    {
      name: 'In-Memory Linear Scan',
      description: 'Plain JSON in memory with linear regex scan',
      scores: { latency: 25, operational_overhead: 2, implementation_cost: 1, extensibility: 3 }
    }
  ];

  const architecturalCriteria = [
    { name: 'latency', weight: 3.0, direction: 'minimize', provenance: 'measured', description: 'Query execution latency in milliseconds' },
    { name: 'operational_overhead', weight: 2.0, direction: 'minimize', provenance: 'estimated', description: 'Infrastructure maintenance complexity' },
    { name: 'implementation_cost', weight: 2.0, direction: 'minimize', provenance: 'estimated', description: 'Development effort in engineer-weeks' },
    { name: 'extensibility', weight: 1.0, direction: 'maximize', provenance: 'estimated', description: 'Feature growth capacity' }
  ];

  const mautEvaluation = evaluateArchitecturalTradeoffs(architecturalOptions, architecturalCriteria);
  assert.equal(mautEvaluation.status, 'COMPLETE', 'Evaluation status must be COMPLETE');
  assert.equal(mautEvaluation.officer, 'Syran');
  assert.equal(mautEvaluation.candidatesEvaluated, 3);
  assert.equal(mautEvaluation.criteriaCount, 4);

  // Pareto Frontier verification
  assert.ok(Array.isArray(mautEvaluation.paretoFrontier), 'Pareto frontier must be an array');
  assert.ok(mautEvaluation.paretoFrontier.includes('Direct SQLite FTS + Vector'), 'Optimal candidate must be on Pareto frontier');

  // Utility ranking
  assert.equal(mautEvaluation.optimalCandidate, 'Direct SQLite FTS + Vector', 'Direct SQLite must rank first based on weights');
  assert.equal(mautEvaluation.utilityRanking[0].name, 'Direct SQLite FTS + Vector');
  assert.ok(mautEvaluation.utilityRanking[0].utilityScore > mautEvaluation.utilityRanking[1].utilityScore);

  // Pivot Analysis
  assert.ok(mautEvaluation.pivotAnalysis, 'Pivot sensitivity analysis must be generated');

  // Syran Persona Contraction Prohibition Check
  const counsel = mautEvaluation.officerCounsel;
  assert.ok(typeof counsel === 'string' && counsel.length > 50, 'Officer counsel must be a non-empty string');
  assert.ok(counsel.includes('Captain'), 'Officer counsel must formally address the Captain');
  assert.ok(counsel.includes('Pareto'), 'Officer counsel must reference the Pareto frontier');

  const contractionPattern = /\b(can't|don't|won't|isn't|aren't|haven't|hasn't|didn't|couldn't|shouldn't|wouldn't|it's|they're|we're|i'm|you're)\b/i;
  assert.equal(contractionPattern.test(counsel), false, 'Officer counsel must NOT contain any contractions');

  console.log('  ✔ Passed: Syran Trade-Off Matrix calculates MAUT utilities, Pareto frontier, pivot sensitivity, and zero-contraction counsel.\n');

  // ==========================================
  // TEST 27: Unified Layer Provider Pattern & Multi-Team Routing (Apply A, Fix 1, Fix 2, Fix 3)
  // ==========================================
  console.log('Test 27: Unified Layer Provider Pattern & Multi-Team Routing...');
  const layerProvider = createLayerProvider(ws1Root);
  const activeLayers = layerProvider.getActiveLayers();
  assert.ok(Array.isArray(activeLayers), 'activeLayers must be an array');
  assert.ok(activeLayers.some(l => l.key === 'workspace'), 'Must include workspace layer');
  assert.ok(activeLayers.some(l => l.key === 'private'), 'Must include private layer');

  const sampleEntry = layerProvider.findMemoryFile('k8s-delete-guard');
  assert.ok(sampleEntry, 'Layer provider should find sample entry across layers');
  assert.equal(layerProvider.resolveTeamRepoDir('non-existent-team'), null, 'Resolving invalid team slug must return null');
  assert.ok(layerProvider.resolveTeamRepoDir('default'), 'Resolving default team slug should return team dir');

  let promoErr = null;
  try {
    prepareTeamPromotion(ws1Root, { slug: 'k8s-delete-guard', content: '# Test Guard\nSample content', teamSlug: 'non-existent-team' });
  } catch (err) {
    promoErr = err;
  }
  assert.ok(promoErr, 'Promoting to invalid team slug must throw');
  assert.ok(promoErr.message.includes("Team repository 'non-existent-team' was not found"));
  console.log('  ✔ Passed: Unified Layer Provider Pattern decouples filesystem from memory store.\n');

  // ==========================================
  // TEST 28: GraphRAG Multi-Hop Spanning Tree Recall (Apply 💡 4)
  // ==========================================
  console.log('Test 28: GraphRAG Multi-Hop Spanning Tree Recall...');
  const spanningTree = getMemorySpanningTree(ws1Root, 'k8s-delete-guard', { depth: 2 });
  assert.equal(spanningTree.rootSlug, 'k8s-delete-guard');
  assert.ok(Array.isArray(spanningTree.nodes), 'Nodes must be an array');
  assert.ok(Array.isArray(spanningTree.edges), 'Edges must be an array');
  assert.ok(typeof spanningTree.contextEnvelope === 'string', 'Context envelope must be a string');
  assert.ok(spanningTree.contextEnvelope.includes('GraphRAG Spanning Tree Context Envelope'), 'Envelope title must be present');

  const linkKeys = spanningTree.links.map(l => `${l.source}->${l.target}:${l.type}`);
  const uniqueLinkKeys = new Set(linkKeys);
  assert.equal(linkKeys.length, uniqueLinkKeys.size, 'Spanning tree links must be de-duplicated');

  const enrichedRes = getMemoryContent(ws1Root, 'all', 'k8s-delete-guard', null, { depth: 2 });
  assert.ok(enrichedRes.spanningTree, 'Spanning tree object should be attached when depth > 1');
  assert.ok(enrichedRes.content.includes('GraphRAG Spanning Tree Context Envelope'), 'Context envelope should be in content');
  console.log('  ✔ Passed: GraphRAG Multi-Hop Spanning Tree traversed reference graph with cycle safety.\n');

  // ==========================================
  // TEST 29: Deterministic Workspace Session Snapshot (Zero Boilerplate)
  // ==========================================
  console.log('Test 29: Deterministic Workspace Session Snapshot...');
  const cleanSnapWs = path.join(tempRoot, 'clean-snap-ws');
  fs.mkdirSync(cleanSnapWs, { recursive: true });
  const cleanSnap = getWorkspaceSessionSnapshot(cleanSnapWs);
  assert.equal(cleanSnap.has_uncommitted_changes, false);
  assert.equal(cleanSnap.elicitation_prompt_recommended, false);
  assert.deepEqual(cleanSnap.modified_files, []);
  console.log('  ✔ Passed: Deterministic session snapshot reports working tree state cleanly with zero regex fabrication.\n');

  // ==========================================
  // TEST 30: Explicit-Only Efficacy Attribution & Strict CQS Search
  // ==========================================
  console.log('Test 30: Explicit-Only Efficacy Attribution & Strict CQS Search...');
  const missingSlugsRes = correlateTestExecutionEfficacy(ws1Root, {
    command: 'npm test',
    exitCode: 0
  });
  assert.equal(missingSlugsRes.status, 'error', 'correlateTestExecutionEfficacy must reject omitted slugs');

  const searchResults = await searchMemoriesHybrid(ws1Root, 'delete namespace');
  assert.ok(Array.isArray(searchResults), 'Hybrid search must return array');
  assert.ok(searchResults.length > 0, 'Should find memory result');
  assert.ok(typeof searchResults[0].embeddingProvider === 'string', 'Hybrid search must surface embeddingProvider');
  console.log('  ✔ Passed: Explicit-only efficacy attribution and strict CQS search verified.\n');

  // ==========================================
  // TEST 31: Visual Memory Studio In-Chat Generative UI & Claude Code Fallback (Apply 💡 6)
  // ==========================================
  console.log('Test 31: Visual Memory Studio In-Chat Generative UI & Claude Code Fallback...');
  const testArtifactDir = path.join(tempRoot, 'artifacts');
  fs.mkdirSync(testArtifactDir, { recursive: true });

  // 1. Antigravity In-Chat Generative UI Embed Mode
  const inChatResult = await renderVisualMemoryStudio(ws1Root, {
    mode: 'in_chat',
    compact: true,
    artifactDir: testArtifactDir,
    fileName: 'studio-in-chat.html'
  });
  assert.equal(inChatResult.status, 'ready');
  assert.equal(inChatResult.platform, 'antigravity');
  assert.equal(inChatResult.mode, 'in_chat');
  assert.ok(inChatResult.embedTag.startsWith('<agent-embed src="file://'), 'Embed tag must be formatted as <agent-embed>');
  assert.ok(inChatResult.embedTag.includes('studio-in-chat.html'));
  assert.ok(fs.existsSync(inChatResult.artifactPath), 'HTML artifact must be saved to disk');
  const inChatHtml = fs.readFileSync(inChatResult.artifactPath, 'utf8');
  assert.ok(inChatHtml.includes('__KC_VENDOR_D3__'), 'Self-contained vendored D3 engine must be embedded offline for CSP compliance');
  assert.equal(/<script\s+[^>]*src=/i.test(inChatHtml), false, 'In-chat Studio HTML must have zero external script CDN dependencies');
  assert.equal(inChatHtml.includes('tailwindcss.min.js'), false, 'Studio HTML must have zero external Tailwind CDN dependency');
  assert.ok(inChatHtml.includes('var(--background'), 'Antigravity theme token must be styled');

  // Test automatic artifact directory resolution via ANTIGRAVITY_CONVERSATION_ID
  process.env.ANTIGRAVITY_CONVERSATION_ID = 'test-conv-987';
  const autoArtifactResult = await renderVisualMemoryStudio(ws1Root, { mode: 'in_chat', fileName: 'auto-studio.html' });
  assert.ok(autoArtifactResult.artifactPath.includes('test-conv-987'), 'Must resolve artifact path using ANTIGRAVITY_CONVERSATION_ID');
  delete process.env.ANTIGRAVITY_CONVERSATION_ID;

  // 2. Claude Code Browser Fallback Mode
  const browserResult = await renderVisualMemoryStudio(ws1Root, {
    mode: 'browser',
    autoOpen: false,
    port: 4299,
    artifactDir: testArtifactDir,
    fileName: 'studio-browser.html'
  });
  assert.equal(browserResult.status, 'ready');
  assert.equal(browserResult.platform, 'claude_code');
  assert.equal(browserResult.mode, 'browser');
  assert.ok(browserResult.serverUrl.includes('4299'), 'Server URL must reflect designated port');
  assert.ok(browserResult.offlineHtmlPath.includes('studio-browser.html'));
  assert.ok(browserResult.stats.nodes > 0, 'Graph stats must report nodes');

  // Stop Studio background instance cleanly
  await stopStudioService();

  console.log('  ✔ Passed: Visual Memory Studio provides in-chat generative UI for Antigravity and browser server fallback for Claude Code.\n');

  // ==========================================
  // TEST 32: Session-Start Lifecycle Hook Schema & Memory Store Statistics Integrity
  // ==========================================
  console.log('Test 32: Session-Start Lifecycle Hook Schema & Memory Store Statistics Integrity...');
  const statsCheck = getLayerStatistics(ws1Root);
  assert.ok(statsCheck.paths.settings, 'getLayerStatistics must provide paths.settings');
  assert.equal(typeof statsCheck.counts.total, 'number', 'counts.total must be numeric');
  assert.equal(typeof statsCheck.counts.active, 'number', 'counts.active must be numeric');
  assert.ok(Array.isArray(statsCheck.staleness?.staleEntries), 'staleness.staleEntries must be an array');
  assert.equal(typeof statsCheck.syncStatus.privateGit.isClean, 'boolean', 'privateGit.isClean must be boolean');
  assert.equal(typeof statsCheck.syncStatus.privateGit.uncommittedCount, 'number', 'privateGit.uncommittedCount must be numeric');
  assert.ok(Array.isArray(statsCheck.syncStatus.privateGit.uncommittedList), 'privateGit.uncommittedList must be an array');
  assert.equal(typeof statsCheck.syncStatus.privateGit.upstreamAhead, 'number', 'privateGit.upstreamAhead must be numeric');

  // Run bin/session-start.js to verify no ReferenceErrors or undefined outputs
  const sessionStartBin = path.join(process.cwd(), 'plugins', 'knowledge-capture', 'bin', 'session-start.js');
  const startRaw = execFileSync(process.execPath, [sessionStartBin], {
    cwd: ws1Root,
    encoding: 'utf8',
    env: { ...process.env, WORKSPACE_DIR: ws1Root, KC_ONNX_AUTO_INSTALL: '0' }
  });
  const startJson = JSON.parse(startRaw);
  assert.ok(Array.isArray(startJson.injectSteps), 'session-start must return injectSteps array');
  assert.ok(startJson.injectSteps.length > 0, 'session-start must emit non-empty injectSteps');
  const reportMsg = startJson.injectSteps[0].systemMessage.systemMessage;
  assert.ok(reportMsg.includes('### 🧠 Knowledge Capture Active'), 'Must include active header');
  assert.ok(!reportMsg.includes('undefined uncommitted memory update(s)'), 'Must not contain undefined uncommitted count');

  // Verify case-insensitive file resolution in LayerProvider
  const lp = createLayerProvider(ws1Root);
  const caseInsensitiveMatch = lp.findMemoryFile('K8S-DELETE-GUARD', 'workspace');
  assert.ok(caseInsensitiveMatch, 'findMemoryFile must resolve slug case-insensitively');
  assert.equal(caseInsensitiveMatch.slug.toLowerCase(), 'k8s-delete-guard');

  console.log('  ✔ Passed: Session-Start hook schema, stats integrity, and case-insensitive resolution verified.\n');

  // ==========================================
  // TEST 33: SQLite Schema v2 Multi-Team & Subdir Collision Safety + Float32 Binary BLOBs
  // ==========================================
  console.log('Test 33: SQLite Schema v2 Collision Safety, Dirty Check, & Binary BLOB Vectors...');
  const v2Ws = path.join(tempRoot, 'v2-collision-ws');
  const v2Sub1 = path.join(v2Ws, '.agents', 'rules', 'memory', 'sub1');
  const v2Sub2 = path.join(v2Ws, '.agents', 'rules', 'memory', 'sub2');
  fs.mkdirSync(v2Sub1, { recursive: true });
  fs.mkdirSync(v2Sub2, { recursive: true });

  fs.writeFileSync(path.join(v2Sub1, 'guide.md'), `---
name: sub1-guide
domain: backend
type: convention
description: Subdirectory one backend guide
---
# Subdir 1 Guide
Rule for sub1.
`, 'utf8');
  fs.writeFileSync(path.join(v2Sub2, 'guide.md'), `---
name: sub2-guide
domain: frontend
type: convention
description: Subdirectory two frontend guide
---
# Subdir 2 Guide
Rule for sub2.
`, 'utf8');

  const teamRepoA = addTeamRepository('team-alpha', 'https://github.com/org/team-alpha.git', 'Team Alpha', v2Ws);
  const teamRepoB = addTeamRepository('team-beta', 'https://github.com/org/team-beta.git', 'Team Beta', v2Ws);
  fs.writeFileSync(path.join(teamRepoA.dir, 'shared-name.md'), `---
name: alpha-standard
domain: devops
type: convention
description: Alpha team Kubernetes standard
---
# Alpha Standard
`, 'utf8');
  fs.writeFileSync(path.join(teamRepoB.dir, 'shared-name.md'), `---
name: beta-standard
domain: security
type: convention
description: Beta team security standard
---
# Beta Standard
`, 'utf8');

  await syncSqliteIndex(v2Ws);
  assert.equal(isIndexDirty(v2Ws), false, 'Freshly synced v2 index must not be dirty');

  const v2Db = getDatabase();
  const schemaVer = v2Db.prepare("SELECT val FROM meta WHERE key = 'schema_version'").get();
  assert.ok(Number(schemaVer?.val) >= 3, `SQLite schema_version must be >= 3 (got ${schemaVer?.val})`);

  const v2WsId = normalizeWorkspaceId(v2Ws);
  const v2Rows = v2Db.prepare("SELECT layer, team_slug, path, slug, trigger_vector FROM memories WHERE workspace_id = ? OR workspace_id = 'global'").all(v2WsId);
  assert.ok(v2Rows.some(r => r.slug === 'sub1-guide'), 'sub1/guide.md must be preserved');
  assert.ok(v2Rows.some(r => r.slug === 'sub2-guide'), 'sub2/guide.md must not overwrite sub1/guide.md');
  assert.ok(v2Rows.some(r => r.layer === 'team' && r.team_slug === 'team-alpha' && r.slug === 'alpha-standard'), 'team-alpha entry must be indexed');
  assert.ok(v2Rows.some(r => r.layer === 'team' && r.team_slug === 'team-beta' && r.slug === 'beta-standard'), 'team-beta entry must not collide with team-alpha');

  const sampleVecRow = v2Rows.find(r => r.trigger_vector);
  assert.ok(Buffer.isBuffer(sampleVecRow.trigger_vector) || sampleVecRow.trigger_vector instanceof Uint8Array, 'Vectors must be persisted as compact Float32 binary BLOBs');

  removeTeamRepository('team-alpha', true, v2Ws);
  removeTeamRepository('team-beta', true, v2Ws);
  console.log('  ✔ Passed: Schema v2 eliminates team/subdir PK collisions and stores compact Float32 BLOBs.\n');

  // ==========================================
  // TEST 34: Drift Detector False-Positive Elimination & Structured Evidence
  // ==========================================
  console.log('Test 34: Drift Detector Negation/Migration Parsing & Evidence Extraction...');
  const driftFixWs = path.join(tempRoot, 'drift-fix-ws');
  const driftFixMem = path.join(driftFixWs, '.agents', 'rules', 'memory');
  const nestedSrcDir = path.join(driftFixWs, 'src', 'nested');
  fs.mkdirSync(driftFixMem, { recursive: true });
  fs.mkdirSync(nestedSrcDir, { recursive: true });
  fs.writeFileSync(path.join(nestedSrcDir, 'custom-config.ts'), 'export default {};\n', 'utf8');
  fs.writeFileSync(path.join(driftFixWs, 'package.json'), JSON.stringify({
    name: 'drift-fix-test',
    engines: { node: '>=22.0.0' }
  }), 'utf8');

  // Two non-contradictory rules: one mentions migration from Node 18 to Node 22 and negates npm / legacy files
  fs.writeFileSync(path.join(driftFixMem, 'pnpm-rule-1.md'), `---
name: pnpm-rule-1
domain: javascript
type: convention
description: When installing packages or upgrading runtime
verified: 2026-04-01
---
# Package Policy
Always use pnpm; do not use npm for installs.
Upgraded from Node 18 to Node 22. Refer to custom-config.ts for settings. Do not create .legacy.json.
`, 'utf8');
  fs.writeFileSync(path.join(driftFixMem, 'pnpm-rule-2.md'), `---
name: pnpm-rule-2
domain: javascript
type: convention
description: When installing dependencies in CI workflows
verified: 2026-04-01
---
# CI Package Policy
Use pnpm install --frozen-lockfile for reproducible builds.
`, 'utf8');

  const cleanDriftRes = detectContradictionsAndDrift(driftFixWs);
  assert.equal(cleanDriftRes.drifts.some(d => d.type === 'runtime_engine_drift'), false, 'Migration phrase "from Node 18 to Node 22" must NOT trigger runtime engine drift');
  assert.equal(cleanDriftRes.drifts.some(d => d.type === 'referenced_file_missing'), false, 'Nested existing file and negated missing file must NOT trigger missing-file drift');
  assert.ok(Array.isArray(cleanDriftRes.overlapping_pairs), 'overlapping_pairs array must be included for host-agent semantic review');
  console.log('  ✔ Passed: Drift detector eliminates migration and nested-file false positives.\n');

  // ==========================================
  // TEST 35: Memory Studio CSRF Protection, Body Limit, UI Escape & Browser Links
  // ==========================================
  console.log('Test 35: Memory Studio CSRF Guard, Body Size Limit, HTML Escape & Delink UI...');
  const xssDesc = 'Guard </script><script>alert(1)</script> injection';
  const studioSecurityWs = path.join(tempRoot, 'studio-sec-ws');
  const studioSecMem = path.join(studioSecurityWs, '.agents', 'rules', 'memory');
  fs.mkdirSync(studioSecMem, { recursive: true });
  fs.writeFileSync(path.join(studioSecMem, 'xss-guard.md'), `---
name: xss-guard
domain: security
type: convention
description: ${xssDesc}
verified: 2026-04-01
---
# XSS Guard
`, 'utf8');

  const secHtml = generateKnowledgeGraphHtml(studioSecurityWs, { studioToken: 'tok-secret-123' });
  assert.ok(!secHtml.includes('</script><script>alert(1)'), 'Embedded JSON must escape </script> tags safely');
  assert.ok(secHtml.includes('btn-delink-node'), 'Studio HTML must include Clear Links (#btn-delink-node) button');
  assert.ok(secHtml.includes('value="overrides"'), 'Studio HTML connect type selector must support overrides links');
  assert.ok(secHtml.includes('X-Studio-Token'), 'Studio HTML must attach X-Studio-Token header when configured');

  const { default: http } = await import('node:http');
  const sendRawPost = (targetUrl, headers, bodyStr) => new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Length': Buffer.byteLength(bodyStr),
        ...headers
      }
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
    req.write(bodyStr);
    req.end();
  });

  const secServer = await startStudioServer({
    port: 54322,
    host: '127.0.0.1',
    workspaceRoot: studioSecurityWs,
    autoOpen: false,
    strictPort: true
  });
  try {
    // Evil cross-origin POST must be rejected with 403
    const evilOriginRes = await sendRawPost(`${secServer.url}/api/patch`, {
      'Content-Type': 'application/json',
      'Origin': 'https://evil.example.com',
      'X-Studio-Token': secServer.studioToken
    }, JSON.stringify({ modified_nodes: [] }));
    assert.equal(evilOriginRes.status, 403, 'Cross-origin POST /api/patch must be rejected with 403');

    // Sec-Fetch-Site: cross-site must be rejected with 403
    const crossSiteRes = await sendRawPost(`${secServer.url}/api/patch`, {
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'cross-site',
      'X-Studio-Token': secServer.studioToken
    }, JSON.stringify({ modified_nodes: [] }));
    assert.equal(crossSiteRes.status, 403, 'Sec-Fetch-Site: cross-site POST must be rejected with 403');

    // Invalid X-Studio-Token must be rejected with 403
    const badTokRes = await fetch(`${secServer.url}/api/patch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Studio-Token': 'wrong-token'
      },
      body: JSON.stringify({ modified_nodes: [] })
    });
    assert.equal(badTokRes.status, 403, 'Mismatched X-Studio-Token must be rejected with 403');

    // Oversized body (> 1 MB) must be rejected with 413
    const hugeBodyRes = await fetch(`${secServer.url}/api/patch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Studio-Token': secServer.studioToken
      },
      body: JSON.stringify({ modified_nodes: [{ slug: 'x', padding: 'a'.repeat(1024 * 1024 + 100) }] })
    });
    assert.equal(hugeBodyRes.status, 413, 'Payload > 1MB must be rejected with 413');
  } finally {
    await secServer.close();
  }
  console.log('  ✔ Passed: Memory Studio enforces CSRF origin/token checks, 1MB body limit, and safe HTML escaping.\n');

  // ==========================================
  // TEST 36: YAML Block Scalars (| vs >) & Safe Quoting Round-Trip
  // ==========================================
  console.log('Test 36: YAML Block Scalars & Safe Scalar Serialization...');
  const blockYaml = `---
name: yaml-block-test
description: |
  Line one
  Line two
summary: >
  Folded line one
  folded line two

  Second paragraph
---
# Body
`;
  const parsedBlock = parseYamlFrontmatter(blockYaml);
  assert.equal(parsedBlock.frontmatter.description, 'Line one\nLine two', 'Literal | block scalar must preserve newlines');
  assert.equal(parsedBlock.frontmatter.summary, 'Folded line one folded line two\nSecond paragraph', 'Folded > block scalar must fold single newlines and preserve paragraph break');

  const trickDesc = 'Use key: value # with hash and [brackets]';
  const serializedYaml = serializeYamlFrontmatter({
    name: 'yaml-roundtrip',
    domain: 'general',
    description: trickDesc,
    related: ['ref-one', 'item: two']
  }, '# Body\n');
  const reparsedTrick = parseYamlFrontmatter(serializedYaml);
  assert.equal(reparsedTrick.frontmatter.description, trickDesc, 'Special YAML characters (: and #) must round-trip cleanly');
  assert.deepEqual(reparsedTrick.frontmatter.related, ['ref-one', 'item: two'], 'Special characters inside array items must round-trip cleanly');
  console.log('  ✔ Passed: YAML parser distinguishes | vs > block scalars and safely quotes special characters.\n');

  // ==========================================
  // TEST 37: Team Promotion Dirty-Repo Guard, Master Branch Support & Filename Spaces
  // ==========================================
  console.log('Test 37: prepareTeamPromotion Dirty Guard, Non-Main Branch & parsePorcelainZ...');
  const { parsePorcelainZ } = await import('../plugins/knowledge-capture/mcp-server/core/memory-store.js');
  const porcelainSample = 'M  file with spaces.md\0R  new name.md\0old name.md\0?? untracked item.md\0';
  const porcelainEntries = parsePorcelainZ(porcelainSample);
  assert.equal(porcelainEntries.length, 3, 'parsePorcelainZ must parse NUL-delimited statuses including renames');
  assert.equal(porcelainEntries[0].file, 'file with spaces.md', 'Must preserve filenames with spaces intact');
  assert.equal(porcelainEntries[1].file, 'new name.md');
  assert.equal(porcelainEntries[2].file, 'untracked item.md');

  // Team promotion on a repo whose default branch is 'master' and reject dirty working tree
  const masterTeamWs = path.join(tempRoot, 'master-team-ws');
  fs.mkdirSync(path.join(masterTeamWs, '.agents', 'rules', 'memory'), { recursive: true });
  const masterTeamRepo = addTeamRepository('master-org', 'https://github.com/org/master-org.git', 'Master Org', masterTeamWs);
  execFileSync('git', ['init', '-b', 'master'], { cwd: masterTeamRepo.dir, stdio: 'ignore' });
  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/master'], { cwd: masterTeamRepo.dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test Agent'], { cwd: masterTeamRepo.dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: masterTeamRepo.dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(masterTeamRepo.dir, 'README.md'), '# Master Team Repo\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: masterTeamRepo.dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Init master'], { cwd: masterTeamRepo.dir, stdio: 'ignore' });
  // Ensure there is no remote named origin blocking local commit, or remove fake origin remote if set
  try { execFileSync('git', ['remote', 'remove', 'origin'], { cwd: masterTeamRepo.dir, stdio: 'ignore' }); } catch {}

  fs.writeFileSync(path.join(masterTeamRepo.dir, 'dirty-uncommitted.md'), 'temp', 'utf8');
  assert.throws(
    () => prepareTeamPromotion(masterTeamWs, { slug: 'master-rule', content: '# Master Rule\n', teamSlug: 'master-org' }),
    /uncommitted change/,
    'prepareTeamPromotion must reject dirty team repositories'
  );
  fs.unlinkSync(path.join(masterTeamRepo.dir, 'dirty-uncommitted.md'));

  const masterPromo = prepareTeamPromotion(masterTeamWs, {
    slug: 'master-rule',
    content: '# Master Rule\nWorks on master branch.',
    teamSlug: 'master-org'
  });
  assert.equal(masterPromo.success, true, 'prepareTeamPromotion must succeed on non-main master branch');
  assert.ok(masterPromo.prCommand.includes('--base master'), 'PR command must target detected default branch (master)');
  removeTeamRepository('master-org', true, masterTeamWs);
  console.log('  ✔ Passed: parsePorcelainZ, dirty-repo guard, and non-main default branch promotion verified.\n');

  // ==========================================
  // TEST 38: Session-End Hook Deterministic Execution on Dirty Repo
  // ==========================================
  console.log('Test 38: Session-End Hook Deterministic Execution on Dirty Repo...');
  const dirtyHookWs = path.join(tempRoot, 'dirty-hook-ws-38');
  fs.mkdirSync(dirtyHookWs, { recursive: true });
  execFileSync('git', ['init'], { cwd: dirtyHookWs, stdio: 'ignore' });
  fs.writeFileSync(path.join(dirtyHookWs, 'changed.js'), 'export const v = 1;\n', 'utf8');
  const dirtySnap = getWorkspaceSessionSnapshot(dirtyHookWs);
  assert.equal(dirtySnap.has_uncommitted_changes, true, 'Snapshot must detect uncommitted workspace changes');
  assert.equal(dirtySnap.modified_files.length, 1);
  console.log('  ✔ Passed: Session-End snapshot accurately reports uncommitted files.\n');

  // ==========================================
  // TEST 39: Calibrated Pure-Semantic Confidence & Knowledge-Capture MCP Server Protocol (roots/list & -32700)
  // ==========================================
  console.log('Test 39: MCP Server Protocol (-32700 Parse Error, Notifications, roots/list Resolution)...');
  const { spawn } = await import('node:child_process');
  const kcMcpPath = path.resolve('plugins/knowledge-capture/mcp-server/index.js');
  const rootsWs = path.join(tempRoot, 'mcp-roots-ws');
  const rootsMemDir = path.join(rootsWs, '.agents', 'rules', 'memory');
  fs.mkdirSync(rootsMemDir, { recursive: true });
  fs.writeFileSync(path.join(rootsMemDir, 'mcp-roots-canary.md'), `---
name: mcp-roots-canary
domain: platform
type: platform-fact
description: Canary rule discovered solely via MCP roots/list
verified: 2026-04-01
---
# MCP Roots Canary
Discovered from MCP client roots/list URI.
`, 'utf8');

  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [kcMcpPath], {
      cwd: tempRoot, // Intentionally NOT rootsWs
      env: { ...process.env, WORKSPACE_ROOT: '', WORKSPACE_DIR: '' },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const responses = [];
    let buffer = '';
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error('Timed out waiting for knowledge-capture MCP server test responses'));
      }
    }, 5000);

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const l of lines) {
        if (!l.trim()) continue;
        const msg = JSON.parse(l);
        responses.push(msg);

        // If server sends roots/list request, reply immediately with file:// URI for rootsWs
        if (msg.method === 'roots/list' && msg.id !== undefined) {
          child.stdin.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              roots: [{ uri: `file://${rootsWs}`, name: 'rootsWs' }]
            }
          }) + '\n');
        }

        // Once we receive initialize, parse-error (-32700), and tools/call result (id: 2)
        if (msg.id === 2) {
          settled = true;
          clearTimeout(timeout);
          child.kill();
          try {
            const initResp = responses.find(r => r.id === 1);
            assert.equal(initResp.result.protocolVersion, '2025-03-26', 'Server must negotiate supported protocolVersion');

            const parseErrResp = responses.find(r => r.error && r.error.code === -32700);
            assert.ok(parseErrResp, 'Invalid JSON line must return JSON-RPC -32700 Parse Error');

            // Ensure no response was emitted for notifications/initialized
            assert.equal(responses.some(r => r.id === undefined && !r.method), false, 'Notifications must never receive JSON-RPC responses');

            const summaryText = msg.result.content[0].text;
            assert.ok(summaryText.includes('mcp-roots-canary'), 'Tool call without workspaceRoot must resolve workspace via MCP roots/list');
            resolve();
          } catch (e) {
            reject(e);
          }
        }
      }
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(err);
      }
    });

    // 1. Initialize with roots capability
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: { roots: { listChanged: true } } }
    }) + '\n');

    // 2. Notification (must NOT emit response, triggers roots/list)
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/initialized'
    }) + '\n');

    // 3. Invalid JSON (must emit -32700)
    child.stdin.write('{not valid json\n');

    // 4. Call get_memory_summary WITHOUT workspaceRoot after slight delay for roots handshake
    setTimeout(() => {
      if (!settled) {
        child.stdin.write(JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_memory_summary', arguments: {} }
        }) + '\n');
      }
    }, 150);
  });
  console.log('  ✔ Passed: MCP server handles -32700 parse errors, notification suppression, and client roots/list.\n');

  // ==========================================
  // TEST 40: bin/install.js & bin/plugin-manager.js Fixes
  // ==========================================
  console.log('Test 40: Installer isNpxExecution /tmp Safety & Plugin ID Validation...');
  const { createRequire } = await import('node:module');
  const requireCjs = createRequire(import.meta.url);
  const { isNpxExecution } = requireCjs('../bin/install.js');
  const { resolvePluginInstallPath } = requireCjs('../bin/plugin-manager.js');

  assert.equal(isNpxExecution('/tmp/agent-marketplace'), false, '/tmp clone must NOT be misclassified as npx execution');
  assert.equal(isNpxExecution('/home/user/templates/agent-marketplace'), false, 'Path containing "temp" must NOT be misclassified as npx execution');
  assert.equal(isNpxExecution('/home/user/.npm/_npx/12345/node_modules/antigravity-plugins'), true, 'Actual _npx cache path must return true');
  assert.throws(
    () => resolvePluginInstallPath('../evil-plugin', 'workspace', tempRoot),
    /Invalid plugin ID/,
    'Path-traversal pluginId must be rejected by assertValidPluginId'
  );

  let badEnableErr = null;
  try {
    execFileSync(process.execPath, [path.resolve('bin/install.js'), '--enable', 'non-existent-plugin-xyz'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    badEnableErr = err;
  }
  assert.ok(badEnableErr && badEnableErr.status === 1, '--enable with unknown plugin ID must exit with code 1');
  console.log('  ✔ Passed: Installer avoids /tmp false-positives and enforces strict plugin ID validation.\n');

  // ==========================================
  // TEST 41: Syran Strict Zero-Default Validation, Provenance & Exact Break-Even Sensitivity
  // ==========================================
  console.log('Test 41: Syran Zero-Default Rejection, Provenance & Exact Break-Even Sensitivity...');
  const missingEval = evaluateArchitecturalTradeoffs(
    [
      { name: 'Measured Option', scores: { latency: 10, reliability: 9 } },
      { name: 'Incomplete Option', scores: { reliability: 9 } } // latency intentionally omitted!
    ],
    [
      { name: 'latency', weight: 3.0, direction: 'minimize', provenance: 'measured' },
      { name: 'reliability', weight: 1.0, direction: 'maximize', provenance: 'measured' }
    ]
  );
  assert.equal(missingEval.status, 'error', 'Missing metric score must be rejected rather than silently defaulted to 0');
  assert.ok(missingEval.errors.some(e => e.includes('Incomplete Option') && e.includes('latency')));
  assert.equal(contractionPattern.test(missingEval.message), false, 'Error message must contain zero contractions');

  const noCriteriaEval = evaluateArchitecturalTradeoffs(
    [{ name: 'A', scores: { cost: 1 } }, { name: 'B', scores: { cost: 2 } }]
  );
  assert.equal(noCriteriaEval.status, 'error', 'Omitted criteria must fail instead of inferring directions');

  // Verify exact closed-form break-even weight math: plugging breakEvenWeight back into MAUT yields U_challenger == U_optimal
  const breakEvenEval = evaluateArchitecturalTradeoffs(
    [
      {
        name: 'SQLite WAL Cache',
        scores: { latency_ms: 3, maintenance_cost: 2, migration_risk: 2, weeks_remaining: 1 },
        scoreProvenance: { latency_ms: 'measured', maintenance_cost: 'estimated', migration_risk: 'estimated', weeks_remaining: 'measured' }
      },
      {
        name: 'Managed Redis',
        scores: { latency_ms: 2, maintenance_cost: 3, migration_risk: 3, weeks_remaining: 2 },
        scoreProvenance: { latency_ms: 'measured', maintenance_cost: 'estimated', migration_risk: 'estimated', weeks_remaining: 'measured' }
      }
    ],
    [
      { name: 'latency_ms', weight: 3, direction: 'minimize' },
      { name: 'maintenance_cost', weight: 4, direction: 'minimize' },
      { name: 'migration_risk', weight: 2, direction: 'minimize' },
      { name: 'weeks_remaining', weight: 3, direction: 'minimize' }
    ]
  );
  assert.equal(breakEvenEval.status, 'COMPLETE');
  assert.equal(breakEvenEval.optimalCandidate, 'SQLite WAL Cache');
  assert.equal(breakEvenEval.provenanceSummary.overall, 'mixed');
  assert.equal(breakEvenEval.provenanceSummary.measuredCells, 4);
  assert.equal(breakEvenEval.provenanceSummary.estimatedCells, 4);
  assert.ok(typeof breakEvenEval.provenanceSummary.epistemicWarning === 'string');
  assert.equal(contractionPattern.test(breakEvenEval.officerCounsel), false, 'Syran counsel must contain zero contractions');
  assert.equal(breakEvenEval.pivotAnalysis.breakEvenWeight, 0.5, '2-option min-max break-even weight on latency_ms must equal exact 0.5');
  assert.equal(breakEvenEval.pivotAnalysis.breakEvenRawWeight, 9, '2-option break-even raw weight on latency_ms must equal exact 9');
  // Plug breakEvenRawWeight back into evaluateArchitecturalTradeoffs to verify utilities tie within 1e-3
  const tieCheck = evaluateArchitecturalTradeoffs(
    [
      { name: 'SQLite WAL Cache', scores: { latency_ms: 3, maintenance_cost: 2, migration_risk: 2, weeks_remaining: 1 } },
      { name: 'Managed Redis', scores: { latency_ms: 2, maintenance_cost: 3, migration_risk: 3, weeks_remaining: 2 } }
    ],
    [
      { name: 'latency_ms', weight: breakEvenEval.pivotAnalysis.breakEvenRawWeight, direction: 'minimize', provenance: 'measured' },
      { name: 'maintenance_cost', weight: 4, direction: 'minimize', provenance: 'measured' },
      { name: 'migration_risk', weight: 2, direction: 'minimize', provenance: 'measured' },
      { name: 'weeks_remaining', weight: 3, direction: 'minimize', provenance: 'measured' }
    ]
  );
  assert.ok(
    Math.abs(tieCheck.utilityRanking[0].utilityScore - tieCheck.utilityRanking[1].utilityScore) < 1e-3,
    'Re-evaluating at breakEvenRawWeight must produce a utility tie between optimal and challenger'
  );
  assert.equal(tieCheck.provenanceSummary.overall, 'measured');
  assert.equal(tieCheck.provenanceSummary.epistemicWarning, null);

  const zeroWeightProb = evaluateProbability([
    { label: 'Excluded Course', weight: 0, risk: 0.0, prior: 0.5, provenance: 'measured' },
    { label: 'Active Course', weight: 1.0, risk: 0.2, prior: 0.5, provenance: 'measured' }
  ]);
  const excludedEntry = zeroWeightProb.evaluations.find(e => e.label === 'Excluded Course');
  assert.equal(excludedEntry.posterior_probability, 0, 'weight: 0 must produce 0 posterior probability rather than falling back to 1.0');
  console.log('  ✔ Passed: Syran strict zero-default validation, provenance summary, and exact break-even sensitivity verified.\n');

  // ==========================================
  // TEST 42: Single Canonical Hook & Plugin Config Sync & Runtime Adapter
  // ==========================================
  console.log('Test 42: Canonical Manifest Sync, Version Propagation & Hook Runtime Adapter...');
  const { syncManifests, validateCanonicalManifest } = requireCjs('../bin/sync-manifests.js');

  const mockMarket = path.join(tempRoot, 'mock-marketplace');
  const mockPluginDir = path.join(mockMarket, 'plugins', 'demo-plugin');
  fs.mkdirSync(path.join(mockPluginDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(mockPluginDir, 'mcp-server'), { recursive: true });
  fs.mkdirSync(path.join(mockMarket, '.claude-plugin'), { recursive: true });

  fs.writeFileSync(path.join(mockPluginDir, 'bin', 'start.js'), 'console.log("ok");\n', 'utf8');
  fs.writeFileSync(path.join(mockPluginDir, 'mcp-server', 'index.js'), 'console.log("mcp");\n', 'utf8');
  fs.writeFileSync(path.join(mockPluginDir, 'package.json'), JSON.stringify({ name: 'demo-plugin', version: '0.0.1' }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(mockPluginDir, 'mcp-server', 'package.json'), JSON.stringify({ name: 'demo-mcp', version: '0.0.1' }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(mockMarket, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'mock', plugins: [] }, null, 2) + '\n', 'utf8');

  // Verify validation catches missing referenced script & invalid platforms
  const invalidErrors = validateCanonicalManifest('demo-plugin', mockPluginDir, {
    name: 'demo-plugin',
    version: '2.5.0',
    hooks: {
      SessionStart: [
        { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/missing.js"', platforms: ['invalid-platform'] }
      ]
    }
  });
  assert.ok(invalidErrors.some(e => e.includes('invalid platforms')), 'Must reject unknown hook platforms');
  assert.ok(invalidErrors.some(e => e.includes('bin/missing.js')), 'Must reject missing ${CLAUDE_PLUGIN_ROOT} hook script');

  // Write valid canonical manifest with timeout and matcher
  fs.writeFileSync(path.join(mockPluginDir, 'plugin.manifest.json'), JSON.stringify({
    name: 'demo-plugin',
    displayName: 'Demo Plugin',
    version: '2.5.0',
    description: 'Demo canonical plugin',
    mcpServers: {
      demo: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/mcp-server/index.js'] }
    },
    hooks: {
      SessionStart: [
        { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/start.js"', timeout: 12, matcher: 'startup' }
      ]
    }
  }, null, 2) + '\n', 'utf8');

  const syncRes = syncManifests({ repoRoot: mockMarket, checkMode: false });
  assert.equal(syncRes.validationErrors.length, 0, 'Valid canonical manifest must have zero validation errors');

  const ccHooksGenerated = JSON.parse(fs.readFileSync(path.join(mockPluginDir, 'hooks', 'hooks.json'), 'utf8'));
  assert.equal(ccHooksGenerated.hooks.SessionStart[0].matcher, 'startup', 'Claude Code hooks must preserve matcher');
  assert.equal(ccHooksGenerated.hooks.SessionStart[0].hooks[0].timeout, 12, 'Claude Code hooks must preserve timeout');

  // Antigravity does not substitute ${CLAUDE_PLUGIN_ROOT} (it runs MCP servers & hooks from the plugin dir),
  // so Antigravity configs must use plugin-relative paths while Claude Code configs keep the variable.
  const agMcpGenerated = JSON.parse(fs.readFileSync(path.join(mockPluginDir, 'mcp_config.json'), 'utf8'));
  const ccMcpGenerated = JSON.parse(fs.readFileSync(path.join(mockPluginDir, '.mcp.json'), 'utf8'));
  const agHooksGenerated = JSON.parse(fs.readFileSync(path.join(mockPluginDir, 'hooks.json'), 'utf8'));
  assert.deepEqual(agMcpGenerated.mcpServers.demo.args, ['./mcp-server/index.js'], 'Antigravity mcp_config.json must use plugin-relative paths');
  assert.deepEqual(ccMcpGenerated.mcpServers.demo.args, ['${CLAUDE_PLUGIN_ROOT}/mcp-server/index.js'], 'Claude Code .mcp.json must keep ${CLAUDE_PLUGIN_ROOT}');
  assert.equal(agHooksGenerated['demo-plugin-session'].SessionStart[0].command, 'node "./bin/start.js"', 'Antigravity hooks.json must use plugin-relative paths');
  for (const pluginId of ['knowledge-capture', 'syran-persona']) {
    for (const agFile of ['mcp_config.json', 'hooks.json']) {
      const content = fs.readFileSync(path.resolve('plugins', pluginId, agFile), 'utf8');
      assert.ok(!content.includes('CLAUDE_PLUGIN_ROOT'), `plugins/${pluginId}/${agFile} must not contain unsubstituted \${CLAUDE_PLUGIN_ROOT}`);
    }
  }

  const pkgSynced = JSON.parse(fs.readFileSync(path.join(mockPluginDir, 'package.json'), 'utf8'));
  const mcpPkgSynced = JSON.parse(fs.readFileSync(path.join(mockPluginDir, 'mcp-server', 'package.json'), 'utf8'));
  assert.equal(pkgSynced.version, '2.5.0', 'Plugin package.json version must sync from plugin.manifest.json');
  assert.equal(mcpPkgSynced.version, '2.5.0', 'MCP server package.json version must sync from plugin.manifest.json');

  const checkAfterSync = syncManifests({ repoRoot: mockMarket, checkMode: true });
  assert.equal(checkAfterSync.driftCount, 0, 'Synchronized mock marketplace must have 0 drift');

  // Verify claude-rules.js uses canonical hook-runtime platform detection (CLAUDE_CODE=1 vs Antigravity)
  const claudeRulesScript = path.resolve('plugins/knowledge-capture/bin/claude-rules.js');
  const ccRulesOut = execFileSync(process.execPath, [claudeRulesScript], {
    env: { ...process.env, CLAUDE_CODE: '1', CLAUDE_PLUGIN_ROOT: '' },
    input: '{}',
    encoding: 'utf8'
  });
  assert.ok(ccRulesOut.includes('Knowledge Capture'), 'CLAUDE_CODE=1 without CLAUDE_PLUGIN_ROOT must still emit rules via hook-runtime');

  const agRulesOut = execFileSync(process.execPath, [claudeRulesScript], {
    env: { ...process.env, CLAUDE_CODE: '', CLAUDE_PLUGIN_ROOT: '' },
    input: JSON.stringify({ conversationId: 'conv-123' }),
    encoding: 'utf8'
  });
  assert.deepEqual(JSON.parse(agRulesOut), { injectSteps: [] }, 'Antigravity hook invocation must return empty injectSteps JSON');
  console.log('  ✔ Passed: Canonical manifest sync, version propagation, validation, and hook-runtime verified.\n');

  // ==========================================
  // TEST 43: Security Hardening (privatePath Traversal, Team Slug Guard, Git Option Injection, Installer CLI Validation)
  // ==========================================
  console.log('Test 43: Security Hardening Across Team Sync, Pull/Setup & Installer CLI...');
  const secWs = path.join(tempRoot, 'sec-hardening-ws');
  fs.mkdirSync(path.join(secWs, '.agents', 'rules', 'memory'), { recursive: true });
  const outsideSecretFile = path.join(tempRoot, 'outside-secret.md');
  fs.writeFileSync(outsideSecretFile, '# DO NOT DELETE\nSensitive outside content.\n', 'utf8');

  assert.throws(
    () => resolveTeamConflict(secWs, { slug: 'nonexistent-rule', resolution: 'adopt_team', privatePath: outsideSecretFile }),
    /Security error: privatePath/,
    'resolveTeamConflict must reject privatePath outside paths.privateDir'
  );
  assert.ok(fs.existsSync(outsideSecretFile), 'Outside file must never be deleted by resolveTeamConflict');

  assert.throws(
    () => removeTeamRepository('../evil-dir', true, secWs),
    /Invalid team repository slug/,
    'removeTeamRepository must reject traversal slugs'
  );

  // Git flag injection guards in setup.js & pull.js
  assert.throws(() => validateSafeGitUrl('--upload-pack=evil'), /Invalid repository URL/, 'validateSafeGitUrl must reject leading "-"');
  assert.equal(pullSingleRepo(path.join(tempRoot, 'pull-evil'), 'Evil', '--upload-pack=evil'), 1, 'pullSingleRepo must fail cleanly on leading "-" URL');
  assert.equal(testRemoteConnectivity('--upload-pack=evil').ok, false, 'testRemoteConnectivity must reject leading "-" URL');

  const fakeHome = path.join(tempRoot, 'fake-home');
  fs.mkdirSync(fakeHome, { recursive: true });
  let setupBadUrlStatus = 0;
  try {
    execFileSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/setup.js'), '--private-url', '--upload-pack=evil', '--no-install'], {
      env: { ...process.env, HOME: fakeHome },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    setupBadUrlStatus = err.status;
  }
  assert.equal(setupBadUrlStatus, 1, 'setup.js CLI must exit with code 1 on leading "-" repository URL');

  // pull.js null/missing settings safety
  const emptyPullStorage = path.join(tempRoot, 'empty-pull-storage');
  fs.mkdirSync(emptyPullStorage, { recursive: true });
  const pullPrivOut = execFileSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/pull.js'), 'private'], {
    cwd: secWs,
    env: { ...process.env, KC_STORAGE_DIR: emptyPullStorage },
    encoding: 'utf8'
  });
  assert.ok(pullPrivOut.includes('Repository URL is not configured'), 'pull.js private must handle empty settings safely');

  // bin/install.js CLI edge cases
  const runInstallerFail = (cliArgs) => {
    try {
      execFileSync(process.execPath, [path.resolve('bin/install.js'), ...cliArgs], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      });
      return { status: 0, stderr: '' };
    } catch (err) {
      return { status: err.status, stderr: err.stderr || '' };
    }
  };
  assert.equal(runInstallerFail(['--scope', 'bogus', '--list']).status, 0); // --list exits before --scope check
  assert.equal(runInstallerFail(['--scope', 'bogus', '--enable', 'knowledge-capture']).status, 1, 'Invalid --scope must exit 1');
  assert.equal(runInstallerFail(['--plugin']).status, 1, '--plugin without value must exit 1');
  assert.equal(runInstallerFail(['--uninstall']).status, 1, '--uninstall without value must exit 1');
  const badUninstall = runInstallerFail(['--uninstall', '../evil']);
  assert.equal(badUninstall.status, 1, '--uninstall with traversal ID must fail cleanly with exit 1');
  assert.ok(!badUninstall.stderr.includes('    at '), 'Invalid --uninstall must print clean error instead of uncaught stack trace');
  console.log('  ✔ Passed: All path containment, git option injection, and CLI validation guards verified.\n');

  // ==========================================
  // TEST 44: Deactivated Team Non-Leakage, Nested Subdirs, YAML Round-Trip, Dirty Vectors & Studio Workspace Switch
  // ==========================================
  console.log('Test 44: Deactivated Team Isolation, Nested Subdir Ops, YAML Escaping, Vector Dirty Check & Studio Switching...');
  const bugFixWs1 = path.join(tempRoot, 'bugfix-ws-1');
  const bugFixWs2 = path.join(tempRoot, 'bugfix-ws-2');
  const bugFixMem1 = path.join(bugFixWs1, '.agents', 'rules', 'memory');
  const bugFixMem2 = path.join(bugFixWs2, '.agents', 'rules', 'memory');
  fs.mkdirSync(path.join(bugFixMem1, 'k8s'), { recursive: true });
  fs.mkdirSync(bugFixMem2, { recursive: true });

  // 1. Nested Team File Counting & Deactivated Team Isolation in LayerProvider
  const activeTeamRes = addTeamRepository('team-visible', '', 'Visible Team', bugFixWs1);
  const hiddenTeamRes = addTeamRepository('team-hidden', '', 'Hidden Team', bugFixWs1);
  fs.mkdirSync(path.join(activeTeamRes.targetDir, 'adr'), { recursive: true });
  fs.writeFileSync(path.join(activeTeamRes.targetDir, 'README.md'), '# Team Readme\n', 'utf8');
  fs.writeFileSync(path.join(activeTeamRes.targetDir, 'adr', 'adr-001.md'), `---
name: adr-001
domain: architecture
type: convention
description: Nested ADR entry in team repository
---
# ADR 001
`, 'utf8');
  fs.writeFileSync(path.join(hiddenTeamRes.targetDir, 'secret-inactive-rule.md'), `---
name: secret-inactive-rule
domain: security
type: convention
description: Must not leak when deactivated
---
# Secret Inactive
`, 'utf8');

  setTeamRepositoryActive('team-hidden', false, bugFixWs1);
  const teamReposList = getTeamRepositories(bugFixWs1);
  const visibleInfo = teamReposList.find(r => r.slug === 'team-visible');
  assert.equal(visibleInfo.entriesCount, 1, 'getTeamRepositories must recursively count nested team markdown files excluding README.md');

  const bugLp = createLayerProvider(bugFixWs1);
  assert.ok(bugLp.findMemoryFile('adr-001', 'all'), 'Active nested team entry must be found');
  assert.equal(bugLp.findMemoryFile('secret-inactive-rule', 'all'), null, 'Deactivated team entry must NEVER leak via LayerProvider fallback');
  assert.equal(bugLp.findMemoryFile('secret-inactive-rule', 'team'), null, 'Deactivated team entry must NEVER leak in team layer lookup');

  // Deactivate all team repos and verify still isolated
  setTeamRepositoryActive('team-visible', false, bugFixWs1);
  const allDeactivatedLp = createLayerProvider(bugFixWs1);
  assert.equal(allDeactivatedLp.findMemoryFile('adr-001', 'all'), null, 'All-deactivated teamRepos must not expose Team files via default fallback');
  assert.equal(allDeactivatedLp.getActiveLayers().some(l => l.key === 'team'), false, 'getActiveLayers must omit default team when teamRepos are all inactive');

  removeTeamRepository('team-visible', true, bugFixWs1);
  removeTeamRepository('team-hidden', true, bugFixWs1);

  // 2. Nested Subdir Delete / Merge / Rename & Invalid Layer Rejection in memory-store.js
  assert.throws(
    () => deleteMemoryEntry(bugFixWs1, { layer: 'team', slug: 'anything' }),
    /Direct deletes are only permitted/,
    'deleteMemoryEntry must reject non-writable layer instead of silently targeting privateDir'
  );
  assert.throws(
    () => mergeMemoryEntries(bugFixWs1, { layer: 'invalid-layer', targetSlug: 't', sourceSlugs: ['s'] }),
    /Direct writes are only permitted/,
    'mergeMemoryEntries must reject invalid layer instead of silently targeting privateDir'
  );

  const nestedDelFile = path.join(bugFixMem1, 'k8s', 'nested-pod-rule.md');
  fs.writeFileSync(nestedDelFile, `---
name: nested-pod-rule
domain: devops
type: convention
description: Nested pod policy
related: [nested-merge-src]
---
# Nested Pod Rule
`, 'utf8');
  const nestedDelRes = deleteMemoryEntry(bugFixWs1, { layer: 'workspace', slug: 'nested-pod-rule' });
  assert.equal(nestedDelRes.success, true, 'deleteMemoryEntry must locate and delete entries inside nested subdirectories');
  assert.equal(fs.existsSync(nestedDelFile), false, 'Nested file must be unlinked from disk');

  const nestedMergeSrc = path.join(bugFixMem1, 'k8s', 'nested-merge-src.md');
  fs.writeFileSync(nestedMergeSrc, `---
name: nested-merge-src
domain: devops
type: convention
description: Nested merge source
---
# Nested Merge Source
`, 'utf8');
  const mergedNested = mergeMemoryEntries(bugFixWs1, {
    layer: 'workspace',
    targetSlug: 'merged-k8s-rule',
    sourceSlugs: ['nested-merge-src'],
    title: 'Merged K8s Rule',
    why: 'Consolidated policy',
    howToApply: 'Apply everywhere'
  });
  assert.equal(mergedNested.success, true);
  assert.equal(fs.existsSync(nestedMergeSrc), false, 'mergeMemoryEntries must remove source entries inside nested subdirectories');

  // 3. YAML Double-Quoted Scalar With Embedded Quotes & Newlines Round-Trip
  const complexScalarDesc = 'Quote "hello" with\nline two: #tag';
  const complexYaml = serializeYamlFrontmatter({
    name: 'yaml-complex-roundtrip',
    domain: 'testing',
    description: complexScalarDesc,
    related: ['ref-alpha', 'ref "quoted"']
  }, '# Complex Body\n');
  const parsedComplexYaml = parseYamlFrontmatter(complexYaml);
  assert.equal(parsedComplexYaml.frontmatter.description, complexScalarDesc, 'Double-quoted YAML scalar with quotes & newlines must round-trip losslessly');
  assert.deepEqual(parsedComplexYaml.frontmatter.related, ['ref-alpha', 'ref "quoted"'], 'Double-quoted YAML array items with quotes must round-trip cleanly');

  // 4. isIndexDirty Must Detect Vectorless Rows Created by syncSqliteMetadataSync (getKnowledgeGraphData)
  fs.writeFileSync(path.join(bugFixMem2, 'vector-canary.md'), `---
name: vector-canary
domain: platform
type: platform-fact
description: Canary for checking trigger_vector presence in isIndexDirty
verified: 2026-04-01
---
# Vector Canary
Ensures vector indexing runs after metadata-only graph sync.
`, 'utf8');
  // Calling getKnowledgeGraphData triggers syncSqliteMetadataSync (writes rows with trigger_vector = NULL)
  getKnowledgeGraphData(bugFixWs2);
  assert.equal(isIndexDirty(bugFixWs2), true, 'isIndexDirty must return true when indexed rows lack embedding vectors');
  await syncSqliteIndex(bugFixWs2);
  assert.equal(isIndexDirty(bugFixWs2), false, 'isIndexDirty must return false once syncSqliteIndex computes vectors');

  // 5. renderVisualMemoryStudio Must Rebind Server When Workspace Changes
  const studioWs1 = await renderVisualMemoryStudio(bugFixWs1, {
    mode: 'browser',
    autoOpen: false,
    port: 4311,
    artifactDir: path.join(tempRoot, 'artifacts'),
    fileName: 'studio-ws1.html'
  });
  assert.equal(studioWs1.workspace, path.resolve(bugFixWs1));
  const health1 = await (await fetch(`${studioWs1.serverUrl}/api/health`)).json();
  assert.equal(health1.workspace, path.resolve(bugFixWs1));

  const studioWs2 = await renderVisualMemoryStudio(bugFixWs2, {
    mode: 'browser',
    autoOpen: false,
    port: 4311,
    artifactDir: path.join(tempRoot, 'artifacts'),
    fileName: 'studio-ws2.html'
  });
  assert.equal(studioWs2.workspace, path.resolve(bugFixWs2));
  const health2 = await (await fetch(`${studioWs2.serverUrl}/api/health`)).json();
  assert.equal(health2.workspace, path.resolve(bugFixWs2), 'renderVisualMemoryStudio must restart/rebind HTTP server when workspaceRoot changes');
  await stopStudioService();
  console.log('  ✔ Passed: Deactivated team isolation, nested subdir ops, YAML round-trip, dirty-vector detection & studio switching verified.\n');

  // ==========================================
  // TEST 45: Sentinel Subdir Captures, Path Traversal Guard, & Complete Deactivated-Team Isolation
  // ==========================================
  console.log('Test 45: Sentinel Subdir Captures, Slug Traversal Guard & All-Surface Deactivated-Team Isolation...');
  const isoWs = path.join(tempRoot, 'iso-audit-ws');
  const isoMemNested = path.join(isoWs, '.agents', 'rules', 'memory', 'k8s');
  fs.mkdirSync(isoMemNested, { recursive: true });
  fs.writeFileSync(path.join(isoMemNested, 'nested-recent-capture.md'), `---
name: nested-recent-capture
domain: devops
type: convention
description: Recently captured rule stored in nested subdirectory
verified: 2026-11-12
---
# Nested Recent Capture
Stored inside a nested domain subdirectory.
`, 'utf8');

  const sentinelNested = getWorkspaceSessionSnapshot(isoWs);
  assert.ok(sentinelNested.recent_memory_captures >= 1, 'getWorkspaceSessionSnapshot must count recent captures inside nested subdirectories');

  // deriveTeamRepoSlug & addTeamRepository slug guards
  assert.equal(deriveTeamRepoSlug('https://example.com/@@@/!!!'), 'team-repo', 'deriveTeamRepoSlug must never return empty string on punctuation-only URLs');
  assert.throws(() => addTeamRepository('---', '', 'Bad Slug', isoWs), /Team repository slug is required/, 'addTeamRepository must reject punctuation-only slugs');

  // Craft malicious traversal slug in settings.json directly
  const evilSettingsPath = path.join(process.env.KC_STORAGE_DIR, 'settings.json');
  const prevSettingsRaw = fs.existsSync(evilSettingsPath) ? fs.readFileSync(evilSettingsPath, 'utf8') : null;
  fs.writeFileSync(evilSettingsPath, JSON.stringify({
    privateRepoUrl: '',
    teamRepoUrl: '',
    teamRepos: [{ slug: '../../evil-escape', name: 'Evil', url: '', active: true }]
  }, null, 2), 'utf8');
  const safePaths = resolveStoragePaths(isoWs);
  assert.equal(safePaths.activeTeamDirs.length, 0, 'resolveStoragePaths must skip unsafe traversal team slugs');
  assert.equal(getTeamRepositories(isoWs).length, 0, 'getTeamRepositories must skip unsafe traversal team slugs');
  if (prevSettingsRaw !== null) fs.writeFileSync(evilSettingsPath, prevSettingsRaw, 'utf8');
  else fs.unlinkSync(evilSettingsPath);

  // Setup a team repo with both active search index and private conflict, then deactivate it
  const hiddenAuditTeam = addTeamRepository('audit-hidden-team', '', 'Hidden Audit Team', isoWs);
  const hiddenRulePath = path.join(hiddenAuditTeam.targetDir, 'secret-deactivated-rule.md');
  fs.writeFileSync(hiddenRulePath, `---
name: secret-deactivated-rule
domain: security
type: convention
description: Secret deactivated team rule that must never leak after deactivation
verified: 2026-11-01
---
# Secret Deactivated Rule
Only exists in hidden team repo.
`, 'utf8');
  saveMemoryEntry(isoWs, {
    layer: 'private',
    slug: 'secret-deactivated-rule',
    domain: 'security',
    description: 'Diverged private copy',
    body: '# Private override'
  });
  await syncSqliteIndex(isoWs);

  setTeamRepositoryActive('audit-hidden-team', false, isoWs);
  // Remove local workspace/private files for an empty active set search check
  fs.rmSync(path.join(isoWs, '.agents', 'rules', 'memory'), { recursive: true, force: true });
  fs.mkdirSync(path.join(isoWs, '.agents', 'rules', 'memory'), { recursive: true });
  deleteMemoryEntry(isoWs, { layer: 'private', slug: 'secret-deactivated-rule' });
  // Re-add private rule ONLY to test auditTeamConflicts stays silent when team repo is inactive
  saveMemoryEntry(isoWs, {
    layer: 'private',
    slug: 'secret-deactivated-rule',
    domain: 'security',
    description: 'Diverged private copy',
    body: '# Private override'
  });

  const statsDeactivated = getLayerStatistics(isoWs);
  assert.equal(statsDeactivated.counts.team, 0, 'getLayerStatistics must report 0 team files when all configured teamRepos are inactive');
  assert.equal(statsDeactivated.syncStatus.teamGit.isGit, false, 'getLayerStatistics must not leak root teamDir git status when teamRepos are inactive');

  const conflictsDeactivated = auditTeamConflicts(isoWs);
  assert.equal(conflictsDeactivated.conflictsCount, 0, 'auditTeamConflicts must not scan deactivated team repos via root teamDir fallback');

  const syncDeactivated = syncMemoryLayer(isoWs, { layer: 'team' });
  assert.equal(syncDeactivated.team.status, 'no-active-team-repos', 'syncMemoryLayer must not fall back to root teamDir when all teamRepos are inactive');

  const adrTmpDir = path.join(isoWs, 'docs');
  fs.mkdirSync(adrTmpDir, { recursive: true });
  const adrTmpFile = path.join(adrTmpDir, 'adr-test.md');
  fs.writeFileSync(adrTmpFile, '# ADR 999: Test Decision\nUse strict boundaries.\n', 'utf8');
  assert.throws(
    () => ingestTeamAdr(isoWs, adrTmpFile, { targetLayer: 'team' }),
    /No active team repositories/,
    'ingestTeamAdr must reject targetLayer="team" when all configured teamRepos are inactive'
  );

  // Re-activate temporarily to test unknown slug rejection
  setTeamRepositoryActive('audit-hidden-team', true, isoWs);
  assert.throws(
    () => ingestTeamAdr(isoWs, adrTmpFile, { targetLayer: 'team/does-not-exist' }),
    /was not found in settings or is not active/,
    'ingestTeamAdr must throw for nonexistent or inactive team/<slug> instead of falling back to root teamDir'
  );

  // Deactivate again and remove private file so activeKeySet is empty, then search SQLite directly
  setTeamRepositoryActive('audit-hidden-team', false, isoWs);
  deleteMemoryEntry(isoWs, { layer: 'private', slug: 'secret-deactivated-rule' });
  const leakedSearch = await searchMemoriesHybrid(isoWs, 'secret deactivated team rule', { sync: false });
  assert.equal(leakedSearch.some(r => r.slug === 'secret-deactivated-rule'), false, 'searchMemoriesHybrid must never return deactivated/deleted rows even with sync:false');

  removeTeamRepository('audit-hidden-team', true, isoWs);
  console.log('  ✔ Passed: Nested sentinel captures, slug traversal guards, and complete deactivated-team isolation verified.\n');

  // ==========================================
  // TEST 46: Mixed-Case Slugs, In-Place FTS Rename Cleanup, & Setup KC_STORAGE_DIR Honor
  // ==========================================
  console.log('Test 46: Mixed-Case Graph/Content/Rewire Resolution, Indexer Rename Cleanup & Setup Storage Honor...');
  const caseWs = path.join(tempRoot, 'mixed-case-ws');
  const caseMemDir = path.join(caseWs, '.agents', 'rules', 'memory');
  fs.mkdirSync(caseMemDir, { recursive: true });

  fs.writeFileSync(path.join(caseMemDir, 'MixedCaseTarget.md'), `---
name: MixedCaseTarget
domain: testing
type: convention
description: Mixed case memory target
verified: 2026-11-12
---
# Mixed Case Target
Target body.
`, 'utf8');

  fs.writeFileSync(path.join(caseMemDir, 'MixedCaseReferrer.md'), `---
name: MixedCaseReferrer
domain: testing
type: convention
description: References mixed case target using lowercase
verified: 2026-11-12
related:
  - mixedcasetarget
---
# Mixed Case Referrer
Referrer body.
`, 'utf8');

  const mixedContent = getMemoryContent(caseWs, 'all', 'mixedcasetarget');
  assert.ok(mixedContent.backlinks.some(b => b.slug === 'MixedCaseReferrer'), 'getMemoryContent must resolve mixed-case backlinks case-insensitively');
  const mixedRefContent = getMemoryContent(caseWs, 'all', 'MixedCaseReferrer');
  assert.equal(mixedRefContent.relatedMemories[0]?.resolved, true, 'getMemoryContent must resolve mixed-case related targets via lowercase activeIndex');

  await syncSqliteIndex(caseWs);
  const mixedGraph = getKnowledgeGraphData(caseWs);
  assert.equal(mixedGraph.links.length, 1, 'getKnowledgeGraphData must match mixed-case link endpoints case-insensitively instead of classifying them as brokenLinks');
  assert.equal(mixedGraph.brokenLinks.length, 0);
  const mixedNeighbors = getMemoryGraphNeighbors(caseWs, 'mixedcasetarget');
  assert.equal(mixedNeighbors.incoming.length, 1, 'getMemoryGraphNeighbors(depth=1) must resolve mixed-case slugs case-insensitively');

  // Case-insensitive rewire & cleanDanglingReferences
  const rewiredCase = rewireMemoryReferences(caseWs, 'mixedcasetarget', 'RenamedCaseTarget');
  assert.equal(rewiredCase, 1, 'rewireMemoryReferences must match related references case-insensitively');
  const cleanedCase = cleanDanglingReferences(caseWs, 'renamedcasetarget');
  assert.equal(cleanedCase, 1, 'cleanDanglingReferences must remove dangling references case-insensitively');

  // applyMemoryPatch guards empty source/target and array overrides removal
  fs.writeFileSync(path.join(caseMemDir, 'PatchOverrideSource.md'), `---
name: PatchOverrideSource
domain: testing
type: convention
description: Tests array overrides patch removal
verified: 2026-11-12
overrides:
  - MixedCaseTarget
  - OtherRule
---
# Patch Override Source
`, 'utf8');
  const patchRes = applyMemoryPatch(caseWs, {
    added_links: [{ source: 'PatchOverrideSource', target: '   ', type: 'related' }],
    removed_links: [{ source: 'PatchOverrideSource', target: 'mixedcasetarget', type: 'overrides' }]
  });
  assert.equal(patchRes.linksAdded, 0, 'applyMemoryPatch must ignore empty target links');
  assert.equal(patchRes.linksRemoved, 1, 'applyMemoryPatch must remove specific override from array overrides');
  const patchedRaw = parseYamlFrontmatter(fs.readFileSync(path.join(caseMemDir, 'PatchOverrideSource.md'), 'utf8'));
  assert.deepEqual(patchedRaw.frontmatter.overrides, ['OtherRule'], 'Remaining override must be preserved cleanly');

  // Indexer in-place frontmatter name: rename must purge orphan FTS5/graph rows
  const renameFilePath = path.join(caseMemDir, 'inplace-rename.md');
  fs.writeFileSync(renameFilePath, `---
name: unique-before-rename-token
domain: testing
type: convention
description: Entry before in-place frontmatter rename
verified: 2026-11-12
---
# Before Rename
Body before rename.
`, 'utf8');
  await syncSqliteIndex(caseWs);

  fs.writeFileSync(renameFilePath, `---
name: unique-after-rename-token
domain: testing
type: convention
description: Entry after in-place frontmatter rename
verified: 2026-11-12
---
# After Rename
Body after rename.
`, 'utf8');
  // Advance mtime by 1s to guarantee change detection on coarse filesystems
  const futureTime = new Date(Date.now() + 2000);
  fs.utimesSync(renameFilePath, futureTime, futureTime);
  await syncSqliteIndex(caseWs);

  const orphanSearch = await searchMemoriesHybrid(caseWs, 'unique-before-rename-token');
  assert.equal(orphanSearch.some(r => r.slug === 'unique-before-rename-token'), false, 'Indexer must delete orphan FTS5 rows when frontmatter name changes in place');

  // setup.js must honor KC_STORAGE_DIR
  const customSetupStorage = path.join(tempRoot, 'setup-custom-storage');
  const prevKcDir = process.env.KC_STORAGE_DIR;
  process.env.KC_STORAGE_DIR = customSetupStorage;
  const setupRes = setupEnvironment({ embeddingEngine: 'heuristic', installDependencies: false, silent: true });
  process.env.KC_STORAGE_DIR = prevKcDir;
  assert.equal(path.resolve(setupRes.baseDir), path.resolve(customSetupStorage), 'setupEnvironment must honor KC_STORAGE_DIR');
  assert.ok(fs.existsSync(path.join(customSetupStorage, 'settings.json')), 'setupEnvironment must write settings.json inside KC_STORAGE_DIR');
  console.log('  ✔ Passed: Mixed-case graph/rewire, indexer FTS orphan cleanup & setup storage honor verified.\n');

  // ==========================================
  // TEST 47: Studio Hardening, LayerProvider Guards & Legacy teamRepoUrl Resolution
  // ==========================================
  console.log('Test 47: Studio Hardening, LayerProvider Directory/Default Guards & Legacy teamRepoUrl Resolution...');

  // 1. studio.js parseCliArgs missing value guard
  assert.throws(
    () => parseCliArgs(['--workspace']),
    /Missing path for --workspace/,
    'parseCliArgs must reject missing --workspace argument cleanly'
  );
  assert.throws(
    () => parseCliArgs(['--port']),
    /Missing value for --port/,
    'parseCliArgs must reject missing --port argument cleanly'
  );

  // 2. studio.js malformed URL must return HTTP 400 without crashing server, and index must set Cache-Control: no-store
  const studioGuardInstance = await startStudioServer({
    workspaceRoot: caseWs,
    port: 0,
    host: '127.0.0.1',
    autoOpen: false,
    strictPort: true
  });
  try {
    const indexRes = await fetch(`${studioGuardInstance.url}/`);
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get('cache-control'), 'no-store', 'Studio HTML response must disable caching');

    const badUrlStatus = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: studioGuardInstance.port,
        path: 'http://[::1',
        method: 'GET'
      }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(badUrlStatus, 400, 'Malformed request URL must return HTTP 400 without crashing server');
  } finally {
    await studioGuardInstance.close();
  }

  // 3. layer-provider.js must ignore subdirectories ending with .md and not leak root teamDir for 'default'
  const dirTrapMemDir = path.join(caseWs, '.agents', 'rules', 'memory', 'dir-trap.md');
  fs.mkdirSync(dirTrapMemDir, { recursive: true });
  const trapLp = createLayerProvider(caseWs);
  assert.equal(trapLp.findMemoryFile('dir-trap', 'workspace'), null, 'findMemoryFile must not match a directory ending with .md');

  const multiTeamStorage = path.join(tempRoot, 'multi-team-guard-storage');
  const prevStorageForMulti = process.env.KC_STORAGE_DIR;
  process.env.KC_STORAGE_DIR = multiTeamStorage;
  try {
    addTeamRepository({ slug: 'platform-core', url: '', name: 'Platform Core', active: true }, caseWs);
    const activeLp = createLayerProvider(caseWs);
    assert.equal(
      activeLp.resolveTeamRepoDir('default'),
      null,
      'resolveTeamRepoDir("default") must return null when explicit teamRepos entries are active'
    );
  } finally {
    process.env.KC_STORAGE_DIR = prevStorageForMulti;
  }

  // 4. Legacy teamRepoUrl in settings.json must resolve to <storage>/team (unless <storage>/team/default exists)
  const legacyStorage = path.join(tempRoot, 'legacy-team-url-storage');
  const legacyTeamDir = path.join(legacyStorage, 'team');
  fs.mkdirSync(legacyTeamDir, { recursive: true });
  fs.writeFileSync(path.join(legacyStorage, 'settings.json'), JSON.stringify({
    privateRepoUrl: '',
    teamRepoUrl: 'https://github.com/acme/shared-memory.git',
    embeddingEngine: 'heuristic',
    teamRepos: []
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(legacyTeamDir, 'legacy-team-rule.md'), `---
name: legacy-team-rule
domain: general
type: convention
description: Legacy flat team directory rule
verified: 2026-11-12
---
# Legacy Team Rule
Enforce standard conventions.
`, 'utf8');

  const prevStorageForLegacy = process.env.KC_STORAGE_DIR;
  process.env.KC_STORAGE_DIR = legacyStorage;
  try {
    const legacyPaths = resolveStoragePaths(caseWs);
    assert.equal(
      path.resolve(legacyPaths.activeTeamDirs[0].dir),
      path.resolve(legacyTeamDir),
      'Legacy teamRepoUrl must resolve to root teamDir when team/default does not exist'
    );
    const legacyStats = getLayerStatistics(caseWs);
    assert.equal(legacyStats.counts.team, 1, 'Legacy flat team rule must be discovered by getLayerStatistics');
    const legacyRepos = getTeamRepositories(caseWs);
    assert.equal(legacyRepos[0]?.entriesCount, 1, 'getTeamRepositories must count entries in legacy root teamDir');
  } finally {
    process.env.KC_STORAGE_DIR = prevStorageForLegacy;
  }

  console.log('  ✔ Passed: Studio HTTP/CLI guards, LayerProvider directory/default isolation & legacy teamRepoUrl resolution verified.\n');

  // ==========================================
  // TEST 48: Slug Normalization, Installer --update Error Exit & homedir Fallback
  // ==========================================
  console.log('Test 48: Slug Normalization, Installer --update Validation & homedir Fallback...');

  // 1. archeology-scanner returns structured commit signal records for long and symbol-only subjects
  const archRepo = path.join(tempRoot, 'arch-slug-repo');
  fs.mkdirSync(archRepo, { recursive: true });
  execFileSync('git', ['init'], { cwd: archRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: archRepo, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: archRepo, stdio: 'ignore' });
  fs.writeFileSync(path.join(archRepo, 'a.txt'), '1\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: archRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'fix: prevent very long container crash loop backoff - edge'], { cwd: archRepo, stdio: 'ignore' });
  fs.writeFileSync(path.join(archRepo, 'b.txt'), '2\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: archRepo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'fix: 🚀'], { cwd: archRepo, stdio: 'ignore' });

  const archRes = mineGitHistoryMemories(archRepo, { maxCommits: 10 });
  assert.equal(archRes.status, 'SUCCESS');
  assert.equal(archRes.commits.length, 2, 'Both fix commits must be returned as structured commit records');
  assert.ok(archRes.commits.every(c => c.shortHash.length === 8 && c.matchedSignals.includes('bug_fix')));

  // 3. bin/install.js --update nonexistent plugin exits non-zero, and homedir fallback works without HOME/USERPROFILE
  const installCliPath = path.resolve(process.cwd(), 'bin', 'install.js');
  const unknownUpdateRun = spawnSync(process.execPath, [installCliPath, '--update', 'non-existent-plugin-xyz'], {
    encoding: 'utf8'
  });
  assert.notEqual(unknownUpdateRun.status, 0, '--update with unknown plugin ID must exit non-zero');
  assert.match(unknownUpdateRun.stderr, /Unknown plugin/, '--update unknown plugin must print error message');

  const noHomeEnv = { ...process.env };
  delete noHomeEnv.HOME;
  delete noHomeEnv.USERPROFILE;
  const statusNoHomeRun = spawnSync(process.execPath, [installCliPath, '--status-json'], {
    env: noHomeEnv,
    encoding: 'utf8'
  });
  assert.equal(statusNoHomeRun.status, 0, 'install.js must resolve os.homedir() cleanly even when HOME and USERPROFILE are unset');

  console.log('  ✔ Passed: Slug trimming, CLI --update error exit & os.homedir() fallback verified.\n');

  // ==========================================
  // TEST 49: Team Legacy Removal, setup.js CLI Validation, Memory Store & YAML Parser
  // ==========================================
  console.log('Test 49: Legacy Team Removal, setup.js CLI Parsing, Memory Store & YAML Edge Cases...');
  {
    // 1. Removing legacy 'default' team repo must clear settings.teamRepoUrl (no resurrection)
    const teamCleanupStorage = path.join(tempRoot, 'team-cleanup-storage');
    const teamCleanupDir = path.join(teamCleanupStorage, 'team');
    fs.mkdirSync(teamCleanupDir, { recursive: true });
    fs.writeFileSync(path.join(teamCleanupStorage, 'settings.json'), JSON.stringify({
      privateRepoUrl: 'https://github.com/acme/priv.git',
      teamRepoUrl: 'https://github.com/acme/legacy-team.git',
      embeddingEngine: 'heuristic',
      teamRepos: []
    }, null, 2), 'utf8');
    fs.writeFileSync(path.join(teamCleanupDir, 'legacy-note.md'), '---\nname: legacy-note\n---\n# Note\n', 'utf8');

    const prevStorageCleanup = process.env.KC_STORAGE_DIR;
    process.env.KC_STORAGE_DIR = teamCleanupStorage;
    try {
      const setupCliPath = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'bin', 'setup.js');

      // Verify setup.js fails on missing value for value-taking flag
      const missingValRun = spawnSync(process.execPath, [setupCliPath, '--private-url'], {
        env: { ...process.env, KC_STORAGE_DIR: teamCleanupStorage },
        encoding: 'utf8'
      });
      assert.notEqual(missingValRun.status, 0, 'setup.js must exit non-zero when flag value is missing');
      assert.match(missingValRun.stderr, /Missing value for flag/, 'setup.js must explain missing flag value');

      // Verify setup.js accepts explicit empty string "" to clear privateRepoUrl
      const clearPrivRun = spawnSync(process.execPath, [setupCliPath, '--private-url', ''], {
        env: { ...process.env, KC_STORAGE_DIR: teamCleanupStorage },
        encoding: 'utf8'
      });
      assert.equal(clearPrivRun.status, 0, `setup.js --private-url "" should succeed: ${clearPrivRun.stderr}`);
      const afterClearPriv = JSON.parse(fs.readFileSync(path.join(teamCleanupStorage, 'settings.json'), 'utf8'));
      assert.equal(afterClearPriv.privateRepoUrl, '', '--private-url "" must clear privateRepoUrl');

      // Verify removeTeamRepository('default', true) clears teamRepoUrl and cleans legacy root md
      const remRes = removeTeamRepository(caseWs, { slug: 'default', deleteFiles: true });
      assert.equal(remRes.removed, true);
      const afterRemSettings = JSON.parse(fs.readFileSync(path.join(teamCleanupStorage, 'settings.json'), 'utf8'));
      assert.equal(afterRemSettings.teamRepoUrl, '', 'removeTeamRepository("default") must clear legacy teamRepoUrl');
      assert.equal(getTeamRepositories(caseWs).length, 0, 'Legacy default repo must not resurrect after removal');
      assert.equal(fs.existsSync(path.join(teamCleanupDir, 'legacy-note.md')), false, 'deleteFiles must remove legacy root .md');
    } finally {
      process.env.KC_STORAGE_DIR = prevStorageCleanup;
    }

    // 2. Memory store: syncMemoryLayer(null), applyMemoryPatch description/trigger sync, case-insensitive rename guard
    const syncNullRes = syncMemoryLayer(caseWs, { layer: null });
    assert.equal(syncNullRes.private.attempted, true, 'syncMemoryLayer({ layer: null }) must safely default to all');

    const patchTarget = saveMemoryEntry(caseWs, {
      layer: 'workspace',
      slug: 'patch-trigger-sync',
      title: 'Patch Trigger Sync',
      description: 'Initial trigger description',
      why: 'Test trigger sync',
      howToApply: 'Keep updated'
    });
    const patchTriggerRes = applyMemoryPatch(caseWs, {
      modified_nodes: [{ slug: 'patch-trigger-sync', description: 'Updated trigger description' }]
    });
    assert.equal(patchTriggerRes.nodesUpdated, 1);
    const reParsedPatched = parseYamlFrontmatter(fs.readFileSync(patchTarget.path, 'utf8'));
    assert.equal(reParsedPatched.frontmatter.description, 'Updated trigger description');
    assert.equal(reParsedPatched.frontmatter.trigger, 'Updated trigger description', 'trigger must reflect updated description');

    const renameWs = path.join(tempRoot, 'rename-guard-ws');
    const renameMemDir = path.join(renameWs, '.agents', 'rules', 'memory');
    fs.mkdirSync(renameMemDir, { recursive: true });
    const newCasePath = path.join(renameMemDir, 'case-rule.md');
    const oldCaseAlias = path.join(renameMemDir, 'Case-Rule.md');
    fs.writeFileSync(newCasePath, '---\nname: Case-Rule\ndescription: Case test\n---\n# Old\n', 'utf8');
    let canTestAlias = true;
    try {
      fs.symlinkSync(newCasePath, oldCaseAlias);
    } catch (err) {
      if (err.code === 'EPERM') {
        canTestAlias = false;
      } else if (err.code !== 'EEXIST') {
        throw err;
      }
    }
    if (canTestAlias) {
      saveMemoryEntry(renameWs, {
        layer: 'workspace',
        slug: 'case-rule',
        oldSlug: 'Case-Rule',
        title: 'Case Rule',
        description: 'Updated case test',
        why: 'Verify inode check',
        howToApply: 'Preserve file'
      });
      assert.equal(fs.existsSync(newCasePath), true, 'Target file must remain intact when oldSlug shares same inode');
    }

    // 3. YAML parser: quoted commas in inline arrays and nested submap block scalars
    const quotedYaml = parseYamlFrontmatter(`---
name: yaml-edge
related: ["alpha, beta", 'gamma, delta', epsilon]
meta:
  notes: |
    key-like: value-inside-literal
    - dash-item-inside-literal
---
# Body
`);
    assert.deepEqual(quotedYaml.frontmatter.related, ['alpha, beta', 'gamma, delta', 'epsilon']);
    assert.equal(
      quotedYaml.frontmatter.meta.notes,
      'key-like: value-inside-literal\n- dash-item-inside-literal',
      'Nested block scalar lines with colons or dashes must remain part of the scalar'
    );
  }

  console.log('  ✔ Passed: Legacy removal, setup CLI validation, memory-store & YAML edge cases verified.\n');

  // ==========================================
  // TEST 50: Drift Precedence, Bootstrap/Sentinel Slugs, Telemetry, ONNX Env & Studio/Syran/Sync Guards
  // ==========================================
  console.log('Test 50: Drift Precedence, Bootstrap/Sentinel Slugs, Telemetry, ONNX & Studio/Syran/Sync...');
  {
    // 1. drift-detector: workspace vs private contradiction remediation & invalid verified date
    const driftEdgeWs = path.join(tempRoot, 'drift-edge-ws');
    const driftEdgeStorage = path.join(tempRoot, 'drift-edge-storage');
    fs.mkdirSync(path.join(driftEdgeWs, '.agents', 'rules', 'memory'), { recursive: true });
    fs.mkdirSync(path.join(driftEdgeStorage, 'private'), { recursive: true });
    const prevDriftStorage = process.env.KC_STORAGE_DIR;
    process.env.KC_STORAGE_DIR = driftEdgeStorage;
    try {
      saveMemoryEntry(driftEdgeWs, {
        layer: 'workspace',
        slug: 'ws-pkg-mgr',
        domain: 'tooling',
        type: 'convention',
        description: 'When installing JavaScript dependencies in the repository',
        why: 'Workspace uses npm',
        howToApply: 'Always run npm install for packages.',
        verified: '2026-11-12'
      });
      saveMemoryEntry(driftEdgeWs, {
        layer: 'private',
        slug: 'priv-pkg-mgr',
        domain: 'tooling',
        type: 'convention',
        description: 'When installing JavaScript dependencies in the repository',
        why: 'Private preference uses pnpm',
        howToApply: 'Never use npm; always use pnpm install for packages.',
        verified: 'not-a-valid-date'
      });
      const driftEdgeRes = detectContradictionsAndDrift(driftEdgeWs);
      const pkgOverlap = driftEdgeRes.overlapping_pairs.find(c => c.slug_a === 'ws-pkg-mgr' || c.slug_b === 'ws-pkg-mgr');
      assert.ok(pkgOverlap, 'Should surface overlapping workspace vs private pair for host-agent review');
      const invalidVerDrift = driftEdgeRes.drifts.find(d => d.slug === 'priv-pkg-mgr' && d.type === 'invalid_verification');
      assert.ok(invalidVerDrift, 'Invalid verified timestamp must emit invalid_verification drift');
    } finally {
      process.env.KC_STORAGE_DIR = prevDriftStorage;
    }

    // 2. bootstrap-scanner: invalid targetLayer throws; symbol-only ADR filename is inventoried cleanly
    const symAdrDir = path.join(driftEdgeWs, 'docs', 'adr');
    fs.mkdirSync(symAdrDir, { recursive: true });
    const symAdrFile = path.join(symAdrDir, '!!!.md');
    fs.writeFileSync(symAdrFile, '# Decision\nContent.\n', 'utf8');
    assert.throws(() => ingestTeamAdr(driftEdgeWs, symAdrFile, { targetLayer: 'bogus-layer' }), /Invalid targetLayer/);
    const bootRes = bootstrapRepoMemories(driftEdgeWs);
    const symBoot = bootRes.discoveredArtifacts.find(c => c.path.endsWith('!!!.md'));
    assert.equal(symBoot?.heading, 'Decision', 'Symbol-only ADR file must be inventoried with extracted heading');

    // 3. session-sentinel: modified file with spaces/dots/uppercase is reported cleanly
    const modSentinelWs = path.join(tempRoot, 'mod-sentinel-ws');
    fs.mkdirSync(path.join(modSentinelWs, 'src'), { recursive: true });
    execFileSync('git', ['init'], { cwd: modSentinelWs, stdio: 'ignore' });
    fs.writeFileSync(path.join(modSentinelWs, 'src', 'My Module.v2.js'), 'export const x = 1;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: modSentinelWs, stdio: 'ignore' });
    const modSnap = getWorkspaceSessionSnapshot(modSentinelWs);
    assert.equal(modSnap.has_uncommitted_changes, true);
    assert.ok(modSnap.modified_files.some(f => f.file.includes('My Module.v2.js')));

    // 4. telemetry: null details and non-string stderr must not throw
    recordTelemetryEvent('ws-pkg-mgr', 'test_pass', null);
    const corrRes = correlateTestExecutionEfficacy(driftEdgeWs, {
      command: 'npm test',
      exitCode: 1,
      slugs: ['ws-pkg-mgr'],
      stderr: 12345
    });
    assert.equal(corrRes.correlated, true);

    // 5. onnx-provider: case-insensitive KC_EMBEDDING_ENGINE
    const prevOnnxEnv = process.env.KC_EMBEDDING_ENGINE;
    process.env.KC_EMBEDDING_ENGINE = '  ONNX  ';
    try {
      const onnxCfg = getActiveEmbeddingConfig();
      assert.equal(onnxCfg.engine, 'onnx');
      assert.equal(onnxCfg.dimensions, 384);
    } finally {
      if (prevOnnxEnv === undefined) delete process.env.KC_EMBEDDING_ENGINE;
      else process.env.KC_EMBEDDING_ENGINE = prevOnnxEnv;
    }

    // 6. studio.js ephemeral port 0 + studio-launcher workspace isolation + link description filter
    const ephemeralStudio = await startStudioServer({
      workspaceRoot: driftEdgeWs,
      port: 0,
      host: '127.0.0.1',
      autoOpen: false,
      strictPort: true
    });
    try {
      assert.ok(ephemeralStudio.port > 0 && ephemeralStudio.port !== 4242, `port: 0 must bind ephemeral OS port, got ${ephemeralStudio.port}`);
      const healthRes = await fetch(`${ephemeralStudio.url}/api/health`);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.port, ephemeralStudio.port, '/api/health must report actual ephemeral bound port');
    } finally {
      await ephemeralStudio.close();
    }

    const wsA = path.join(tempRoot, 'studio-ws-a');
    const wsB = path.join(tempRoot, 'studio-ws-b');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    const browserA = await renderVisualMemoryStudio(wsA, {
      mode: 'browser',
      port: 0,
      autoOpen: false,
      artifactDir: path.join(tempRoot, 'artifacts-a')
    });
    assert.equal(browserA.serverStarted, true);
    const inChatB = await renderVisualMemoryStudio(wsB, {
      mode: 'in_chat',
      artifactDir: path.join(tempRoot, 'artifacts-b')
    });
    const htmlB = fs.readFileSync(inChatB.artifactPath, 'utf8');
    assert.equal(htmlB.includes(browserA.serverUrl), false, 'in_chat mode for Workspace B must not embed Workspace A serverUrl');
    assert.match(htmlB, /sDesc\.toLowerCase\(\)\.includes\(q\)/, 'filterGraph linkElements must match node description text');
    await stopStudioService();

    // 7. syran-persona MCP server must handle array arguments gracefully
    const syranMcpPath = path.resolve(process.cwd(), 'plugins', 'syran-persona', 'mcp-server', 'index.js');
    const syranArrayRes = spawnSync(process.execPath, [syranMcpPath], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'syran_get_status', arguments: ['bad'] } }) + '\n',
      encoding: 'utf8'
    });
    assert.equal(syranArrayRes.status, 0);
    const syranParsed = JSON.parse(syranArrayRes.stdout.trim().split('\n')[0]);
    assert.ok(syranParsed.result, 'syran-persona MCP server must respond cleanly when arguments is an array');

    // 8. bin/sync-manifests.js --check passes with 0 drift
    const syncCheckRun = spawnSync(process.execPath, [path.resolve(process.cwd(), 'bin', 'sync-manifests.js'), '--check'], {
      encoding: 'utf8'
    });
    assert.equal(syncCheckRun.status, 0, `sync-manifests --check should exit 0: ${syncCheckRun.stderr}`);
  }

  console.log('  ✔ Passed: All round regressions, isolation, validation, and manifest checks verified.\n');

  // ==========================================
  // TEST 51: Final Round Hardening (MiniD3, Studio Auto, Indexer Mtime, Team/YAML/Scanners/Drift, CLI & Syran)
  // ==========================================
  console.log('Test 51: Final Round Hardening Across UI, DB, Scanners, CLIs, Syran & Installer...');
  {
    const vm = await import('node:vm');
    const { searchMemoriesFileBasedFallback } = await import('../plugins/knowledge-capture/mcp-server/retrieval/hybrid-search.js');

    // 1. MiniD3 merge() & repeating data() update + studio-launcher mode: 'auto' + dirty graph telemetry fallback
    const studioWs51 = path.join(tempRoot, 'studio-51-ws');
    fs.mkdirSync(path.join(studioWs51, '.agents', 'rules', 'memory'), { recursive: true });
    saveMemoryEntry(studioWs51, {
      layer: 'workspace',
      slug: 'alpha-studio-rule',
      domain: 'architecture',
      description: 'Alpha rule for studio test',
      why: 'Test studio graph',
      howToApply: 'Keep graph clean'
    });
    saveMemoryEntry(studioWs51, {
      layer: 'workspace',
      slug: 'beta-studio-rule',
      domain: 'architecture',
      description: 'Beta rule related to alpha',
      why: 'Test links',
      howToApply: 'Link properly',
      related: ['alpha-studio-rule']
    });

    await syncSqliteIndex(studioWs51);
    recordMemoryEfficacy('alpha-studio-rule', 'test_pass');

    // Dirty disk state: modify rule file so isIndexDirty === true
    const alphaFile = path.join(studioWs51, '.agents', 'rules', 'memory', 'alpha-studio-rule.md');
    fs.writeFileSync(alphaFile, fs.readFileSync(alphaFile, 'utf8') + '\nUpdated disk line.\n', 'utf8');
    const dirtyMtime = new Date(Date.now() + 5000);
    fs.utimesSync(alphaFile, dirtyMtime, dirtyMtime);
    assert.equal(isIndexDirty(studioWs51), true);

    const dirtyGraph = getKnowledgeGraphData(studioWs51);
    const alphaNode = dirtyGraph.nodes.find(n => n.slug === 'alpha-studio-rule');
    assert.ok(alphaNode, 'alpha-studio-rule node must exist in dirty fallback graph');
    assert.ok(alphaNode.test_pass_count >= 1, 'Dirty graph fallback must preserve SQLite telemetry test_pass_count');

    const autoStudio = await renderVisualMemoryStudio(studioWs51, {
      mode: 'auto',
      artifactDir: path.join(tempRoot, 'artifacts-auto-51')
    });
    assert.equal(autoStudio.compact, true, "mode: 'auto' in offline Antigravity must render compact UI");
    const autoHtml = fs.readFileSync(autoStudio.artifactPath, 'utf8');

    // Execute inlined vendored D3 bundle from generated HTML to verify offline exports & forceSimulation
    const vendorScriptMatch51 = autoHtml.match(/<script>([\s\S]*?window\.__KC_VENDOR_D3__[\s\S]*?)<\/script>/);
    assert.ok(vendorScriptMatch51, 'Generated HTML must inline vendored D3 studio bundle');
    const vmCtx = { window: {}, document: {}, setTimeout, clearTimeout, setInterval, clearInterval, performance };
    vmCtx.globalThis = vmCtx;
    vm.runInNewContext(vendorScriptMatch51[1], vmCtx);
    assert.equal(vmCtx.window.__KC_VENDOR_D3__, true, 'Vendored D3 bundle must flag __KC_VENDOR_D3__');
    for (const fnName of ['select', 'zoom', 'drag', 'forceSimulation', 'forceLink', 'forceManyBody', 'forceCenter', 'forceCollide']) {
      assert.equal(typeof vmCtx.window.d3?.[fnName], 'function', `Vendored D3 bundle must export d3.${fnName}`);
    }
    const simNodes51 = [{ id: 'a' }, { id: 'b' }];
    const simLinks51 = [{ source: 'a', target: 'b' }];
    const sim51 = vmCtx.window.d3.forceSimulation(simNodes51)
      .force('link', vmCtx.window.d3.forceLink(simLinks51).id(d => d.id).distance(100))
      .force('charge', vmCtx.window.d3.forceManyBody().strength(-280))
      .force('center', vmCtx.window.d3.forceCenter(400, 300))
      .force('collision', vmCtx.window.d3.forceCollide().radius(25))
      .stop();
    sim51.tick(5);
    assert.equal(typeof simNodes51[0].x, 'number', 'Vendored d3.forceSimulation must compute node coordinates');
    assert.equal(simLinks51[0].source, simNodes51[0], 'Vendored d3.forceLink must resolve string endpoints to node objects');

    // 2. indexer mtime invalidation, hybrid-search fallback full body & telemetry fallback slug
    await syncSqliteIndex(studioWs51); // resync clean index
    const fallbackFull = await searchMemoriesFileBasedFallback(studioWs51, 'Alpha rule studio', { format: 'full', limit: 5 });
    assert.ok(fallbackFull.some(r => r.slug === 'alpha-studio-rule' && typeof r.content === 'string' && r.content.includes('Updated disk line')));

    const fbTele = recordMemoryEfficacy('unindexed-slug', 'test_pass');
    assert.equal(fbTele.slug, 'unindexed-slug', 'recordMemoryEfficacy fallback must include canonical slug');

    // 3. yaml-parser sibling key after nested block scalar + memory-store pre-validation/overrides/promo
    const nestedYaml51 = parseYamlFrontmatter(`---
name: nested-sibling-51
meta:
  notes: |
    first-line
    second-line
  author: syran
---
# Body
`);
    assert.equal(nestedYaml51.frontmatter.meta.notes, 'first-line\nsecond-line');
    assert.equal(nestedYaml51.frontmatter.meta.author, 'syran', 'Sibling key after nested block scalar must be parsed');

    assert.throws(
      () => mergeMemoryEntries(studioWs51, {
        layer: 'workspace',
        targetSlug: 'should-not-exist-51',
        sourceSlugs: ['alpha-studio-rule', '../evil-traversal'],
        title: 'Should Not Exist',
        description: 'Invalid merge',
        why: 'Traversal source',
        howToApply: 'Fail early'
      }),
      /Invalid source slug/i
    );
    assert.equal(
      fs.existsSync(path.join(studioWs51, '.agents', 'rules', 'memory', 'should-not-exist-51.md')),
      false,
      'Failed mergeMemoryEntries must not write partial merged file before validating all sources'
    );

    saveMemoryEntry(studioWs51, {
      layer: 'workspace',
      slug: 'multi-override-target',
      domain: 'architecture',
      description: 'Target with existing override',
      why: 'Test append overrides',
      howToApply: 'Keep prior overrides',
      overrides: ['old-rule-a']
    });
    applyMemoryPatch(studioWs51, {
      added_links: [{ source: 'multi-override-target', target: 'old-rule-b', type: 'overrides' }]
    });
    const patchedMulti = getMemoryContent(studioWs51, 'workspace', 'multi-override-target').content;
    assert.ok(
      patchedMulti.includes('old-rule-a') && patchedMulti.includes('old-rule-b'),
      'applyMemoryPatch overrides link must append rather than overwrite existing overrides'
    );

    // 4. team-sync positional args & stale trigger strip on merge_both
    assert.throws(() => addTeamRepository(studioWs51, {}), /required|url/i);
    assert.throws(() => setTeamRepositoryActive(studioWs51), /required|slug/i);
    assert.throws(() => removeTeamRepository(studioWs51), /required|slug/i);

    const mergePaths51 = resolveStoragePaths(studioWs51);
    fs.mkdirSync(mergePaths51.privateDir, { recursive: true });
    fs.mkdirSync(mergePaths51.teamDir, { recursive: true });
    const privMergeFile = path.join(mergePaths51.privateDir, 'shared-rule.md');
    const teamMergeFile = path.join(mergePaths51.teamDir, 'shared-rule.md');
    fs.writeFileSync(privMergeFile, '---\nname: shared-rule\ndescription: Old desc\ntrigger: Stale trigger\nslug: stale-slug\n---\n# Private Body\nPriv details.\n', 'utf8');
    fs.writeFileSync(teamMergeFile, '---\nname: shared-rule\ndescription: Team desc\n---\n# Team Body\nTeam details.\n', 'utf8');
    const mergeBothRes = resolveTeamConflict(studioWs51, {
      slug: 'shared-rule',
      resolution: 'merge_both',
      privatePath: privMergeFile,
      teamPath: teamMergeFile,
      mergedContent: '---\ndescription: Merged desc\n---\n# Merged Body\nMerged details.\n'
    });
    assert.equal(mergeBothRes.action, 'merged_both_versions');
    const mergedFm = parseYamlFrontmatter(fs.readFileSync(privMergeFile, 'utf8')).frontmatter;
    assert.equal(mergedFm.description, 'Merged desc');
    assert.equal(mergedFm.trigger, 'Merged desc', 'merge_both must strip stale trigger rather than preserving it');
    assert.equal(mergedFm.slug, 'shared-rule', 'merge_both must strip stale slug rather than preserving it');
    fs.rmSync(privMergeFile, { force: true });
    fs.rmSync(teamMergeFile, { force: true });

    // 5. archeology-scanner delimiter & word boundaries + bootstrap-scanner gitlab fallback + dream threshold + drift false positives
    const arch51Repo = path.join(tempRoot, 'arch-51-repo');
    fs.mkdirSync(arch51Repo, { recursive: true });
    execFileSync('git', ['init'], { cwd: arch51Repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: arch51Repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: arch51Repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(arch51Repo, 'notes.txt'), 'line 1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: arch51Repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'fix: explicit feedback on json gotcha', '-m', 'COMMIT: fake body header that should not split record'], {
      cwd: arch51Repo,
      stdio: 'ignore'
    });
    const arch51Res = mineGitHistoryMemories(arch51Repo, { maxCommits: 5 });
    assert.equal(arch51Res.commits.length, 1, 'Commit body containing COMMIT: must not split commit record');
    assert.ok(arch51Res.commits[0].body.includes('COMMIT: fake body header'));

    const gitlabWs51 = path.join(tempRoot, 'gitlab-ws-51');
    fs.mkdirSync(path.join(gitlabWs51, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(gitlabWs51, '.gitlab-ci.yml'), 'stages:\n  - test\n', 'utf8');
    const bootGitlab = bootstrapRepoMemories(gitlabWs51);
    assert.ok(bootGitlab.discoveredArtifacts.some(c => c.path === '.gitlab-ci.yml' && c.category === 'ci-cd'), 'GitLab CI must be discovered even when .github/workflows/ exists but is empty');

    const dream51Ws = path.join(tempRoot, 'dream-51-ws');
    fs.mkdirSync(path.join(dream51Ws, '.agents', 'rules', 'memory'), { recursive: true });
    saveMemoryEntry(dream51Ws, { layer: 'workspace', slug: 'dream-rule-1', domain: 'k8s', description: 'Configure pod probes', why: 'Health', howToApply: 'Add readinessProbe' });
    saveMemoryEntry(dream51Ws, { layer: 'workspace', slug: 'dream-rule-2', domain: 'k8s', description: 'Configure ingress TLS', why: 'Security', howToApply: 'Enable cert-manager' });
    const strictDream = await dreamMemoryConsolidation(dream51Ws, { threshold: 0.99 });
    assert.equal(strictDream.clusters.length, 0, 'High explicit threshold (0.99) must not force unrelated rules into clusters');

    const drift51Ws = path.join(tempRoot, 'drift-51-ws');
    fs.mkdirSync(path.join(drift51Ws, '.agents', 'rules', 'memory'), { recursive: true });
    fs.writeFileSync(path.join(drift51Ws, 'package.json'), JSON.stringify({
      name: 'drift-51',
      engines: { node: '>=18.0.0' },
      dependencies: { npm: '10.0.0' }
    }), 'utf8');
    saveMemoryEntry(drift51Ws, {
      layer: 'workspace',
      slug: 'sentence-contra-rule-a',
      domain: 'tooling',
      description: 'When installing JavaScript dependencies in the repository',
      why: 'Verify sentence boundaries',
      howToApply: 'Never use npm. Always use npm install for packages.'
    });
    saveMemoryEntry(drift51Ws, {
      layer: 'workspace',
      slug: 'sentence-contra-rule-b',
      domain: 'tooling',
      description: 'When installing JavaScript dependencies in the repository',
      why: 'Conflicting package manager',
      howToApply: 'Always use pnpm install for packages.'
    });
    saveMemoryEntry(drift51Ws, {
      layer: 'workspace',
      slug: 'k8s-node-and-url-rule',
      domain: 'infra',
      description: 'Cluster docs',
      why: 'No false Node version or config file drift',
      howToApply: 'See https://npm.im/pkg and ~/webpack.config.js. Restart Kubernetes node 1 before Do not use Node 14 upgrades.'
    });
    const drift51Res = detectContradictionsAndDrift(drift51Ws);
    assert.ok(
      drift51Res.overlapping_pairs.some(c =>
        (c.slug_a === 'sentence-contra-rule-a' && c.slug_b === 'sentence-contra-rule-b') ||
        (c.slug_a === 'sentence-contra-rule-b' && c.slug_b === 'sentence-contra-rule-a')
      ),
      'Identical-trigger rules must be surfaced in overlapping_pairs for host-agent contradiction review'
    );
    assert.equal(
      drift51Res.drifts.some(d => d.slug === 'k8s-node-and-url-rule'),
      false,
      'URLs, home ~/ paths, Kubernetes node N, and negated Node version must not trigger false drift'
    );

    // 6. setup.js legacy teamRepoUrl preservation, pull.js private extra arg, studio.js CLI port 0
    const setupStorage51 = path.join(tempRoot, 'setup-51-storage');
    fs.mkdirSync(setupStorage51, { recursive: true });
    fs.writeFileSync(path.join(setupStorage51, 'settings.json'), JSON.stringify({
      teamRepoUrl: 'https://example.com/legacy-team.git',
      teamRepos: []
    }), 'utf8');
    const prevStorage51 = process.env.KC_STORAGE_DIR;
    process.env.KC_STORAGE_DIR = setupStorage51;
    try {
      const setup51Res = setupEnvironment({
        teamRepoSlug: 'platform',
        teamRepoUrl: 'https://example.com/platform-team.git',
        installDependencies: false,
        silent: true
      });
      assert.ok(setup51Res.settings.teamRepos.some(r => r.slug === 'default' && r._legacyRoot === true && r.url === 'https://example.com/legacy-team.git'),
        'setupEnvironment must preserve legacy teamRepoUrl when adding named team repo');
      assert.ok(setup51Res.settings.teamRepos.some(r => r.slug === 'platform'), 'Named team repo must also be registered');
    } finally {
      process.env.KC_STORAGE_DIR = prevStorage51;
    }

    const setupCli51 = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'bin', 'setup.js');
    const setupUnknownRun = spawnSync(process.execPath, [setupCli51, '--bogus-flag'], {
      env: { ...process.env, KC_STORAGE_DIR: setupStorage51 },
      encoding: 'utf8'
    });
    assert.notEqual(setupUnknownRun.status, 0, 'setup.js must reject unknown CLI flags');

    const pullCli51 = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'bin', 'pull.js');
    const pullPrivRun = spawnSync(process.execPath, [pullCli51, 'private', 'extra-arg'], {
      env: { ...process.env, KC_STORAGE_DIR: setupStorage51 },
      encoding: 'utf8'
    });
    assert.equal(pullPrivRun.status, 0);
    assert.equal(pullPrivRun.stdout.includes('Team Memory'), false, 'pull.js private <extra> must not pull team repositories');

    const parsedStudioArgs = parseCliArgs(['--port=0', `--workspace=${studioWs51}`]);
    assert.equal(parsedStudioArgs.port, 0, 'studio CLI must allow --port=0');
    assert.equal(parsedStudioArgs.workspace, path.resolve(studioWs51));
    assert.throws(() => parseCliArgs(['--port', 'not-a-number']), /Invalid port number/);

    // 7. syran edge cases & MCP isError propagation
    assert.equal(evaluateProbability([null]).status, 'error', 'evaluateProbability([null]) must return structured error');
    const badProbInputs = evaluateProbability([{ label: 'H1' }, { label: 'H2' }]);
    assert.equal(badProbInputs.status, 'error', 'Missing weight/risk/prior/provenance must return structured error');
    assert.equal(evaluateArchitecturalTradeoffs([{ name: 'A', scores: { c: 1 } }, null], [{ name: 'c', weight: 1, direction: 'maximize', provenance: 'measured' }]).status, 'error');
    const infWeightRes = evaluateArchitecturalTradeoffs(
      [{ name: 'A', scores: { c: 1 } }, { name: 'B', scores: { c: 2 } }],
      [{ name: 'c', weight: Infinity, direction: 'maximize', provenance: 'measured' }]
    );
    assert.equal(infWeightRes.status, 'error', 'Infinity weight must return structured error instead of silent fallback');

    const syranMcp51 = path.resolve(process.cwd(), 'plugins', 'syran-persona', 'mcp-server', 'index.js');
    const syranErrRun = spawnSync(process.execPath, [syranMcp51], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'syran_evaluate_probability', arguments: { hypotheses: [] } } }) + '\n',
      encoding: 'utf8'
    });
    const syranErrJson = JSON.parse(syranErrRun.stdout.trim().split('\n')[0]);
    assert.equal(syranErrJson.result.isError, true, 'syran MCP server must set isError: true on error payloads');

    // 8. sync-manifests null author / invalid hooks & dual-scope plugin uninstall
    const badMarket = path.join(tempRoot, 'bad-manifest-market');
    const badPluginDir = path.join(badMarket, 'plugins', 'bad-p');
    fs.mkdirSync(badPluginDir, { recursive: true });
    fs.writeFileSync(path.join(badPluginDir, 'plugin.manifest.json'), JSON.stringify({
      name: 'bad-p',
      version: '1.0.0',
      author: null,
      hooks: { SessionStart: 'not-an-array' }
    }), 'utf8');
    const badSyncRes = syncManifests({ repoRoot: badMarket, checkMode: false });
    assert.ok(badSyncRes.validationErrors.length > 0, 'Invalid hooks type must report validation error instead of crashing');

    const { installPlugin, uninstallPlugin, isPluginEnabled } = requireCjs('../bin/plugin-manager.js');
    const pmHome51 = path.join(tempRoot, 'pm-home-51');
    const pmWs51 = path.join(tempRoot, 'pm-ws-51');
    fs.mkdirSync(pmHome51, { recursive: true });
    fs.mkdirSync(pmWs51, { recursive: true });
    installPlugin('syran-persona', process.cwd(), 'workspace', pmWs51, pmHome51);
    installPlugin('syran-persona', process.cwd(), 'global', pmWs51, pmHome51);
    uninstallPlugin('syran-persona', 'workspace', pmWs51, pmHome51);
    assert.equal(isPluginEnabled('syran-persona', pmHome51), true, 'Uninstalling workspace copy must keep plugin enabled when global copy remains');
  }

  console.log('  ✔ Passed: Final round hardening across UI, DB, scanners, CLIs, Syran & installer verified.\n');

  // ==========================================
  // TEST 52: Audit Bug Fixes Regression Suite (11 Issues)
  // ==========================================
  console.log('Test 52: Audit Regression Suite (Team Read-Only, Scoped Telemetry, Vector Cache, Studio Auth, Scanners, Syran)...');
  {
    const { getDatabase, resetDatabaseInstance, getDbPath } = await import('../plugins/knowledge-capture/mcp-server/db/connection.js');
    const vm = await import('node:vm');

    // 52.1 Hook character budget (< 9,500 chars)
    const kcAgentsMd = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'rules', 'AGENTS.md'), 'utf8');
    const syranAgentsMd = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'syran-persona', 'rules', 'AGENTS.md'), 'utf8');
    assert.ok(kcAgentsMd.length < 9500, `knowledge-capture AGENTS.md must stay under 9500 chars (got ${kcAgentsMd.length})`);
    assert.ok(syranAgentsMd.length < 9500, `syran-persona AGENTS.md must stay under 9500 chars (got ${syranAgentsMd.length})`);

    // 52.2 Team layer read-only enforcement in applyMemoryPatch & Studio HTML
    const roWs = path.join(tempRoot, 'ro-team-ws');
    fs.mkdirSync(path.join(roWs, '.agents', 'rules', 'memory'), { recursive: true });
    const roTeamRepo = addTeamRepository('ro-org', 'https://github.com/org/ro-org.git', 'RO Org', roWs);
    saveMemoryEntry(roWs, {
      layer: 'workspace',
      slug: 'local-ws-rule',
      domain: 'Backend',
      type: 'personal-preference',
      description: 'Local rule checking normalization and safe linking',
      why: 'Normalize type & domain',
      howToApply: 'Keep types canonical.'
    });
    const savedLocal = getMemoryContent(roWs, 'workspace', 'local-ws-rule');
    assert.equal(parseYamlFrontmatter(savedLocal.content).frontmatter.type, 'preference', 'saveMemoryEntry must normalize personal-preference to preference');
    assert.equal(parseYamlFrontmatter(savedLocal.content).frontmatter.domain, 'backend', 'saveMemoryEntry must lowercase domain');

    const teamRulePath = path.join(roTeamRepo.dir, 'team-immutable-rule.md');
    const originalTeamContent = '---\nname: team-immutable-rule\ndomain: security\ntype: convention\ndescription: Immutable shared rule\nverified: 2026-01-01\n---\n# Team Immutable Rule\nShared convention.\n';
    fs.writeFileSync(teamRulePath, originalTeamContent, 'utf8');

    const teamModRes = applyMemoryPatch(roWs, {
      modified_nodes: [{ slug: 'team-immutable-rule', domain: 'hacked', description: 'Tampered' }],
      added_links: [{ source: 'team-immutable-rule', target: 'local-ws-rule', type: 'related' }]
    });
    assert.equal(teamModRes.ok, false, 'applyMemoryPatch must reject modifications to team layer nodes');
    assert.ok(teamModRes.errors.length >= 2, 'applyMemoryPatch must report errors for both team node edit and outgoing team link');
    assert.equal(fs.readFileSync(teamRulePath, 'utf8'), originalTeamContent, 'Team markdown file must remain untouched on disk');

    // Linking from workspace -> team target must still succeed
    const wsToTeamLink = applyMemoryPatch(roWs, {
      added_links: [{ source: 'local-ws-rule', target: 'team-immutable-rule', type: 'related' }]
    });
    assert.equal(wsToTeamLink.ok, true, 'Linking workspace node -> team target must remain allowed');

    // Schema normalization & Studio UI read-only/general cleanup
    const studioHtml52 = generateKnowledgeGraphHtml(roWs);
    assert.ok(studioHtml52.includes('ins-readonly-banner'), 'Studio HTML must include Team read-only banner');
    assert.ok(studioHtml52.includes('isReadOnlyTeam'), 'Studio HTML must disable controls for Team nodes');
    assert.equal(studioHtml52.includes('<option value="general">general</option>'), false, 'Studio HTML must not offer legacy general option in type selector');

    const captureSkill = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'skills', 'kc-capture', 'SKILL.md'), 'utf8');
    const consolidateSkill = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'skills', 'kc-consolidate', 'SKILL.md'), 'utf8');
    const bootstrapSkill = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'skills', 'kc-bootstrap', 'SKILL.md'), 'utf8');
    const promoteSkill = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'skills', 'kc-promote', 'SKILL.md'), 'utf8');
    assert.equal(/`gotcha`/.test(captureSkill), false, 'kc-capture must not reference stale `gotcha` type');
    assert.equal(/user-invocable:\s*true/.test(captureSkill), true, 'kc-capture must be user-invocable');
    assert.equal(/disable-slash-command:\s*true/.test(captureSkill), false, 'kc-capture must not disable slash command invocation');
    for (const retiredSkill of ['kc-elicit', 'kc-dream', 'kc-drift', 'kc-archeology']) {
      assert.equal(
        fs.existsSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'skills', retiredSkill)),
        false,
        `legacy ${retiredSkill} skill directory must be removed`
      );
    }
    assert.ok(consolidateSkill.includes('detect_contradictions_and_drift'), 'kc-consolidate must invoke detect_contradictions_and_drift');
    assert.ok(consolidateSkill.includes('dream_memory_consolidation'), 'kc-consolidate must invoke dream_memory_consolidation');
    assert.ok(consolidateSkill.includes('always_load'), 'kc-consolidate must pass always_load in merge/save instructions');
    assert.ok(bootstrapSkill.includes('bootstrap_workspace_memories'), 'kc-bootstrap must invoke bootstrap_workspace_memories');
    assert.ok(bootstrapSkill.includes('mine_git_history_memories'), 'kc-bootstrap must invoke mine_git_history_memories');
    assert.ok(promoteSkill.includes('teamSlug'), 'kc-promote must document teamSlug targeting');

    // 52.3 Workspace-partitioned telemetry & schema v3 migration
    const repoA = path.join(tempRoot, 'tele-repo-a');
    const repoB = path.join(tempRoot, 'tele-repo-b');
    fs.mkdirSync(path.join(repoA, '.agents', 'rules', 'memory'), { recursive: true });
    fs.mkdirSync(path.join(repoB, '.agents', 'rules', 'memory'), { recursive: true });
    saveMemoryEntry(repoA, { layer: 'workspace', slug: 'shared-tele-slug', domain: 'api', description: 'Shared slug in Repo A', why: 'A', howToApply: 'Rule A' });
    saveMemoryEntry(repoB, { layer: 'workspace', slug: 'shared-tele-slug', domain: 'api', description: 'Shared slug in Repo B', why: 'B', howToApply: 'Rule B' });
    await syncSqliteIndex(repoA, { engine: 'heuristic' });
    await syncSqliteIndex(repoB, { engine: 'heuristic' });

    recordMemoryEfficacy('shared-tele-slug', 'test_fail', { workspaceRoot: repoA, layer: 'workspace', message: 'Failed in Repo A only' });
    recordMemoryEfficacy('shared-tele-slug', 'test_fail', { workspaceRoot: repoA, layer: 'workspace', message: 'Failed twice in Repo A' });
    const searchA = await searchMemoriesHybrid(repoA, 'Shared slug', { sync: false, limit: 20 });
    const searchB = await searchMemoriesHybrid(repoB, 'Shared slug', { sync: false, limit: 20 });
    const hitA = searchA.find(r => r.slug === 'shared-tele-slug');
    const hitB = searchB.find(r => r.slug === 'shared-tele-slug');
    const nodeA = getKnowledgeGraphData(repoA).nodes.find(n => n.slug === 'shared-tele-slug');
    const nodeB = getKnowledgeGraphData(repoB).nodes.find(n => n.slug === 'shared-tele-slug');
    assert.ok(hitA && hitA.efficacyStatus === 'verified' && hitA.efficacyScore < 1.0, `Repo A test failures must reduce Repo A efficacyScore (got ${hitA?.efficacyScore})`);
    assert.equal(hitB?.efficacyStatus, 'unverified', 'Repo A test failures must NOT contaminate Repo B efficacyStatus');
    assert.equal(hitB?.efficacyScore, null, 'Repo B untested entry must remain null efficacyScore');
    assert.equal(nodeB?.efficacy_score, 1.0, 'Repo A test failures must NOT contaminate Repo B graph efficacy_score');
    assert.ok(nodeA && nodeA.efficacy_score < 1.0, 'Repo A graph node must reflect Repo A efficacy degradation');

    // Verify clean sync: false & isIndexDirty without N+1 re-parses
    assert.equal(isIndexDirty(repoA), false, 'Synced Repo A must report isIndexDirty === false');
    assert.equal(isIndexDirty(repoB), false, 'Synced Repo B must report isIndexDirty === false');

    // Verify legacy v2 telemetry(slug PRIMARY KEY) migration to schema v3
    const legacyDbStorage = path.join(tempRoot, 'legacy-v2-storage');
    fs.mkdirSync(legacyDbStorage, { recursive: true });
    const savedStorageEnv52 = process.env.KC_STORAGE_DIR;
    process.env.KC_STORAGE_DIR = legacyDbStorage;
    resetDatabaseInstance();
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const legacyDb = new DatabaseSync(getDbPath());
      legacyDb.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, val TEXT);
        INSERT INTO meta (key, val) VALUES ('schema_version', '2');
        CREATE TABLE memories (workspace_id TEXT NOT NULL, layer TEXT NOT NULL, team_slug TEXT NOT NULL DEFAULT '', path TEXT NOT NULL, slug TEXT NOT NULL, domain TEXT, type TEXT, verified TEXT, trigger TEXT, mtime INTEGER, trigger_vector BLOB, content_vector BLOB, entity_vector BLOB, PRIMARY KEY (workspace_id, layer, team_slug, path));
        CREATE TABLE telemetry (slug TEXT PRIMARY KEY, recalled_count INTEGER DEFAULT 0, applied_count INTEGER DEFAULT 0, test_pass_count INTEGER DEFAULT 0, test_fail_count INTEGER DEFAULT 0, efficacy_score REAL DEFAULT 1.0, last_recalled TEXT, last_applied TEXT, last_feedback TEXT);
        INSERT INTO telemetry (slug, recalled_count, test_fail_count, efficacy_score) VALUES ('legacy-rule', 4, 1, 0.75);
      `);
      legacyDb.close();
      const migratedDb = getDatabase();
      const verRow = migratedDb.prepare("SELECT val FROM meta WHERE key = 'schema_version'").get();
      assert.equal(verRow.val, '3', 'Legacy telemetry DB must upgrade to schema_version 3');
      const migratedTele = migratedDb.prepare("SELECT workspace_id, recalled_count, efficacy_score FROM telemetry WHERE slug = 'legacy-rule'").get();
      assert.equal(migratedTele.workspace_id, 'global', 'Legacy telemetry row must migrate into workspace_id = global');
      assert.equal(migratedTele.recalled_count, 4, 'Legacy telemetry recalled_count must be preserved');
    } finally {
      resetDatabaseInstance();
      process.env.KC_STORAGE_DIR = savedStorageEnv52;
      resetDatabaseInstance();
    }

    // 52.4 Dimension-partitioned memory_vectors cache & ONNX stable dimensions
    const activeCfg52 = getActiveEmbeddingConfig();
    assert.ok(activeCfg52.dimensions === 384 || activeCfg52.dimensions === 128);
    const db52 = getDatabase();
    const vecRows52 = db52.prepare('SELECT DISTINCT dimensions FROM memory_vectors').all();
    assert.ok(vecRows52.length >= 1, 'memory_vectors table must cache per-dimension embeddings');
    const aVecBefore = db52.prepare('SELECT COUNT(*) AS c FROM memories WHERE workspace_id = ? AND trigger_vector IS NOT NULL').get(normalizeWorkspaceId(repoA)).c;
    assert.ok(aVecBefore >= 1, 'Repo A vectors must be stored in SQLite');

    // 52.5 Studio auth: missing X-Studio-Token without Origin must return 403 + MiniD3 zoom/drag math
    const authStudio = await startStudioServer(roWs, { port: 0, autoOpen: false });
    try {
      const noTokenNoOrigin = await fetch(`${authStudio.url}/api/patch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modified_nodes: [] })
      });
      assert.equal(noTokenNoOrigin.status, 403, 'POST /api/patch without X-Studio-Token and without Origin must return 403');
    } finally {
      await authStudio.close();
    }

    // Verify vendored D3 bundle is inlined offline with zero external CDN dependencies
    assert.ok(studioHtml52.includes('window.__KC_VENDOR_D3__'), 'Vendored D3 bundle must be inlined in Studio HTML');
    assert.equal(/<script\s+[^>]*src=/i.test(studioHtml52), false, 'Studio HTML must not reference external CDN scripts');

    // 52.6 Syran explicit uniform & asymmetric priors (strict zero-default rejection on omitted priors)
    const missingPriorSyran = evaluateProbability([
      { label: 'Hyp A', weight: 0.6, risk: 0.2, provenance: 'estimated' },
      { label: 'Hyp B', weight: 0.6, risk: 0.2, provenance: 'estimated' }
    ]);
    assert.equal(missingPriorSyran.status, 'error', 'Omitted priors must return error instead of silent uniform fallback');

    const uniformSyran = evaluateProbability([
      { label: 'Hyp A', weight: 0.6, risk: 0.2, prior: 1 / 3, provenance: 'estimated' },
      { label: 'Hyp B', weight: 0.6, risk: 0.2, prior: 1 / 3, provenance: 'estimated' },
      { label: 'Hyp C', weight: 0.6, risk: 0.2, prior: 1 / 3, provenance: 'estimated' }
    ]);
    assert.equal(uniformSyran.evaluations[0].probability, '33.33%', '3 hypotheses with explicit 1/3 priors must evaluate to 33.33% each');
    assert.equal(uniformSyran.evaluations[1].probability, '33.33%');
    assert.equal(uniformSyran.evaluations[2].probability, '33.33%');

    const mixedSyran = evaluateProbability([
      { label: 'Known', prior: 0.6, weight: 0.5, risk: 0.1, provenance: 'measured' },
      { label: 'Unknown 1', prior: 0.2, weight: 0.5, risk: 0.3, provenance: 'estimated' },
      { label: 'Unknown 2', prior: 0.2, weight: 0.5, risk: 0.3, provenance: 'estimated' }
    ]);
    const u1 = mixedSyran.evaluations.find(h => h.label === 'Unknown 1');
    const u2 = mixedSyran.evaluations.find(h => h.label === 'Unknown 2');
    assert.equal(u1.posterior_probability, 0.2, 'Explicit 0.2 priors with equal weights must yield 0.2 posterior');
    assert.equal(u2.posterior_probability, 0.2);
    assert.equal(mixedSyran.provenance_summary.overall, 'mixed');

    // 52.7 MCP schema enum + JSON-RPC error response
    const kcMcp52 = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'mcp-server', 'index.js');
    const mcpRun52 = spawnSync(process.execPath, [kcMcp52], {
      input: [
        '{bad json',
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'unknown/method' })
      ].join('\n') + '\n',
      env: { ...process.env, KC_STORAGE_DIR: process.env.KC_STORAGE_DIR },
      encoding: 'utf8'
    });
    const mcpLines52 = mcpRun52.stdout.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(mcpLines52[0].error.code, -32700, 'Malformed JSON-RPC input must return -32700');
    const mergeToolDef = mcpLines52[1].result.tools.find(t => t.name === 'merge_memory_entries');
    assert.ok(mergeToolDef.inputSchema.properties.type.enum.includes('preference'), 'merge_memory_entries enum must contain preference');
    assert.equal(mergeToolDef.inputSchema.properties.type.enum.includes('personal-preference'), false, 'merge_memory_entries enum must not contain personal-preference');
    assert.equal(mcpLines52[2].error.code, -32601, 'Unknown JSON-RPC method must return -32601');

    // 52.8 Archeology priority scoring + session sentinel directives/errors + bootstrap + nvmrc drift
    const arch52Repo = path.join(tempRoot, 'arch-52-repo');
    fs.mkdirSync(arch52Repo, { recursive: true });
    execFileSync('git', ['init'], { cwd: arch52Repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: arch52Repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: arch52Repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(arch52Repo, 'app.js'), '0\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: arch52Repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'revert: roll back broken deploy script after oom deadlock'], { cwd: arch52Repo, stdio: 'ignore' });
    for (let i = 1; i <= 12; i++) {
      fs.writeFileSync(path.join(arch52Repo, 'app.js'), `${i}\n`, 'utf8');
      execFileSync('git', ['add', '.'], { cwd: arch52Repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', `fix: minor tweak ${i}`], { cwd: arch52Repo, stdio: 'ignore' });
    }
    const arch52Res = mineGitHistoryMemories(arch52Repo, { maxCommits: 20, limit: 5 });
    assert.ok(arch52Res.commits.some(c => c.subject.includes('revert: roll back broken deploy')),
      'Archeology scanner must surface older high-signal revert commit ahead of routine fix commits');

    const sentinel52Ws = path.join(tempRoot, 'sentinel-52-ws');
    fs.mkdirSync(path.join(sentinel52Ws, '.agents', 'rules', 'memory'), { recursive: true });
    const sentinel52Res = getWorkspaceSessionSnapshot(sentinel52Ws);
    assert.equal(sentinel52Res.has_uncommitted_changes, false);
    assert.equal(sentinel52Res.elicitation_prompt_recommended, false);

    const boot52Ws = path.join(tempRoot, 'boot-52-ws');
    fs.mkdirSync(path.join(boot52Ws, '.agents', 'rules', 'memory'), { recursive: true });
    fs.writeFileSync(path.join(boot52Ws, 'go.mod'), 'module example.com/app\ngo 1.22\n', 'utf8');
    fs.writeFileSync(path.join(boot52Ws, 'tsconfig.json'), '{ "compilerOptions": { "strict": true } }\n', 'utf8');
    fs.writeFileSync(path.join(boot52Ws, 'eslint.config.mjs'), 'export default [];\n', 'utf8');
    fs.writeFileSync(path.join(boot52Ws, '.nvmrc'), 'v20.11.0\n', 'utf8');
    const boot52 = bootstrapRepoMemories(boot52Ws);
    assert.ok(boot52.discoveredArtifacts.some(c => c.path === 'go.mod'), 'Bootstrap scanner must inventory go.mod');
    assert.ok(boot52.discoveredArtifacts.some(c => c.path === 'tsconfig.json'), 'Bootstrap scanner must inventory tsconfig.json');
    assert.ok(boot52.discoveredArtifacts.some(c => c.path === 'eslint.config.mjs'), 'Bootstrap scanner must inventory eslint.config.mjs');
    assert.ok(boot52.discoveredArtifacts.some(c => c.path === '.nvmrc'), 'Bootstrap scanner must inventory .nvmrc');

    saveMemoryEntry(boot52Ws, {
      layer: 'workspace',
      slug: 'legacy-node-rule',
      domain: 'tooling',
      description: 'When running local scripts',
      why: 'Runtime alignment',
      howToApply: 'Requires Node 16 for build scripts.'
    });
    const drift52 = detectContradictionsAndDrift(boot52Ws);
    assert.ok(drift52.drifts.some(d => d.slug === 'legacy-node-rule' && /20/.test(d.detail)),
      'Drift detector must detect Node runtime drift from .nvmrc when package.json lacks engines.node');
  }
  console.log('  ✔ Passed: All 11 audit regression checks verified.\n');

  // ==========================================
  // TEST 53: Deep Plugin Audit Fixes Regression Suite
  // ==========================================
  console.log('Test 53: Deep Plugin Audit Fixes (MCP applied/isError, Studio CORS null, 384-d provider cache, YAML round-trip, subdir FTS, adr/* & unborn git, session-end Antigravity, Syran pivot/weight0, install --update-source)...');
  {
    const { createRequire } = await import('node:module');
    const requireCjs53 = createRequire(import.meta.url);
    const { getDatabase } = await import('../plugins/knowledge-capture/mcp-server/db/connection.js');
    const { has384ProviderMismatch } = await import('../plugins/knowledge-capture/mcp-server/db/indexer.js');
    const { getEffectiveEmbeddingProviderId } = await import('../plugins/knowledge-capture/mcp-server/embeddings/onnx-provider.js');
    const { queryGitRepoStatus } = await import('../plugins/knowledge-capture/mcp-server/core/memory-store.js');
    const { resolveUpdateSourceTargets } = requireCjs53('../bin/install.js');

    // 53.1 MCP record_memory_efficacy('applied', workspaceRoot), isError propagation, and correlateTestExecutionEfficacy partition preservation
    const ws53A = path.join(tempRoot, 'audit53-ws-a');
    const ws53B = path.join(tempRoot, 'audit53-ws-b');
    fs.mkdirSync(path.join(ws53A, '.agents', 'rules', 'memory'), { recursive: true });
    fs.mkdirSync(path.join(ws53B, '.agents', 'rules', 'memory'), { recursive: true });
    saveMemoryEntry(ws53A, {
      layer: 'workspace',
      slug: 'shared-53-rule',
      domain: 'testing',
      description: 'Rule in workspace A',
      why: 'Partition isolation check',
      howToApply: 'Keep telemetry isolated to workspace A.'
    });
    saveMemoryEntry(ws53B, {
      layer: 'workspace',
      slug: 'shared-53-rule',
      domain: 'testing',
      description: 'Rule in workspace B',
      why: 'Partition isolation check',
      howToApply: 'Keep telemetry isolated to workspace B.'
    });
    await syncSqliteIndex(ws53A, { engine: 'heuristic' });
    await syncSqliteIndex(ws53B, { engine: 'heuristic' });

    const kcMcp53 = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'mcp-server', 'index.js');
    const mcpCalls53 = [
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'record_memory_efficacy',
          arguments: { slug: 'shared-53-rule', feedbackType: 'applied', workspaceRoot: ws53A }
        }
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'delete_memory_entry',
          arguments: { layer: 'workspace', slug: 'does-not-exist-53', workspaceRoot: ws53A }
        }
      })
    ].join('\n') + '\n';
    const mcpRun53 = spawnSync(process.execPath, [kcMcp53], {
      input: mcpCalls53,
      env: { ...process.env, KC_STORAGE_DIR: process.env.KC_STORAGE_DIR },
      encoding: 'utf8'
    });
    assert.equal(mcpRun53.status, 0, `KC MCP run failed: ${mcpRun53.stderr}`);
    const mcpLines53 = mcpRun53.stdout.trim().split('\n').map(l => JSON.parse(l));
    assert.notEqual(mcpLines53[0].result.isError, true, 'record_memory_efficacy with feedbackType="applied" must succeed');
    const recPayload53 = JSON.parse(mcpLines53[0].result.content[0].text);
    assert.equal(recPayload53.applied_count, 1, 'feedbackType="applied" must increment applied_count rather than recalled_count');
    assert.equal(recPayload53.workspace_id, normalizeWorkspaceId(ws53A), 'MCP record_memory_efficacy must scope telemetry to workspaceRoot');
    assert.equal(mcpLines53[1].result.isError, true, 'Failed delete_memory_entry (success: false) must set MCP result.isError: true');

    correlateTestExecutionEfficacy(ws53A, {
      command: 'npm test',
      exitCode: 1,
      stderr: 'Assertion failed in shared-53-rule check',
      slugs: ['shared-53-rule']
    });
    const teleDb53 = getDatabase();
    const teleRow53A = teleDb53.prepare(
      'SELECT applied_count, test_fail_count, efficacy_score FROM telemetry WHERE workspace_id = ? AND layer = ? AND slug = ?'
    ).get(normalizeWorkspaceId(ws53A), 'workspace', 'shared-53-rule');
    const teleRow53B = teleDb53.prepare(
      'SELECT applied_count, test_fail_count, efficacy_score FROM telemetry WHERE workspace_id = ? AND layer = ? AND slug = ?'
    ).get(normalizeWorkspaceId(ws53B), 'workspace', 'shared-53-rule');
    assert.equal(teleRow53A.applied_count, 1);
    assert.equal(teleRow53A.test_fail_count, 1, 'correlateTestExecutionEfficacy must correlate against matching workspace partition');
    assert.equal(teleRow53B, undefined, 'correlateTestExecutionEfficacy must not contaminate workspace B');

    // 53.2 Studio CORS preflight for file:// (Origin: null) vs cross-site rejection
    const studio53 = await startStudioServer(ws53A, { port: 0, autoOpen: false });
    try {
      const preflightNull = await fetch(`${studio53.url}/api/patch`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'null',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, X-Studio-Token'
        }
      });
      assert.equal(preflightNull.status, 204, 'OPTIONS preflight with Origin: null must succeed with 204 for file:// Studio HTML');
      assert.equal(preflightNull.headers.get('access-control-allow-origin'), 'null');

      const preflightCrossSite = await fetch(`${studio53.url}/api/patch`, {
        method: 'OPTIONS',
        headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' }
      });
      assert.equal(preflightCrossSite.status, 403, 'OPTIONS preflight with Sec-Fetch-Site: cross-site must return 403');
      assert.equal(preflightCrossSite.headers.get('access-control-allow-origin'), null);

      const preflightEvil = await fetch(`${studio53.url}/api/patch`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example.com' }
      });
      assert.equal(preflightEvil.status, 403, 'OPTIONS preflight from evil origin must return 403');
      assert.equal(preflightEvil.headers.get('access-control-allow-origin'), null);
    } finally {
      await studio53.close();
    }

    // 53.3 384-d provider mismatch detection ('onnx-384' vs 'heuristic-384')
    assert.equal(getEffectiveEmbeddingProviderId({ engine: 'onnx', dimensions: 384, fallbackActive: false }), 'onnx-384');
    assert.equal(getEffectiveEmbeddingProviderId({ engine: 'onnx', dimensions: 384, fallbackActive: true }), 'heuristic-384');
    assert.equal(getEffectiveEmbeddingProviderId({ engine: 'heuristic', dimensions: 128 }), 'heuristic-128');

    const prevEngineEnv53 = process.env.KC_EMBEDDING_ENGINE;
    try {
      process.env.KC_EMBEDDING_ENGINE = 'onnx';
      await syncSqliteIndex(ws53A);
      const dbVec53 = getDatabase();
      const recordedProv53 = dbVec53.prepare("SELECT val FROM meta WHERE key = 'embedding_provider_384'").get()?.val;
      assert.ok(recordedProv53 === 'onnx-384' || recordedProv53 === 'heuristic-384');

      // Simulate cached vectors written by the opposite 384-d provider
      const fakeOtherProvider = recordedProv53 === 'onnx-384' ? 'heuristic-384' : 'onnx-384';
      dbVec53.prepare("INSERT OR REPLACE INTO meta (key, val) VALUES ('embedding_provider_384', ?)").run(fakeOtherProvider);
      assert.equal(has384ProviderMismatch(dbVec53, getActiveEmbeddingConfig()), true, 'has384ProviderMismatch must detect onnx-384 vs heuristic-384');
      assert.equal(isIndexDirty(ws53A), true, 'isIndexDirty must return true when 384-d provider mismatches');

      await syncSqliteIndex(ws53A);
      const restoredProv53 = dbVec53.prepare("SELECT val FROM meta WHERE key = 'embedding_provider_384'").get()?.val;
      assert.equal(restoredProv53, recordedProv53, 'syncSqliteIndex must refresh embedding_provider_384 after mismatch');
      assert.equal(has384ProviderMismatch(dbVec53, getActiveEmbeddingConfig()), false);
    } finally {
      if (prevEngineEnv53 === undefined) delete process.env.KC_EMBEDDING_ENGINE;
      else process.env.KC_EMBEDDING_ENGINE = prevEngineEnv53;
      resetOnnxState();
    }

    // 53.4 YAML round-trip never leaks duplicate slug:/trigger: keys while keeping .trigger getter
    saveMemoryEntry(ws53A, {
      layer: 'workspace',
      slug: 'yaml-roundtrip-53',
      domain: 'testing',
      description: 'Initial clean description',
      why: 'No redundant keys',
      howToApply: 'Verify serializeYamlFrontmatter drops synthetic trigger/slug aliases.'
    });
    saveMemoryEntry(ws53A, {
      layer: 'workspace',
      slug: 'yaml-ref-53',
      domain: 'testing',
      description: 'Refers to roundtrip rule',
      why: 'Test rewire',
      howToApply: 'References yaml-roundtrip-53.',
      related: ['yaml-roundtrip-53']
    });
    applyMemoryPatch(ws53A, {
      modified_nodes: [{ slug: 'yaml-roundtrip-53', description: 'Updated clean description 53' }]
    });
    rewireMemoryReferences(ws53A, 'yaml-roundtrip-53', 'yaml-roundtrip-renamed');
    const rtRawPath = path.join(ws53A, '.agents', 'rules', 'memory', 'yaml-roundtrip-53.md');
    const refRawPath = path.join(ws53A, '.agents', 'rules', 'memory', 'yaml-ref-53.md');
    const rtRaw = fs.readFileSync(rtRawPath, 'utf8');
    const refRaw = fs.readFileSync(refRawPath, 'utf8');
    assert.equal(/^slug:/m.test(rtRaw), false, 'applyMemoryPatch must not write redundant slug: line');
    assert.equal(/^trigger:/m.test(rtRaw), false, 'applyMemoryPatch must not write redundant trigger: line');
    assert.equal(/^slug:/m.test(refRaw), false, 'rewireMemoryReferences must not write redundant slug: line');
    assert.equal(/^trigger:/m.test(refRaw), false, 'rewireMemoryReferences must not write redundant trigger: line');
    const rtParsed = parseYamlFrontmatter(rtRaw);
    assert.equal(rtParsed.frontmatter.trigger, 'Updated clean description 53', 'Parsed frontmatter must still expose non-enumerable .trigger');
    assert.equal(rtParsed.frontmatter.slug, 'yaml-roundtrip-53', 'Parsed frontmatter must still expose non-enumerable .slug');

    // 53.5 Subdirectory same-slug FTS5 & graph preservation when one copy is deleted/updated
    const ws53Sub = path.join(tempRoot, 'audit53-subslug-ws');
    const subMemDir = path.join(ws53Sub, '.agents', 'rules', 'memory');
    fs.mkdirSync(path.join(subMemDir, 'sub-a'), { recursive: true });
    fs.mkdirSync(path.join(subMemDir, 'sub-b'), { recursive: true });
    fs.writeFileSync(path.join(subMemDir, 'keep-target-53.md'), `---
name: keep-target-53
domain: testing
type: convention
description: Surviving target node for subdir test
verified: 2026-11-13
---
# Keep Target
`, 'utf8');
    fs.writeFileSync(path.join(subMemDir, 'sub-a', 'shared-leaf.md'), `---
name: shared-leaf
domain: testing
type: convention
description: Alpha unique token alphaonly53
verified: 2026-11-13
---
# Alpha Leaf
`, 'utf8');
    fs.writeFileSync(path.join(subMemDir, 'sub-b', 'shared-leaf.md'), `---
name: shared-leaf
domain: testing
type: convention
description: Beta unique token betaonly53
verified: 2026-11-13
related: [keep-target-53]
---
# Beta Leaf
`, 'utf8');
    await syncSqliteIndex(ws53Sub, { engine: 'heuristic' });
    fs.unlinkSync(path.join(subMemDir, 'sub-a', 'shared-leaf.md'));
    await syncSqliteIndex(ws53Sub, { engine: 'heuristic' });

    const subFtsHit = await searchMemoriesHybrid(ws53Sub, 'betaonly53', { sync: false, limit: 5 });
    assert.ok(subFtsHit.some(r => r.slug === 'shared-leaf'), 'Deleting sibling same-slug file must preserve surviving sibling FTS5 entry');
    const subGraph = getKnowledgeGraphData(ws53Sub);
    assert.ok(
      subGraph.links.some(l => l.source === 'shared-leaf' && l.target === 'keep-target-53'),
      'Deleting sibling same-slug file must preserve surviving sibling graph edges'
    );

    // 53.6 Unborn HEAD status, adr/* branch guard, and prepareTeamPromotion path traversal guard
    assert.throws(
      () => prepareTeamPromotion(ws53A, { slug: '../escape' }),
      /Invalid memory slug/,
      'prepareTeamPromotion must reject path-traversal slugs'
    );
    const unbornRepo53 = path.join(tempRoot, 'unborn-git-53');
    fs.mkdirSync(unbornRepo53, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: unbornRepo53, stdio: 'ignore' });
    const unbornStatus = queryGitRepoStatus(unbornRepo53);
    assert.equal(unbornStatus.isGit, true);
    assert.equal(unbornStatus.branch, 'main', 'queryGitRepoStatus must resolve unborn HEAD branch via symbolic-ref fallback');
    assert.equal(unbornStatus.isPromoteBranch, false);

    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: unbornRepo53, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: unbornRepo53, stdio: 'ignore' });
    fs.writeFileSync(path.join(unbornRepo53, 'readme.md'), '# init\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: unbornRepo53, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: unbornRepo53, stdio: 'ignore' });
    execFileSync('git', ['checkout', '-b', 'adr/adr-053-check'], { cwd: unbornRepo53, stdio: 'ignore' });
    const adrStatus = queryGitRepoStatus(unbornRepo53);
    assert.equal(adrStatus.branch, 'adr/adr-053-check');
    assert.equal(adrStatus.isPromoteBranch, true, 'queryGitRepoStatus must flag adr/* branches as promotion branches');

    const adrTeamStorage = path.join(tempRoot, 'adr-team-storage');
    fs.mkdirSync(adrTeamStorage, { recursive: true });
    const prevStorage53 = process.env.KC_STORAGE_DIR;
    process.env.KC_STORAGE_DIR = adrTeamStorage;
    try {
      const teamAdrPath = path.join(adrTeamStorage, 'team');
      fs.cpSync(unbornRepo53, teamAdrPath, { recursive: true });
      const syncAdrRes = syncMemoryLayer(ws53A, { layer: 'team' });
      assert.equal(syncAdrRes.team.repos[0]?.status, 'on-promote-branch', 'syncMemoryLayer must treat adr/* as on-promote-branch');
    } finally {
      process.env.KC_STORAGE_DIR = prevStorage53;
    }

    // 53.7 session-end.js Antigravity clean-exit emits valid JSON {"injectSteps":[]}
    const cleanSessWs = path.join(tempRoot, 'clean-sess-ws-53');
    fs.mkdirSync(cleanSessWs, { recursive: true });
    execFileSync('git', ['init'], { cwd: cleanSessWs, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: cleanSessWs, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: cleanSessWs, stdio: 'ignore' });
    fs.writeFileSync(path.join(cleanSessWs, 'index.js'), 'export const ok = true;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: cleanSessWs, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init clean repo'], { cwd: cleanSessWs, stdio: 'ignore' });
    const sessEndScript = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'bin', 'session-end.js');
    const sessEndRun = spawnSync(process.execPath, [sessEndScript], {
      cwd: cleanSessWs,
      input: JSON.stringify({
        conversationId: 'conv-53',
        workspacePaths: [cleanSessWs],
        transcript: 'Checked status and finished.'
      }),
      env: { ...process.env, KC_STORAGE_DIR: process.env.KC_STORAGE_DIR },
      encoding: 'utf8'
    });
    assert.equal(sessEndRun.status, 0);
    assert.deepEqual(JSON.parse(sessEndRun.stdout.trim()), { injectSteps: [] }, 'session-end Antigravity clean exit must emit {"injectSteps":[]}');

    // 53.8 Syran evaluateArchitecturalTradeoffs: weight:0 criterion, rank-#3 challenger pivot, zero contractions
    const syranTrade53 = evaluateArchitecturalTradeoffs(
      [
        { name: 'Monolith', scores: { cost: 2, latency: 5, throughput: 80 } },
        { name: 'Modular', scores: { cost: 3, latency: 6, throughput: 75 } },
        { name: 'Microservices', scores: { cost: 9, latency: 1, throughput: 100 } }
      ],
      [
        { name: 'cost', weight: 10, direction: 'minimize', provenance: 'measured' },
        { name: 'latency', weight: 1, direction: 'minimize', provenance: 'measured' },
        { name: 'throughput', weight: 0, direction: 'maximize', provenance: 'measured' }
      ]
    );
    assert.equal(syranTrade53.optimalCandidate, 'Monolith');
    assert.equal(syranTrade53.pivotAnalysis.criticalDimension, 'latency', 'Rank #3 Pareto challenger must surface latency pivot');
    assert.equal(syranTrade53.pivotAnalysis.challengerCandidate, 'Microservices', 'pivotAnalysis must identify rank #3 challengerCandidate');
    assert.equal(
      /\b(don't|won't|can't|isn't|aren't|it's|didn't|doesn't|hasn't|haven't|wouldn't|shouldn't|couldn't)\b/i.test(syranTrade53.officerCounsel),
      false,
      'Syran officerCounsel must contain zero contractions'
    );
    const monoScore = syranTrade53.matrixDetails.find(o => o.name === 'Monolith').utility;
    assert.ok(Math.abs(monoScore - (10 / 11 + (1 / 11) * ((6 - 5) / 5))) < 1e-3, 'weight:0 criterion must not contribute utility weight');

    // 53.9 bin/install.js resolveUpdateSourceTargets & --update-source on custom git clone
    const bareRemote53 = path.join(tempRoot, 'bare-market-53.git');
    const customClone53 = path.join(tempRoot, 'custom-market-clone');
    const seedSrc53 = path.join(tempRoot, 'seed-market-src');
    const updWs53 = path.join(tempRoot, 'upd-ws-53');
    const updHome53 = path.join(tempRoot, 'upd-home-53');
    fs.mkdirSync(path.join(seedSrc53, 'plugins', 'knowledge-capture'), { recursive: true });
    fs.writeFileSync(path.join(seedSrc53, 'plugins', 'knowledge-capture', 'plugin.json'), '{"name":"knowledge-capture"}\n', 'utf8');
    execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote53], { stdio: 'ignore' });
    execFileSync('git', ['init', '-b', 'main'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'initial marketplace'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', bareRemote53], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['clone', bareRemote53, customClone53], { stdio: 'ignore' });

    fs.mkdirSync(path.join(updWs53, '.agents'), { recursive: true });
    fs.mkdirSync(updHome53, { recursive: true });
    const customPluginsPath53 = path.join(customClone53, 'plugins');
    fs.writeFileSync(
      path.join(updWs53, '.agents', 'plugins.json'),
      JSON.stringify({ entries: [{ path: customPluginsPath53 }] }),
      'utf8'
    );
    const resolvedTargets53 = resolveUpdateSourceTargets(process.cwd(), updWs53, updHome53);
    assert.deepEqual(resolvedTargets53, [path.resolve(customPluginsPath53)], 'resolveUpdateSourceTargets must resolve registered custom git clone plugins dir');

    // Push a second commit to bareRemote and run bin/install.js --update-source
    fs.writeFileSync(path.join(seedSrc53, 'plugins', 'knowledge-capture', 'MARKER.txt'), 'pulled-via-update-source\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'second commit'], { cwd: seedSrc53, stdio: 'ignore' });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: seedSrc53, stdio: 'ignore' });

    const installCli53 = path.resolve(process.cwd(), 'bin', 'install.js');
    const updRun53 = spawnSync(process.execPath, [installCli53, '--update-source'], {
      cwd: updWs53,
      env: { ...process.env, HOME: updHome53, USERPROFILE: updHome53 },
      encoding: 'utf8'
    });
    assert.equal(updRun53.status, 0, `--update-source failed: ${updRun53.stderr}`);
    assert.equal(
      fs.existsSync(path.join(customClone53, 'plugins', 'knowledge-capture', 'MARKER.txt')),
      true,
      'install.js --update-source must pull registered custom marketplace clone'
    );
  }
  console.log('  ✔ Passed: Deep plugin audit regression suite verified.\n');

  // ==========================================
  // TEST 54: Diagrams Plugin (Cross-Platform Manifests, Installer, Template Validation, Synthetic ASAR Lookup & Edge Cases)
  // ==========================================
  console.log('Test 54: Diagrams Plugin (Manifests, Installer, Template Validation, Synthetic ASAR Lookup & Edge Cases)...');
  {
    const { createRequire } = await import('node:module');
    const { createHash } = await import('node:crypto');
    const requireCjs54 = createRequire(import.meta.url);
    const { getAvailablePlugins, installPlugin } = requireCjs54('../bin/plugin-manager.js');

    const diagramsDir = path.resolve(process.cwd(), 'plugins', 'architecture-drawings');
    const validatorScript = path.join(diagramsDir, 'scripts', 'validate_drawio.py');
    const templateDrawio = path.join(diagramsDir, 'references', 'template.drawio');
    const skillMdPath = path.join(diagramsDir, 'skills', 'architecture-diagram', 'SKILL.md');

    // 54.1 Manifest, catalog & file presence parity
    for (const rel of [
      'plugin.manifest.json',
      'plugin.json',
      '.claude-plugin/plugin.json',
      'README.md',
      'references/icons.md',
      'references/style-guide.md',
      'references/template.drawio',
      'scripts/validate_drawio.py',
      'skills/architecture-diagram/SKILL.md'
    ]) {
      assert.equal(fs.existsSync(path.join(diagramsDir, rel)), true, `plugins/architecture-drawings/${rel} must exist`);
    }

    const marketplaceJson = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), '.claude-plugin', 'marketplace.json'), 'utf8')
    );
    const marketDiagrams = marketplaceJson.plugins.find(p => p.name === 'architecture-drawings');
    assert.ok(marketDiagrams, '.claude-plugin/marketplace.json must include architecture-drawings');
    assert.equal(marketDiagrams.source, './plugins/architecture-drawings');

    const available54 = getAvailablePlugins(process.cwd());
    assert.ok(available54.some(p => p.id === 'architecture-drawings'), 'getAvailablePlugins must discover architecture-drawings');

    // Verify installPlugin copies assets and excludes __pycache__
    const pycacheDir = path.join(diagramsDir, 'scripts', '__pycache__');
    const createdPycache = !fs.existsSync(pycacheDir);
    if (createdPycache) fs.mkdirSync(pycacheDir, { recursive: true });
    fs.writeFileSync(path.join(pycacheDir, 'dummy.pyc'), 'pyc', 'utf8');
    const installWs54 = path.join(tempRoot, 'arch-drawings-install-ws');
    const installHome54 = path.join(tempRoot, 'arch-drawings-install-home');
    fs.mkdirSync(installWs54, { recursive: true });
    fs.mkdirSync(installHome54, { recursive: true });
    try {
      const instRes = installPlugin('architecture-drawings', process.cwd(), 'workspace', installWs54, installHome54);
      assert.equal(instRes.success, true, 'installPlugin(architecture-drawings) must succeed');
      assert.equal(
        fs.existsSync(path.join(instRes.targetPath, 'scripts', 'validate_drawio.py')),
        true,
        'Installed architecture-drawings plugin must contain validate_drawio.py'
      );
      assert.equal(
        fs.existsSync(path.join(instRes.targetPath, 'scripts', '__pycache__')),
        false,
        'installPlugin must exclude __pycache__ directories'
      );
    } finally {
      if (createdPycache) {
        fs.rmSync(pycacheDir, { recursive: true, force: true });
      } else {
        fs.rmSync(path.join(pycacheDir, 'dummy.pyc'), { force: true });
      }
    }

    // 54.2 SKILL.md frontmatter & cross-platform references
    const skillRaw = fs.readFileSync(skillMdPath, 'utf8');
    const skillParsed = parseYamlFrontmatter(skillRaw);
    assert.equal(skillParsed.frontmatter.name, 'architecture-diagram');
    assert.equal(String(skillParsed.frontmatter['user-invocable']), 'true');
    for (const token of ['${CLAUDE_PLUGIN_ROOT}', '<plugin-root>', 'style-guide.md', 'icons.md', 'template.drawio', 'validate_drawio.py']) {
      assert.ok(skillRaw.includes(token), `SKILL.md must reference ${token}`);
    }

    // Resolve Python 3 binary
    let pythonCmd = null;
    for (const candidate of ['python3', 'python']) {
      const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
      if (probe.status === 0 && /Python 3\./.test(`${probe.stdout}${probe.stderr}`)) {
        pythonCmd = candidate;
        break;
      }
    }
    assert.ok(pythonCmd, 'Python 3 must be available to test validate_drawio.py');

    // 54.3 Structural validation of template.drawio without ASAR
    const noAsarRun = spawnSync(pythonCmd, [validatorScript, templateDrawio], {
      env: { ...process.env, DRAWIO_ASAR: path.join(tempRoot, 'missing-app.asar') },
      encoding: 'utf8'
    });
    assert.equal(noAsarRun.status, 0, `validate_drawio.py failed on template.drawio: ${noAsarRun.stdout}\n${noAsarRun.stderr}`);
    assert.ok(noAsarRun.stdout.includes('25 vertices, 10 edges, 8 icons, 3 zone corner icons'));
    assert.ok(noAsarRun.stdout.includes('OK'));
    assert.equal(/\bERROR\b/.test(noAsarRun.stdout), false, 'template.drawio must produce zero errors');

    // 54.4 Synthetic Electron app.asar for full icon & --find verification
    function buildSyntheticAsar(outPath, filesMap) {
      const rootTree = { files: {} };
      const chunks = [];
      let offset = 0;

      for (const [relPath, content] of Object.entries(filesMap)) {
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
        const hash = createHash('sha256').update(buf).digest('hex');
        const parts = relPath.split('/').filter(Boolean);
        let cur = rootTree;
        for (let i = 0; i < parts.length - 1; i++) {
          cur.files[parts[i]] ??= { files: {} };
          cur = cur.files[parts[i]];
        }
        cur.files[parts[parts.length - 1]] = {
          size: buf.length,
          offset: String(offset),
          integrity: { algorithm: 'SHA256', hash }
        };
        chunks.push(buf);
        offset += buf.length;
      }

      const jsonBuf = Buffer.from(JSON.stringify(rootTree), 'utf8');
      const alignedLen = (jsonBuf.length + 3) & ~3;
      const pad = Buffer.alloc(alignedLen - jsonBuf.length, 0);
      const header = Buffer.alloc(16);
      header.writeUInt32LE(4, 0);
      header.writeUInt32LE(8 + alignedLen, 4);
      header.writeUInt32LE(4 + alignedLen, 8);
      header.writeUInt32LE(jsonBuf.length, 12);
      fs.writeFileSync(outPath, Buffer.concat([header, jsonBuf, pad, ...chunks]));
    }

    const mockAsarPath = path.join(tempRoot, 'mock-app.asar');
    const lbSvg = '<svg width="64" height="64" viewBox="0 0 64 64"></svg>';
    buildSyntheticAsar(mockAsarPath, {
      'drawio/src/main/webapp/stencils/aws4.xml': [
        '<shapes>',
        '  <shape name="group_account"/>',
        '  <shape name="group_vpc"/>',
        '  <shape name="ecs"/>',
        '  <shape name="application_load_balancer"/>',
        '  <shape name="cloud_wan"/>',
        '  <shape name="network_firewall"/>',
        '  <shape name="s3"/>',
        '  <shape name="lambda"/>',
        '  <shape name="sns"/>',
        '  <shape name="endpoints"/>',
        '</shapes>'
      ].join('\n'),
      'drawio/src/main/webapp/js/diagramly/sidebar/Sidebar-AWS4.js': [
        "var comp = 'shape=mxgraph.aws4.resourceIcon;fillColor=#ED7100;';",
        "var net = 'shape=mxgraph.aws4.resourceIcon;fillColor=#8C4FFF;';",
        "var gn = 'mxgraph.aws4';",
        "createVertexTemplateEntry(comp + 'resourceIcon;resIcon=' + gn + '.lambda;foo', 78, 78, '', 'Lambda');",
        "createVertexTemplateEntry(net + 'endpoints;foo', 78, 78, '', 'Endpoints');"
      ].join('\n'),
      'drawio/src/main/webapp/js/diagramly/sidebar/Sidebar-Azure2.js': [
        "this.addAzure2NetworkingPalette(gn, r, sb, s + 'networking/');",
        "Sidebar.prototype.addAzure2NetworkingPalette = function() {",
        "  createVertexTemplateEntry(s + 'Load_Balancers.svg;', 64, 64, '', 'Load Balancers');",
        "};"
      ].join('\n'),
      'drawio/src/main/webapp/img/lib/azure2/general/Subscriptions.svg': '<svg width="13" height="20" viewBox="0 0 13 20"></svg>',
      'drawio/src/main/webapp/img/lib/azure2/networking/Virtual_Networks.svg': '<svg width="33" height="20" viewBox="0 0 33 20"></svg>',
      'drawio/src/main/webapp/img/lib/azure2/networking/ExpressRoute_Circuits.svg': '<svg width="64px" height="59px" viewBox="0 0 64 59"></svg>',
      'drawio/src/main/webapp/img/lib/azure2/networking/Firewalls.svg': '<svg width="64" height="54" viewBox="0 0 64 54"></svg>',
      'drawio/src/main/webapp/img/lib/azure2/networking/Load_Balancers.svg': lbSvg,
      'drawio/src/main/webapp/img/lib/azure2/other/Load_Balancers.svg': lbSvg,
      'drawio/src/main/webapp/img/lib/azure2/containers/Kubernetes_Services.svg': '<svg width="64" height="56" viewBox="0 0 64 56"></svg>'
    });

    const withAsarRun = spawnSync(pythonCmd, [validatorScript, '--asar', mockAsarPath, templateDrawio], {
      encoding: 'utf8'
    });
    assert.equal(withAsarRun.status, 0, `Template validation with mock ASAR failed: ${withAsarRun.stdout}\n${withAsarRun.stderr}`);
    assert.equal(/\b(ERROR|WARN)\b/.test(withAsarRun.stdout), false, `template.drawio must have zero errors/warnings with valid ASAR, got:\n${withAsarRun.stdout}`);
    assert.ok(withAsarRun.stdout.includes('OK'));

    const findRun = spawnSync(pythonCmd, [validatorScript, '--asar', mockAsarPath, '--find', 'lambda', 'load balancer', 'nonexistentxyz'], {
      encoding: 'utf8'
    });
    assert.equal(findRun.status, 0, `--find failed: ${findRun.stdout}\n${findRun.stderr}`);
    assert.ok(findRun.stdout.includes('resIcon=mxgraph.aws4.lambda'), '--find must print AWS lambda resIcon');
    assert.ok(findRun.stdout.includes('fillColor=#ED7100'), '--find must print AWS lambda fillColor');
    assert.ok(findRun.stdout.includes('[service]'), '--find must print [service] kind');
    assert.ok(findRun.stdout.includes('image=img/lib/azure2/networking/Load_Balancers.svg'), '--find must print Azure Load_Balancers path');
    assert.ok(findRun.stdout.includes('width=64 height=64'), '--find must print scaled Azure icon size');
    assert.ok(findRun.stdout.includes('(identical: other/)'), '--find must deduplicate identical-hash Azure icons');
    assert.ok(findRun.stdout.includes('no match; try'), '--find must report no match for unknown terms');

    // 54.5 Negative & boundary validation tests
    const badXmlFile = path.join(tempRoot, 'bad.drawio');
    fs.writeFileSync(badXmlFile, '<mxfile><unclosed></mxfile>', 'utf8');
    const badXmlRun = spawnSync(pythonCmd, [validatorScript, badXmlFile], { encoding: 'utf8' });
    assert.equal(badXmlRun.status, 1, 'Malformed XML must exit with code 1');
    assert.ok(badXmlRun.stdout.includes('ERROR XML is not well-formed'));

    const errorDrawio = path.join(tempRoot, 'errors.drawio');
    fs.writeFileSync(errorDrawio, `
<mxfile host="Electron">
  <diagram id="d1" name="Errors">
    <mxGraphModel pageWidth="400" pageHeight="400">
      <root>
        <mxCell id="badAws" value="Bad AWS" style="shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.nonexistent_icon;" vertex="1" parent="missingParent">
          <mxGeometry x="20" y="20" width="78" height="78" as="geometry" />
        </mxCell>
        <mxCell id="a" value="Dup 1" style="shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.lambda;" vertex="1" parent="missingParent">
          <mxGeometry x="20" y="20" width="78" height="78" as="geometry" />
        </mxCell>
        <mxCell id="a" value="Dup 2" style="shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.lambda;" vertex="1" parent="missingParent">
          <mxGeometry x="40" y="40" width="78" height="78" as="geometry" />
        </mxCell>
        <mxCell id="azMissing" value="Missing Azure" style="image;image=img/lib/azure2/networking/Missing.svg;" vertex="1" parent="missingParent">
          <mxGeometry x="30" y="30" width="64" height="64" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`, 'utf8');
    const errorRun = spawnSync(pythonCmd, [validatorScript, '--asar', mockAsarPath, errorDrawio], { encoding: 'utf8' });
    assert.equal(errorRun.status, 1, 'Diagram with structural/icon errors must exit with code 1');
    assert.ok(errorRun.stdout.includes("Missing the root cells id='0' and id='1'"));
    assert.ok(errorRun.stdout.includes("Duplicate cell id 'a'"));
    assert.ok(errorRun.stdout.includes('is not an AWS4 stencil'));
    assert.ok(errorRun.stdout.includes('is not bundled with this draw.io'));
    assert.ok(errorRun.stdout.includes('overlap'));
    assert.ok(errorRun.stdout.includes('FAILED'));

    const warnDrawio = path.join(tempRoot, 'warnings.drawio');
    fs.writeFileSync(warnDrawio, `
<mxfile host="Electron">
  <diagram id="d2" name="Warnings">
    <mxGraphModel pageWidth="300" pageHeight="300">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="zone1" value="Zone One" style="rounded=1;dashed=1;fillColor=none;strokeColor=#0078D4;container=1;" vertex="1" parent="1">
          <mxGeometry x="20" y="20" width="200" height="120" as="geometry" />
        </mxCell>
        <mxCell id="ic1" value="Line 1&lt;br&gt;Line 2&lt;br&gt;Line 3" style="shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.lambda;verticalLabelPosition=bottom;" vertex="1" parent="zone1">
          <mxGeometry x="10" y="5" width="78" height="78" as="geometry" />
        </mxCell>
        <mxCell id="outChild" value="Outside" style="rounded=1;fillColor=#0078D4;" vertex="1" parent="zone1">
          <mxGeometry x="150" y="90" width="200" height="80" as="geometry" />
        </mxCell>
        <mxCell id="distorted" value="Distorted" style="image;image=img/lib/azure2/networking/Virtual_Networks.svg;" vertex="1" parent="1">
          <mxGeometry x="260" y="260" width="64" height="64" as="geometry" />
        </mxCell>
        <mxCell id="legend" value="Flow: none" style="text;" vertex="1" parent="1">
          <mxGeometry x="20" y="250" width="200" height="30" as="geometry" />
        </mxCell>
        <mxCell id="E1" value="go" style="strokeColor=#1F9B54;" edge="1" parent="1" source="ic1" target="distorted">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`, 'utf8');
    const warnRun = spawnSync(pythonCmd, [validatorScript, '--asar', mockAsarPath, warnDrawio], { encoding: 'utf8' });
    assert.equal(warnRun.status, 0, `Warnings-only diagram should exit 0, got:\n${warnRun.stdout}`);
    assert.ok(warnRun.stdout.includes('looks like an Azure component drawn as a blue box'));
    assert.ok(warnRun.stdout.includes('distorts img/lib/azure2/networking/Virtual_Networks.svg'));
    assert.ok(warnRun.stdout.includes("sits on the title of zone 'zone1'"));
    assert.ok(warnRun.stdout.includes("likely spills over the border of zone 'zone1'"));
    assert.ok(warnRun.stdout.includes("extends outside its container 'zone1'"));
    assert.ok(warnRun.stdout.includes('Edge colour #1F9B54 is not explained in the legend'));
    assert.ok(warnRun.stdout.includes('is larger than the page'));
  }
  console.log('  ✔ Passed: Diagrams plugin manifests, installer, template, ASAR lookup, and validator checks verified.\n');

  // ==========================================
  // TEST 55: Memory Plugin Stabilization Suite
  // ==========================================
  console.log('Test 55: Memory Plugin Stabilization Suite...');
  {
    const savedStorageDir55 = process.env.KC_STORAGE_DIR;
    try {
      const { spawn: spawnProc55 } = await import('node:child_process');
      const { pathToFileURL } = await import('node:url');
      const { getDatabase, resetDatabaseInstance } = await import('../plugins/knowledge-capture/mcp-server/db/connection.js');

      // 55.1 MCP server immediate tools/call (0ms after initialize, no notifications/initialized) + roots/list deadlock fix + clean EOF shutdown
      const mcpWs55 = path.join(tempRoot, 't55-mcp-ws');
      const mcpMemDir55 = path.join(mcpWs55, '.agents', 'rules', 'memory');
      const mcpStorage55 = path.join(tempRoot, 't55-mcp-storage');
      fs.mkdirSync(mcpMemDir55, { recursive: true });
      fs.mkdirSync(mcpStorage55, { recursive: true });

      await new Promise((resolve, reject) => {
        const mcpBin = path.resolve('plugins/knowledge-capture/mcp-server/index.js');
        const child = spawnProc55(process.execPath, [mcpBin], {
          cwd: tempRoot,
          env: { ...process.env, KC_STORAGE_DIR: mcpStorage55, WORKSPACE_ROOT: '', WORKSPACE_DIR: '' },
          stdio: ['pipe', 'pipe', 'pipe']
        });
        const msgs = [];
        let buf = '';
        let settled = false;
        let sentFollowUps = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { child.kill(); } catch {}
            reject(new Error('Test 55.1 timed out waiting for MCP response/exit'));
          }
        }, 5000);

        child.stdout.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const lines = buf.split('\n');
          buf = lines.pop();
          for (const line of lines) {
            if (!line.trim()) continue;
            const msg = JSON.parse(line);
            msgs.push(msg);

            if (msg.id === 1 && !sentFollowUps) {
              sentFollowUps = true;
              child.stdin.write(JSON.stringify({
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'get_layer_statistics', arguments: {} }
              }) + '\n');
              child.stdin.write(JSON.stringify({
                jsonrpc: '2.0',
                id: 3,
                params: {}
              }) + '\n');
            }

            if (msg.method === 'roots/list' && msg.id !== undefined) {
              child.stdin.write(JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { roots: [{ uri: pathToFileURL(mcpWs55).href, name: 'mcpWs55' }] }
              }) + '\n');
            }

            if (msgs.some(m => m.id === 2) && msgs.some(m => m.id === 3) && !child.stdin.writableEnded) {
              child.stdin.end();
            }
          }
        });

        child.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        });

        child.on('exit', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            assert.equal(code, 0, `MCP server must exit cleanly with code 0 on stdin EOF, got ${code}`);
            const statsResp = msgs.find(m => m.id === 2);
            assert.ok(statsResp && statsResp.result && !statsResp.result.isError, 'get_layer_statistics via MCP must succeed');
            const parsedStats = JSON.parse(statsResp.result.content[0].text);
            assert.equal(parsedStats.paths.workspace, mcpMemDir55, 'Immediate tools/call must resolve workspace via roots/list without deadlocking');
            const errResp = msgs.find(m => m.id === 3);
            assert.equal(errResp?.error?.code, -32600, 'Missing method on id-bearing request must return -32600 Invalid Request');
            resolve();
          } catch (err) {
            reject(err);
          }
        });

        child.stdin.write(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: { roots: {} }, clientInfo: { name: 't55', version: '1.0' } }
        }) + '\n');
      });

      // 55.2 Studio 2-arg overload startStudioServer(ws, opts) & immediate close() with keep-alive socket
      const studioSrv55 = await startStudioServer(mcpWs55, { port: 0, autoOpen: false });
      try {
        const studioRes55 = await fetch(studioSrv55.url);
        assert.equal(studioRes55.status, 200);
        await studioRes55.text();
      } finally {
        const closeStart55 = Date.now();
        await studioSrv55.close();
        assert.ok(Date.now() - closeStart55 < 2000, 'startStudioServer close() must close keep-alive sockets promptly');
      }

      // 55.3 _legacyRoot isolation, setupEnvironment preservation & teamRepoConfigured === false when unconfigured
      const emptyStorage55 = path.join(tempRoot, 't55-empty-storage');
      fs.mkdirSync(emptyStorage55, { recursive: true });
      process.env.KC_STORAGE_DIR = emptyStorage55;
      resetDatabaseInstance();
      assert.equal(getLayerStatistics(mcpWs55).syncStatus.teamRepoConfigured, false, 'Fresh empty storage must report teamRepoConfigured === false');

      const makeBareRepo55 = (name, filesMap = {}) => {
        const bareDir = path.join(tempRoot, `${name}.git`);
        const seedDir = path.join(tempRoot, `${name}-seed`);
        fs.mkdirSync(bareDir, { recursive: true });
        fs.mkdirSync(seedDir, { recursive: true });
        execFileSync('git', ['init', '--bare', '-b', 'main'], { cwd: bareDir, stdio: 'ignore' });
        execFileSync('git', ['init', '-b', 'main'], { cwd: seedDir, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: seedDir, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: seedDir, stdio: 'ignore' });
        for (const [fname, content] of Object.entries(filesMap)) {
          fs.writeFileSync(path.join(seedDir, fname), content, 'utf8');
        }
        execFileSync('git', ['add', '.'], { cwd: seedDir, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: seedDir, stdio: 'ignore' });
        execFileSync('git', ['remote', 'add', 'origin', bareDir], { cwd: seedDir, stdio: 'ignore' });
        execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedDir, stdio: 'ignore' });
        return pathToFileURL(bareDir).href;
      };

      const bareLegacyUrl55 = makeBareRepo55('t55-legacy-team', {
        'legacy-root-rule.md': '---\nname: legacy-root-rule\ndomain: infra\ntype: convention\ndescription: Legacy root team convention\nverified: 2026-04-01\n---\n# Legacy Root Rule\nApply root team standard.\n'
      });
      const bareGammaUrl55 = makeBareRepo55('t55-gamma-team', {
        'gamma-rule.md': '---\nname: gamma-rule\ndomain: ci\ntype: convention\ndescription: Gamma CI team convention\nverified: 2026-04-01\n---\n# Gamma Rule\nUse gamma CI runner.\n'
      });

      const legacyStorage55 = path.join(tempRoot, 't55-legacy-storage');
      fs.mkdirSync(legacyStorage55, { recursive: true });
      fs.writeFileSync(path.join(legacyStorage55, 'settings.json'), JSON.stringify({
        teamRepoUrl: bareLegacyUrl55,
        embeddingEngine: 'heuristic',
        teamRepos: []
      }, null, 2), 'utf8');
      process.env.KC_STORAGE_DIR = legacyStorage55;
      resetDatabaseInstance();
      setupEnvironment({ embeddingEngine: 'heuristic', installDependencies: false, silent: true });

      const legacyPaths55 = resolveStoragePaths(mcpWs55);
      assert.ok(fs.existsSync(path.join(legacyPaths55.teamDir, 'legacy-root-rule.md')), 'Legacy root team repo must clone into teamDir');
      const alphaDir55 = path.join(legacyPaths55.teamDir, 'alpha');
      const betaDir55 = path.join(legacyPaths55.teamDir, 'beta');
      fs.mkdirSync(alphaDir55, { recursive: true });
      fs.mkdirSync(betaDir55, { recursive: true });
      fs.writeFileSync(path.join(alphaDir55, 'alpha-rule.md'), '---\nname: alpha-rule\ndomain: infra\ntype: convention\ndescription: Alpha team rule uniquealphatoken55\nverified: 2026-04-01\n---\n# Alpha Rule\nUse uniquealphatoken55.\n', 'utf8');
      fs.writeFileSync(path.join(betaDir55, 'beta-rule.md'), '---\nname: beta-rule\ndomain: infra\ntype: convention\ndescription: Beta team rule uniquebetatoken55\nverified: 2026-04-01\n---\n# Beta Rule\nUse uniquebetatoken55.\n', 'utf8');

      const legacySettings55 = JSON.parse(fs.readFileSync(legacyPaths55.settingsPath, 'utf8'));
      legacySettings55.teamRepos = [
        { slug: 'default', url: bareLegacyUrl55, active: true, name: 'Default Team', _legacyRoot: true },
        { slug: 'alpha', url: 'https://example.com/alpha.git', active: true, name: 'Alpha' },
        { slug: 'beta', url: 'https://example.com/beta.git', active: false, name: 'Beta' }
      ];
      fs.writeFileSync(legacyPaths55.settingsPath, JSON.stringify(legacySettings55, null, 2), 'utf8');

      assert.equal(getLayerStatistics(mcpWs55).counts.team, 2, '_legacyRoot isolation must count legacy-root-rule + alpha-rule once each and exclude inactive beta');
      const legacySummary55 = getMemorySummary(mcpWs55, 'team');
      assert.ok(legacySummary55.includes('legacy-root-rule') && legacySummary55.includes('alpha-rule'), 'Team summary must include active legacy root and alpha');
      assert.ok(!legacySummary55.includes('beta-rule'), 'Team summary must exclude inactive beta');
      await syncSqliteIndex(mcpWs55);
      const alphaSearch55 = await searchMemoriesHybrid(mcpWs55, 'uniquealphatoken55', { mode: 'lexical' });
      assert.equal(alphaSearch55.filter(r => r.slug === 'alpha-rule').length, 1, 'alpha-rule must not be double-counted under _legacyRoot');
      const betaSearch55 = await searchMemoriesHybrid(mcpWs55, 'uniquebetatoken55', { mode: 'lexical' });
      assert.equal(betaSearch55.length, 0, 'Inactive beta-rule must not appear in hybrid search');

      setupEnvironment({ teamRepoSlug: 'gamma', teamRepoUrl: bareGammaUrl55, embeddingEngine: 'heuristic', installDependencies: false, silent: true });
      assert.ok(fs.existsSync(path.join(legacyPaths55.teamDir, '.git')), '_legacyRoot .git must stay in teamDir');
      assert.equal(fs.existsSync(path.join(legacyPaths55.teamDir, 'default')), false, 'setupEnvironment must not clone _legacyRoot into team/default');
      assert.ok(fs.existsSync(path.join(legacyPaths55.teamDir, 'gamma', 'gamma-rule.md')), 'gamma team repo must clone into team/gamma');

      // 55.4 getKnowledgeGraphData clean/dirty parity & getMemorySpanningTree strict maxNodes
      const graphStorage55 = path.join(tempRoot, 't55-graph-storage');
      const graphWs55 = path.join(tempRoot, 't55-graph-ws');
      const graphWsMemDir55 = path.join(graphWs55, '.agents', 'rules', 'memory');
      const graphPrivDir55 = path.join(graphStorage55, 'private');
      const graphTeamDir55 = path.join(graphStorage55, 'team', 't55team');
      fs.mkdirSync(graphWsMemDir55, { recursive: true });
      fs.mkdirSync(graphPrivDir55, { recursive: true });
      fs.mkdirSync(graphTeamDir55, { recursive: true });
      fs.writeFileSync(path.join(graphStorage55, 'settings.json'), JSON.stringify({
        embeddingEngine: 'heuristic',
        teamRepos: [{ slug: 't55team', url: 'https://example.com/t55team.git', active: true }]
      }), 'utf8');
      process.env.KC_STORAGE_DIR = graphStorage55;
      resetDatabaseInstance();

      fs.writeFileSync(path.join(graphTeamDir55, 'base-rule.md'), '---\nname: base-rule\ndomain: arch\ntype: convention\ndescription: Base team rule\nverified: 2026-04-01\n---\n# Base Rule\nBase body.\n', 'utf8');
      fs.writeFileSync(path.join(graphPrivDir55, 'custom-rule.md'), '---\nname: custom-rule\ndomain: arch\ntype: convention\noverrides: base-rule\nrelated:\n  - n1\ndescription: Custom override rule\nverified: 2026-04-01\n---\n# Custom Rule\nOverrides base-rule.\n', 'utf8');
      for (let k = 1; k <= 5; k++) {
        const relLine = k < 5 ? `related:\n  - n${k + 1}\n` : '';
        fs.writeFileSync(path.join(graphWsMemDir55, `n${k}.md`), `---\nname: n${k}\ndomain: graph\ntype: convention\n${relLine}description: Graph chain node ${k}\nverified: 2026-04-01\n---\n# Node ${k}\nChain body ${k}.\n`, 'utf8');
      }

      await syncSqliteIndex(graphWs55);
      const cleanGraph55 = getKnowledgeGraphData(graphWs55);
      fs.appendFileSync(path.join(graphWsMemDir55, 'n5.md'), '\n<!-- dirty marker -->\n', 'utf8');
      const dirtyGraph55 = getKnowledgeGraphData(graphWs55);

      assert.equal(cleanGraph55.nodes.some(n => n.slug === 'base-rule'), false, 'Clean graph must exclude base-rule shadowed by overrides');
      assert.equal(dirtyGraph55.nodes.some(n => n.slug === 'base-rule'), false, 'Dirty fallback graph must exclude base-rule shadowed by overrides');
      const linkSigSet55 = (links) => new Set(links.map(l => `${String(l.source.id || l.source).toLowerCase()}->${String(l.target.id || l.target).toLowerCase()}:${l.type}`));
      assert.equal(linkSigSet55(cleanGraph55.links).size, cleanGraph55.links.length, 'Clean graph links must be deduplicated');
      assert.equal(linkSigSet55(dirtyGraph55.links).size, dirtyGraph55.links.length, 'Dirty graph links must be deduplicated');

      const tree55 = getMemorySpanningTree(graphWs55, 'n1', { depth: 3, maxNodes: 2 });
      assert.ok(tree55.nodes.length <= 2, `getMemorySpanningTree must enforce maxNodes <= 2, got ${tree55.nodes.length}`);
      const treeNodeSet55 = new Set(tree55.nodes.map(n => n.slug.toLowerCase()));
      for (const edge of tree55.links) {
        assert.ok(treeNodeSet55.has(String(edge.source).toLowerCase()) && treeNodeSet55.has(String(edge.target).toLowerCase()), 'Spanning tree must emit zero dangling edges');
      }

      // 55.5 Content resolution via overrides alias, rewire self-loop guard & nested subdir in-place save
      const aliasedContent55 = getMemoryContent(graphWs55, 'all', 'base-rule', undefined, { depth: 2 });
      assert.equal(aliasedContent55.resolvedSlug, 'custom-rule', 'base-rule lookup must resolve overriding custom-rule');
      assert.equal(aliasedContent55.backlinks.some(b => b.slug.toLowerCase() === 'custom-rule'), false, 'Overriding entry must not appear as self-backlink');
      assert.ok(aliasedContent55.spanningTree && aliasedContent55.spanningTree.rootSlug === 'custom-rule', 'depth: 2 must build spanningTree on resolvedSlug');

      fs.writeFileSync(path.join(graphWsMemDir55, 'r-target.md'), '---\nname: r-target\ndomain: graph\ntype: convention\nrelated:\n  - r-old\n  - n1\ndescription: Rewire target\nverified: 2026-04-01\n---\n# R Target\nBody.\n', 'utf8');
      rewireMemoryReferences(graphWs55, 'r-old', 'r-target');
      const rewiredTargetParsed55 = parseYamlFrontmatter(fs.readFileSync(path.join(graphWsMemDir55, 'r-target.md'), 'utf8'));
      assert.equal(rewiredTargetParsed55.frontmatter.related.map(s => s.toLowerCase()).includes('r-target'), false, 'rewireMemoryReferences must prevent self-loops');
      assert.ok(rewiredTargetParsed55.frontmatter.related.map(s => s.toLowerCase()).includes('n1'), 'rewireMemoryReferences must keep valid related links');

      const nestedDir55 = path.join(graphPrivDir55, 'nested');
      fs.mkdirSync(nestedDir55, { recursive: true });
      const nestedFile55 = path.join(nestedDir55, 'deep-rule.md');
      fs.writeFileSync(nestedFile55, '---\nname: deep-rule\ndomain: arch\ntype: convention\ndescription: Initial deep trigger\nverified: 2026-04-01\n---\n# Deep Rule\nInitial body.\n', 'utf8');
      saveMemoryEntry(graphWs55, {
        layer: 'private',
        slug: 'deep-rule',
        description: 'Updated deep trigger',
        body: '# Deep Rule\nUpdated nested body.'
      });
      assert.ok(fs.readFileSync(nestedFile55, 'utf8').includes('Updated deep trigger'), 'saveMemoryEntry must update nested file in place');
      assert.equal(fs.existsSync(path.join(graphPrivDir55, 'deep-rule.md')), false, 'saveMemoryEntry must not create flat duplicate for nested file');

      // 55.6 YAML parser hardening & resolveTeamConflict('merge_both')
      const strictYamlRaw55 = `---\nname: yaml-hardening\ndescription: Parse URLs and nested maps\nurl: https://example.com/path:segment\n----\nextra: still-frontmatter\ntags:\n  - README.md\n  - setup.md\nmeta:\n  env: prod\n  region: us-east-1\n---\n# Body Heading\nBody text after real delimiter.\n`;
      const strictYamlParsed55 = parseYamlFrontmatter(strictYamlRaw55);
      assert.equal(strictYamlParsed55.frontmatter.url, 'https://example.com/path:segment', 'URL colons must stay scalar strings');
      assert.equal(strictYamlParsed55.frontmatter.extra, 'still-frontmatter', '4 dashes (----) must not close YAML frontmatter');
      assert.deepEqual(strictYamlParsed55.frontmatter.tags, ['README.md', 'setup.md'], 'Generic arrays must preserve .md suffix');
      assert.deepEqual(strictYamlParsed55.frontmatter.meta, { env: 'prod', region: 'us-east-1' }, 'Nested extra map must parse cleanly');
      const roundTrippedYaml55 = parseYamlFrontmatter(serializeYamlFrontmatter(strictYamlParsed55.frontmatter, strictYamlParsed55.body));
      assert.deepEqual(roundTrippedYaml55.frontmatter.meta, { env: 'prod', region: 'us-east-1' }, 'Nested extra map must survive serializeYamlFrontmatter round-trip');

      const conflictFlatFile55 = path.join(graphPrivDir55, 'conflict-rule.md');
      const conflictAltSubDir55 = path.join(graphPrivDir55, 'alt');
      fs.mkdirSync(conflictAltSubDir55, { recursive: true });
      const conflictAltFile55 = path.join(conflictAltSubDir55, 'conflict-alt.md');
      fs.writeFileSync(conflictFlatFile55, '---\nname: conflict-rule\ndomain: old\ntype: convention\ndescription: Flat untouched\nverified: 2026-04-01\n---\n# Flat\nUntouched flat copy.\n', 'utf8');
      fs.writeFileSync(conflictAltFile55, '---\nname: conflict-alt\ndomain: security\ntype: tool-gotcha\nrelated:\n  - n1\ndescription: Alt private trigger\nverified: 2026-04-01\n---\n# Alt\nOriginal alt body.\n', 'utf8');
      fs.writeFileSync(path.join(graphTeamDir55, 'conflict-rule.md'), '---\nname: conflict-rule\ndomain: security\ntype: convention\ndescription: Team rule\nverified: 2026-04-01\n---\n# Team\nTeam body.\n', 'utf8');

      resolveTeamConflict(graphWs55, {
        slug: 'conflict-rule',
        privatePath: conflictAltFile55,
        resolution: 'merge_both',
        mergedContent: '---\ndescription: Merged custom trigger\n---\n# Merged Rule\nCombined guidance.'
      });
      const mergedAltParsed55 = parseYamlFrontmatter(fs.readFileSync(conflictAltFile55, 'utf8'));
      assert.equal(mergedAltParsed55.frontmatter.type, 'tool-gotcha', 'merge_both must preserve existing type');
      assert.equal(mergedAltParsed55.frontmatter.domain, 'security', 'merge_both must preserve existing domain');
      assert.ok(mergedAltParsed55.frontmatter.related.includes('n1'), 'merge_both must preserve existing related array');
      assert.equal(mergedAltParsed55.frontmatter.description, 'Merged custom trigger');
      assert.ok(fs.readFileSync(conflictFlatFile55, 'utf8').includes('Untouched flat copy'), 'Explicit privatePath must take precedence over flat file');

      // 55.7 Session sentinel content blocks / >512 KB tail & ingestTeamAdr frontmatter stripping
      const snap55 = getWorkspaceSessionSnapshot(graphWs55);
      assert.equal(typeof snap55.elicitation_prompt_recommended, 'boolean');

      const adrDir55 = path.join(graphWs55, 'docs');
      fs.mkdirSync(adrDir55, { recursive: true });
      const adrWithFm55 = path.join(adrDir55, 'adr-0099-frontmatter.md');
      fs.writeFileSync(adrWithFm55, '---\ntitle: ADR 99\nstatus: accepted\n---\n# Decision\nUse strict schema validation.\n', 'utf8');
      const adrRes55 = ingestTeamAdr(graphWs55, adrWithFm55, { targetLayer: 'workspace' });
      const adrSavedRaw55 = fs.readFileSync(adrRes55.path, 'utf8');
      assert.equal((adrSavedRaw55.match(/^---$/gm) || []).length, 2, 'ingestTeamAdr must strip existing ADR YAML frontmatter');

      // 55.8 DB KC_STORAGE_DIR auto-reopen, same-ms size dirty detection & hybrid-search guards
      const dbDirA55 = path.join(tempRoot, 't55-db-a');
      const dbDirB55 = path.join(tempRoot, 't55-db-b');
      fs.mkdirSync(dbDirA55, { recursive: true });
      fs.mkdirSync(dbDirB55, { recursive: true });
      fs.writeFileSync(path.join(dbDirA55, 'settings.json'), JSON.stringify({ embeddingEngine: 'heuristic' }), 'utf8');
      fs.writeFileSync(path.join(dbDirB55, 'settings.json'), JSON.stringify({ embeddingEngine: 'heuristic' }), 'utf8');
      process.env.KC_STORAGE_DIR = dbDirA55;
      const dbInstA55 = getDatabase();
      const dbFileA55 = dbInstA55.prepare('PRAGMA database_list').all()[0]?.file || '';
      process.env.KC_STORAGE_DIR = dbDirB55;
      const dbInstB55 = getDatabase();
      const dbFileB55 = dbInstB55.prepare('PRAGMA database_list').all()[0]?.file || '';
      assert.notEqual(dbInstA55, dbInstB55, 'getDatabase() must auto-reopen when KC_STORAGE_DIR changes');
      assert.ok(dbFileA55.startsWith(dbDirA55) && dbFileB55.startsWith(dbDirB55), 'Database file paths must track KC_STORAGE_DIR');

      const sizeWs55 = path.join(tempRoot, 't55-size-ws');
      const sizeMemDir55 = path.join(sizeWs55, '.agents', 'rules', 'memory');
      const sizePrivDir55 = path.join(dbDirB55, 'private');
      fs.mkdirSync(sizeMemDir55, { recursive: true });
      fs.mkdirSync(sizePrivDir55, { recursive: true });
      const sizeFile55 = path.join(sizeMemDir55, 'ov-target-ws.md');
      fs.writeFileSync(sizeFile55, '---\nname: ov-target-ws\ndomain: zzz\ntype: preference\ndescription: Totally unrelated zzzz alphaq\nverified: 2026-04-01\n---\n# Unrelated\nUnrelated zzzz body.\n', 'utf8');
      fs.writeFileSync(path.join(sizeMemDir55, 'ov-peer.md'), '---\nname: ov-peer\ndomain: testing\ntype: convention\ndescription: Peer memory rule\nverified: 2026-04-01\n---\n# Peer\nPeer rule.\n', 'utf8');
      fs.writeFileSync(path.join(sizePrivDir55, 'ov-lower.md'), '---\nname: ov-lower\ndomain: testing\ntype: convention\noverrides: ov-target-ws\nrelated:\n  - ov-peer\ndescription: Uniquequerytoken55 rule trigger\nverified: 2026-04-01\n---\n# Ov Lower\nContains uniquequerytoken55.\n', 'utf8');
      await syncSqliteIndex(sizeWs55);
      assert.equal(isIndexDirty(sizeWs55), false, 'Index must be clean right after sync');
      const origStat55 = fs.statSync(sizeFile55);
      fs.appendFileSync(sizeFile55, '\n<!-- same-ms size change -->\n', 'utf8');
      fs.utimesSync(sizeFile55, origStat55.atime, origStat55.mtime);
      assert.equal(isIndexDirty(sizeWs55), true, 'isIndexDirty must detect same-mtime file size changes');
      await syncSqliteIndex(sizeWs55);

      const punctSearch55 = await searchMemoriesHybrid(sizeWs55, '--- !!!', { mode: 'hybrid' });
      assert.ok(Array.isArray(punctSearch55), 'Punctuation-only FTS query must not throw');
      const ovBoostSearch55 = await searchMemoriesHybrid(sizeWs55, 'uniquequerytoken55', { mode: 'hybrid', limit: 5 });
      const ovLowerHit55 = ovBoostSearch55.find(r => r.slug === 'ov-lower');
      assert.ok(ovLowerHit55, 'Primary matching rule must be recalled');
      assert.ok(ovLowerHit55.related.includes('ov-peer'), 'related edges must be returned in search result related[]');
      assert.equal(ovLowerHit55.related.includes('ov-target-ws'), false, 'overrides edges must not leak into search result related[]');

      // 55.9 Drift detector multi-team shadowing & system config path exclusion
      const driftMultiStorage55 = path.join(tempRoot, 't55-drift-storage');
      const driftMultiWs55 = path.join(tempRoot, 't55-drift-ws');
      fs.mkdirSync(path.join(driftMultiWs55, '.agents', 'rules', 'memory'), { recursive: true });
      fs.mkdirSync(path.join(driftMultiStorage55, 'private'), { recursive: true });
      fs.mkdirSync(path.join(driftMultiStorage55, 'team', 'team-a'), { recursive: true });
      fs.mkdirSync(path.join(driftMultiStorage55, 'team', 'team-b'), { recursive: true });
      fs.writeFileSync(path.join(driftMultiStorage55, 'settings.json'), JSON.stringify({
        embeddingEngine: 'heuristic',
        teamRepos: [
          { slug: 'team-a', url: 'https://example.com/a.git', active: true },
          { slug: 'team-b', url: 'https://example.com/b.git', active: true }
        ]
      }), 'utf8');
      process.env.KC_STORAGE_DIR = driftMultiStorage55;
      resetDatabaseInstance();

      fs.writeFileSync(path.join(driftMultiStorage55, 'team', 'team-a', 'shared-rule.md'), '---\nname: shared-rule\ndomain: tooling\ntype: convention\ndescription: When selecting Node package manager\nverified: 2026-04-01\n---\n# Shared Rule A\nAlways use pnpm. Check /etc/nginx/nginx.conf on production hosts.\n', 'utf8');
      fs.writeFileSync(path.join(driftMultiStorage55, 'team', 'team-b', 'shared-rule.md'), '---\nname: shared-rule\ndomain: tooling\ntype: convention\ndescription: Legacy shadowed rule\nverified: 2026-04-01\n---\n# Shared Rule B\nLegacy copy.\n', 'utf8');
      fs.writeFileSync(path.join(driftMultiWs55, '.agents', 'rules', 'memory', 'ws-npm-rule.md'), '---\nname: ws-npm-rule\ndomain: tooling\ntype: convention\ndescription: When selecting Node package manager\nverified: 2026-04-01\n---\n# WS NPM Rule\nAlways use npm.\n', 'utf8');

      const driftMultiRes55 = detectContradictionsAndDrift(driftMultiWs55);
      assert.ok(
        driftMultiRes55.overlapping_pairs.some(c =>
          (c.slug_a === 'shared-rule' && c.slug_b === 'ws-npm-rule') ||
          (c.slug_b === 'shared-rule' && c.slug_a === 'ws-npm-rule')
        ),
        'Shadowed team-b:shared-rule must not suppress overlap detection on active team-a:shared-rule'
      );
      assert.equal(
        driftMultiRes55.drifts.some(d => String(d.detail || '').includes('/etc/nginx/nginx.conf') || String(d.detail || '').includes('nginx.conf')),
        false,
        'System config path /etc/nginx/nginx.conf must not be flagged as missing workspace drift'
      );

      // 55.10 Team sync mixed-case slug & pull.js deactivated-team guard
      const caseSyncStorage55 = path.join(tempRoot, 't55-casesync-storage');
      fs.mkdirSync(path.join(caseSyncStorage55, 'private'), { recursive: true });
      fs.mkdirSync(path.join(caseSyncStorage55, 'team'), { recursive: true });
      fs.writeFileSync(path.join(caseSyncStorage55, 'settings.json'), JSON.stringify({
        embeddingEngine: 'heuristic',
        teamRepoUrl: 'https://example.invalid/unreachable-legacy.git',
        teamRepos: [
          { slug: 'MyTeam', url: 'https://example.invalid/myteam.git', active: true }
        ]
      }), 'utf8');
      process.env.KC_STORAGE_DIR = caseSyncStorage55;
      resetDatabaseInstance();

      const deactMix55 = setTeamRepositoryActive(driftMultiWs55, { slug: 'myteam', active: false });
      assert.equal(deactMix55.active, false, 'setTeamRepositoryActive must match mixed-case slugs case-insensitively');

      const pullScript55 = path.resolve('plugins/knowledge-capture/bin/pull.js');
      const pullDeactRun55 = spawnSync(process.execPath, [pullScript55, 'team'], {
        cwd: driftMultiWs55,
        env: { ...process.env, KC_STORAGE_DIR: caseSyncStorage55 },
        encoding: 'utf8'
      });
      assert.equal(pullDeactRun55.status, 0, `pull.js team must not fall back to unreachable legacy teamRepoUrl when all teamRepos are inactive; stderr=${pullDeactRun55.stderr}`);
      assert.ok(pullDeactRun55.stdout.includes('inactive'), 'pull.js must skip legacy teamRepoUrl fallback when teamRepos array is non-empty');

      const remMix55 = removeTeamRepository(driftMultiWs55, { slug: 'MYTEAM', deleteFiles: false });
      assert.equal(remMix55.ok, true, 'removeTeamRepository must match mixed-case slugs case-insensitively');
    } finally {
      process.env.KC_STORAGE_DIR = savedStorageDir55;
      try {
        const { resetDatabaseInstance } = await import('../plugins/knowledge-capture/mcp-server/db/connection.js');
        resetDatabaseInstance();
      } catch {}
    }
  }
  console.log('  ✔ Passed: Memory plugin stabilization suite (MCP deadlock/EOF, studio keep-alive, legacyRoot, graph/tree, YAML, sentinel, DB, drift, pull) verified.\n');

  // ==========================================
  // TEST 56: Round 2 Hardening & Security Suite
  // ==========================================
  console.log('Test 56: Round 2 Hardening Suite (YAML/prototype, store scopes, sentinel ReDoS/tool_result, DB sibling isolation, Studio CORS/Host, CLAUDECODE, pull output)...');
  {
    const savedStorage56 = process.env.KC_STORAGE_DIR;
    const savedEngine56 = process.env.KC_EMBEDDING_ENGINE;
    const { parseInlineArrayOrList } = await import('../plugins/knowledge-capture/mcp-server/core/yaml-parser.js');
    const { resetDatabaseInstance, getDatabase } = await import('../plugins/knowledge-capture/mcp-server/db/connection.js');
    const { tokenizeText, flushPendingTelemetry } = await import('../plugins/knowledge-capture/mcp-server/sqlite-index.js');
    const { emitTelemetryEvent } = await import('../plugins/knowledge-capture/mcp-server/db/telemetry.js');
    const { detectHookPlatform } = await import('../plugins/knowledge-capture/bin/hook-runtime.js');

    const storage56 = path.join(tempRoot, 't56-storage');
    const ws56 = path.join(tempRoot, 't56-ws');
    fs.mkdirSync(path.join(ws56, '.agents', 'rules', 'memory'), { recursive: true });
    fs.mkdirSync(path.join(storage56, 'private'), { recursive: true });
    fs.mkdirSync(path.join(storage56, 'team'), { recursive: true });
    fs.writeFileSync(path.join(storage56, 'settings.json'), JSON.stringify({ embeddingEngine: 'heuristic', teamRepos: [] }), 'utf8');
    process.env.KC_STORAGE_DIR = storage56;
    resetDatabaseInstance();

    try {
      // 56.1 YAML parser hardening
      const protoYaml56 = '---\n__proto__:\n  polluted: true\nconstructor: evil\nname: safe-node # trailing comment\ndescription: "Preserve # inside quotes"\nrelated:\n- zero-indent-a\n- zero-indent-b\n---\n# Title\nBody text.\n';
      const parsed56 = parseYamlFrontmatter(protoYaml56);
      assert.equal(({}).polluted, undefined, 'YAML parser must block __proto__ prototype pollution');
      assert.equal(Object.prototype.hasOwnProperty.call(parsed56.frontmatter, 'constructor'), false, 'YAML parser must block constructor property');
      assert.equal(parsed56.frontmatter.name, 'safe-node', 'YAML parser must strip inline comments outside quotes');
      assert.equal(parsed56.frontmatter.description, 'Preserve # inside quotes', 'YAML parser must preserve # inside quotes');
      assert.deepEqual(parsed56.frontmatter.related, ['zero-indent-a', 'zero-indent-b'], 'YAML parser must parse zero-indent sequences');
      assert.deepEqual(parseInlineArrayOrList("[don't, can't]"), ["don't", "can't"], 'Apostrophes inside unquoted list tokens must not merge items');
      const rtOnce56 = serializeYamlFrontmatter({ name: 'nl-test', description: 'Desc' }, '# Title\nLine\n\n\n');
      const rtTwice56 = serializeYamlFrontmatter({ name: 'nl-test', description: 'Desc' }, parseYamlFrontmatter(rtOnce56).body);
      assert.equal(rtTwice56, rtOnce56, 'serializeYamlFrontmatter must preserve body newline idempotency');

      // 56.2 Memory store & team-sync hardening
      assert.throws(() => saveMemoryEntry(ws56, { layer: 'workspace', slug: 'README', description: 'bad' }), /reserved/i, 'README slug must be rejected');
      assert.throws(() => saveMemoryEntry(ws56, { layer: 'workspace', slug: 'safe-new-56', oldSlug: '../etc/passwd', description: 'bad' }), /traversal/i, 'oldSlug path traversal must throw');
      assert.equal(fs.existsSync(path.join(ws56, '.agents', 'rules', 'memory', 'safe-new-56.md')), false, 'Failing oldSlug validation must not write new file');

      saveMemoryEntry(ws56, { layer: 'private', slug: 'dual-56', description: 'Private dual', body: '# Private Dual' });
      saveMemoryEntry(ws56, { layer: 'workspace', slug: 'dual-56', description: 'Workspace dual', body: '# WS Dual' });
      saveMemoryEntry(ws56, { layer: 'workspace', slug: 'ref-ws-56', description: 'Refs dual', related: ['dual-56'], body: '# Ref' });
      deleteMemoryEntry(ws56, { layer: 'workspace', slug: 'dual-56' });
      const stillHasRef56 = parseYamlFrontmatter(fs.readFileSync(path.join(ws56, '.agents', 'rules', 'memory', 'ref-ws-56.md'), 'utf8'));
      assert.ok(stillHasRef56.frontmatter.related.includes('dual-56'), 'Deleting workspace shadow must keep references when private copy survives');
      deleteMemoryEntry(ws56, { layer: 'private', slug: 'dual-56' });
      const cleanedRef56 = parseYamlFrontmatter(fs.readFileSync(path.join(ws56, '.agents', 'rules', 'memory', 'ref-ws-56.md'), 'utf8'));
      assert.equal(cleanedRef56.frontmatter.related.includes('dual-56'), false, 'Deleting last surviving copy must clean dangling reference');

      saveMemoryEntry(ws56, { layer: 'private', slug: 'priv-holder-56', description: 'Holds ref', related: ['ws-only-old'], body: '# Priv Holder' });
      saveMemoryEntry(ws56, { layer: 'workspace', slug: 'ws-holder-56', description: 'Holds ws ref', related: ['ws-only-old'], body: '# WS Holder' });
      saveMemoryEntry(ws56, { layer: 'workspace', slug: 'ws-only-old', description: 'WS only old', body: '# WS Old' });
      saveMemoryEntry(ws56, { layer: 'workspace', slug: 'ws-only-new', oldSlug: 'ws-only-old', description: 'WS only new', body: '# WS New' });
      assert.ok(parseYamlFrontmatter(fs.readFileSync(path.join(ws56, '.agents', 'rules', 'memory', 'ws-holder-56.md'), 'utf8')).frontmatter.related.includes('ws-only-new'));
      assert.ok(parseYamlFrontmatter(fs.readFileSync(path.join(storage56, 'private', 'priv-holder-56.md'), 'utf8')).frontmatter.related.includes('ws-only-old'), 'Workspace slug rename must not mutate global private layer');

      saveMemoryEntry(ws56, { layer: 'workspace', slug: 'patch-target-56', description: 'Patch test', related: ['keep-rel-56'], body: '# Patch' });
      applyMemoryPatch(ws56, { removed_links: [{ source: 'patch-target-56', target: 'keep-rel-56', type: 'overrides' }] });
      assert.ok(parseYamlFrontmatter(fs.readFileSync(path.join(ws56, '.agents', 'rules', 'memory', 'patch-target-56.md'), 'utf8')).frontmatter.related.includes('keep-rel-56'), 'Removing missing overrides link must not remove related link');

      assert.throws(() => addTeamRepository(ws56, { slug: 'all', url: 'https://example.com/a.git' }), /reserved/i, 'Reserved slug all must be rejected');
      const team56B = addTeamRepository(ws56, { slug: 'team-56-inactive', url: 'https://example.com/t56.git' });
      execFileSync('git', ['init', '-b', 'master'], { cwd: team56B.dir, stdio: 'ignore' });
      execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/master'], { cwd: team56B.dir, stdio: 'ignore' });
      try { execFileSync('git', ['remote', 'remove', 'origin'], { cwd: team56B.dir, stdio: 'ignore' }); } catch {}
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: team56B.dir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: team56B.dir, stdio: 'ignore' });
      fs.writeFileSync(path.join(team56B.dir, 'README.md'), '# T56\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: team56B.dir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: team56B.dir, stdio: 'ignore' });
      setTeamRepositoryActive(ws56, { slug: 'team-56-inactive', active: false });
      fs.writeFileSync(path.join(storage56, 'private', 'promo-src-56.md'), '---\nname: promo-src-56\ndescription: Promo rule\nverified: 2026-04-01\n---\n# Promo\nBody\n', 'utf8');
      assert.throws(() => prepareTeamPromotion(ws56, { slug: 'promo-src-56' }), /inactive|not active/i, 'prepareTeamPromotion must reject when all configured team repos are inactive');
      setTeamRepositoryActive(ws56, { slug: 'team-56-inactive', active: true });
      const promoSafe56 = prepareTeamPromotion(ws56, { slug: 'promo-src-56', content: '# Promo\nClean content' });
      assert.ok(promoSafe56.prCommand.includes('--base master'), 'prCommand must preserve clean --base master');
      assert.ok(promoSafe56.prCommand.includes("'memory: promote promo-src-56'"), 'prCommand must single-quote title');

      fs.writeFileSync(path.join(team56B.dir, 't-a.md'), '---\nname: t-a\ndescription: Team A\nverified: 2026-04-01\n---\n# A\nTeam A\n', 'utf8');
      fs.writeFileSync(path.join(team56B.dir, 't-b.md'), '---\nname: t-b\ndescription: Team B\nverified: 2026-04-01\n---\n# B\nTeam B\n', 'utf8');
      const multiOvFile56 = path.join(storage56, 'private', 'multi-ov-56.md');
      fs.writeFileSync(multiOvFile56, '---\nname: multi-ov-56\noverrides: t-a, t-b\ndescription: Multi override\nverified: 2026-04-01\n---\n# Multi Ov\nBody\n', 'utf8');
      resolveTeamConflict(ws56, { slug: 't-a', privateSlug: 'multi-ov-56', resolution: 'adopt_team' });
      assert.equal(fs.existsSync(multiOvFile56), true, 'adopt_team on multi-override file must not delete private file');
      const remainingOv56 = parseYamlFrontmatter(fs.readFileSync(multiOvFile56, 'utf8')).frontmatter.overrides;
      assert.ok(!remainingOv56.includes('t-a') && remainingOv56.includes('t-b'), 'adopt_team must only remove resolved target slug from overrides');
      removeTeamRepository(ws56, { slug: 'team-56-inactive', cleanDisk: true });

      // 56.3 Deterministic session snapshot hardening
      const sentinelWs56 = path.join(tempRoot, 't56-sentinel-ws');
      fs.mkdirSync(sentinelWs56, { recursive: true });
      const snapRes56 = getWorkspaceSessionSnapshot(sentinelWs56);
      assert.equal(snapRes56.elicitation_prompt_recommended, false, 'Non-git clean directory must not recommend elicitation');

      // 56.4 DB / Retrieval / Embeddings / Telemetry hardening
      const subDirA56 = path.join(storage56, 'private', 'sub-a');
      const subDirB56 = path.join(storage56, 'private', 'sub-b');
      fs.mkdirSync(subDirA56, { recursive: true });
      fs.mkdirSync(subDirB56, { recursive: true });
      fs.writeFileSync(path.join(storage56, 'private', 'n-sub-a.md'), '---\nname: n-sub-a\ndomain: db\ntype: convention\ndescription: Node A peer\nverified: 2026-04-01\n---\n# Node A\n', 'utf8');
      fs.writeFileSync(path.join(storage56, 'private', 'n-sub-b.md'), '---\nname: n-sub-b\ndomain: db\ntype: convention\ndescription: Node B peer\nverified: 2026-04-01\n---\n# Node B\n', 'utf8');
      fs.writeFileSync(path.join(subDirA56, 'dup-sib-56.md'), '---\nname: dup-sib-56\ndomain: db\ntype: convention\nrelated: [n-sub-a]\ndescription: Active sibling uniquesuba56\nverified: 2026-04-01\n---\n# Active Sibling\nContains uniquesuba56.\n', 'utf8');
      fs.writeFileSync(path.join(subDirB56, 'dup-sib-56.md'), '---\nname: dup-sib-56\ndomain: db\ntype: convention\nrelated: [n-sub-b]\ndescription: Shadowed sibling uniquesubb56\nverified: 2026-04-01\n---\n# Shadowed Sibling\nContains uniquesubb56.\n', 'utf8');

      await syncSqliteIndex(ws56);
      const sibSearch56 = await searchMemoriesHybrid(ws56, 'uniquesuba56', { mode: 'hybrid' });
      const sibHit56 = sibSearch56.find(r => r.slug === 'dup-sib-56');
      assert.ok(sibHit56, 'Active sibling must be found');
      assert.deepEqual(sibHit56.related, ['n-sub-a'], 'Sibling search result must isolate related links by path/source_path');
      const sibGraph56 = getKnowledgeGraphData(ws56);
      assert.equal(sibGraph56.links.some(l => l.target === 'n-sub-b'), false, 'Clean graph must exclude links from shadowed sibling in same layer');

      const uniTokens56 = tokenizeText('Café naïve résumé — 日本語テスト');
      assert.ok(uniTokens56.includes('café') && uniTokens56.includes('日本語テスト'), 'tokenizeText must preserve Unicode characters');
      assert.equal(computeDenseCosineSimilarity([NaN, 1], [1, 1]), 0, 'computeDenseCosineSimilarity must guard NaN inputs');
      process.env.KC_EMBEDDING_ENGINE = 'onnx';
      const forced128Vec56 = await generateEmbedding('hello vector world', 128);
      assert.equal(forced128Vec56.length, 128, 'generateEmbedding must honor explicit non-384 targetDimensions');
      if (savedEngine56 === undefined) delete process.env.KC_EMBEDDING_ENGINE;
      else process.env.KC_EMBEDDING_ENGINE = savedEngine56;
      resetOnnxState();

      recordMemoryEfficacy('old-applied-56', 'applied', { workspaceRoot: ws56, layer: 'workspace' });
      const corrErr56 = correlateTestExecutionEfficacy(ws56, { command: 'npm test', exitCode: 0 });
      assert.equal(corrErr56.status, 'error', 'correlateTestExecutionEfficacy must reject omitted slugs');
      const corrRes56 = correlateTestExecutionEfficacy(ws56, { command: 'npm test', exitCode: 0, slugs: ['old-applied-56'] });
      assert.ok(corrRes56.correlatedSlugs.includes('old-applied-56'), 'Explicit slugs must be correlated cleanly');

      emitTelemetryEvent('flush-test-56', 'recall', { workspaceRoot: ws56, layer: 'workspace' });
      flushPendingTelemetry();
      const flushedRow56 = getDatabase().prepare("SELECT recalled_count FROM telemetry WHERE slug = 'flush-test-56'").get();
      assert.ok(flushedRow56 && flushedRow56.recalled_count >= 1, 'flushPendingTelemetry must synchronously flush queued telemetry');

      // 56.5 CLI / Studio / Hooks / Audit hardening
      const freshSetupStorage56 = path.join(tempRoot, 't56-fresh-setup');
      const freshBare56 = pathToFileURL((() => {
        const b = path.join(tempRoot, 't56-fresh-team.git');
        const s = path.join(tempRoot, 't56-fresh-seed');
        fs.mkdirSync(b, { recursive: true });
        fs.mkdirSync(s, { recursive: true });
        execFileSync('git', ['init', '--bare', '-b', 'main'], { cwd: b, stdio: 'ignore' });
        execFileSync('git', ['init', '-b', 'main'], { cwd: s, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: s, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: s, stdio: 'ignore' });
        fs.writeFileSync(path.join(s, 'f.md'), '# F\n', 'utf8');
        execFileSync('git', ['add', '.'], { cwd: s, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: s, stdio: 'ignore' });
        execFileSync('git', ['remote', 'add', 'origin', b], { cwd: s, stdio: 'ignore' });
        execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: s, stdio: 'ignore' });
        return b;
      })()).href;
      process.env.KC_STORAGE_DIR = freshSetupStorage56;
      const freshSetupRes56 = setupEnvironment({ teamRepoUrl: freshBare56, embeddingEngine: 'heuristic', installDependencies: false, silent: true });
      assert.equal(freshSetupRes56.settings.teamRepos.some(r => r.slug === 'default'), false, 'Fresh setupEnvironment({ teamRepoUrl }) must not create phantom default entry');
      process.env.KC_STORAGE_DIR = storage56;

      const studioSec56 = await startStudioServer(ws56, { port: 0, autoOpen: false });
      try {
        const htmlGet56 = await fetch(`${studioSec56.url}/`, { headers: { Origin: studioSec56.url } });
        assert.equal(htmlGet56.status, 200);
        assert.equal(htmlGet56.headers.get('access-control-allow-origin'), null, 'GET / must never emit Access-Control-Allow-Origin');
        await htmlGet56.text();

        const wrongPortPost56 = await fetch(`${studioSec56.url}/api/patch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://127.0.0.1:3000',
            'X-Studio-Token': studioSec56.studioToken
          },
          body: JSON.stringify({ modified_nodes: [] })
        });
        assert.equal(wrongPortPost56.status, 403, 'Studio must reject requests from different loopback port');

        const badHostStatus56 = await new Promise((resolve, reject) => {
          const parsedUrl = new URL(studioSec56.url);
          const req = http.request({
            hostname: parsedUrl.hostname,
            port: parsedUrl.port,
            path: '/api/health',
            method: 'GET',
            headers: { Host: 'evil.example.com:4242' }
          }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(badHostStatus56, 403, 'Studio must reject mismatched Host header against DNS rebinding');
      } finally {
        await studioSec56.close();
      }

      const prevCcEnv56 = process.env.CLAUDECODE;
      process.env.CLAUDECODE = '1';
      try {
        assert.deepEqual(detectHookPlatform({}), { isClaudeCode: true, isAntigravity: false }, 'detectHookPlatform must recognize real CLAUDECODE=1 env');
        assert.deepEqual(detectHookPlatform({ conversationId: 'conv-abc' }), { isClaudeCode: false, isAntigravity: true }, 'Antigravity conversationId payload must override inherited env');
      } finally {
        if (prevCcEnv56 === undefined) delete process.env.CLAUDECODE;
        else process.env.CLAUDECODE = prevCcEnv56;
      }

      const dirtyPullDir56 = path.join(tempRoot, 't56-dirty-pull');
      fs.mkdirSync(dirtyPullDir56, { recursive: true });
      execFileSync('git', ['init', '-b', 'main'], { cwd: dirtyPullDir56, stdio: 'ignore' });
      fs.writeFileSync(path.join(dirtyPullDir56, 'untracked-dirty.txt'), 'dirty', 'utf8');
      const dirtyPullCheck56 = pullSingleRepo(dirtyPullDir56, 'Dirty Test', 'https://example.com/dirty.git');
      assert.equal(dirtyPullCheck56, 1, 'Dirty repo pull must fail with exit code 1');

      const pullOutCheck56 = spawnSync(process.execPath, [
        '--input-type=module',
        '-e',
        `import { pullSingleRepo } from './plugins/knowledge-capture/bin/pull.js'; process.exit(pullSingleRepo(${JSON.stringify(dirtyPullDir56)}, 'Dirty', 'https://example.com/d.git'));`
      ], { encoding: 'utf8' });
      assert.equal(pullOutCheck56.stderr.includes('[object Object]'), false, 'pullSingleRepo must print raw dirty paths rather than [object Object]');
      assert.ok(pullOutCheck56.stderr.includes('untracked-dirty.txt'), 'pullSingleRepo must surface dirty filename');

      const outsideFile56 = path.join(tempRoot, 'outside-secret.json');
      fs.writeFileSync(outsideFile56, '{}', 'utf8');
      saveMemoryEntry(ws56, { layer: 'workspace', slug: 'trav-drift-56', description: 'Check parent config', body: 'Ensure ../outside-secret.json exists.' });
      const travDrift56 = detectContradictionsAndDrift(ws56);
      assert.ok(
        travDrift56.drifts.some(d => d.slug === 'trav-drift-56' && d.type === 'referenced_file_missing'),
        'drift-detector must reject workspace-escaping ../ file paths'
      );
    } finally {
      process.env.KC_STORAGE_DIR = savedStorage56;
      if (savedEngine56 === undefined) delete process.env.KC_EMBEDDING_ENGINE;
      else process.env.KC_EMBEDDING_ENGINE = savedEngine56;
      resetOnnxState();
      resetDatabaseInstance();
    }
  }
  console.log('  ✔ Passed: Round 2 hardening & security suite verified.\n');

  // ==========================================
  // TEST 57: Round 3 Security, Audit & Hardening Suite
  // ==========================================
  console.log('Test 57: Round 3 Security, Audit & Hardening Suite...');
  {
    const { getDatabase, resetDatabaseInstance } = await import('../plugins/knowledge-capture/mcp-server/db/connection.js');
    const savedStorage57 = process.env.KC_STORAGE_DIR;
    const savedEngine57 = process.env.KC_EMBEDDING_ENGINE;
    const storage57 = path.join(tempRoot, 't57-storage');
    const ws57 = path.join(tempRoot, 't57-ws');
    fs.mkdirSync(path.join(storage57, 'private'), { recursive: true });
    fs.mkdirSync(path.join(storage57, 'team'), { recursive: true });
    fs.mkdirSync(path.join(ws57, '.agents', 'rules', 'memory'), { recursive: true });
    fs.writeFileSync(path.join(storage57, 'settings.json'), JSON.stringify({ embeddingEngine: 'heuristic' }), 'utf8');

    process.env.KC_STORAGE_DIR = storage57;
    process.env.KC_EMBEDDING_ENGINE = 'heuristic';
    resetOnnxState();
    resetDatabaseInstance();

    try {
      // --- 57.1 Security & Containment ---
      const attackerDir57 = path.join(tempRoot, 't57-attacker');
      fs.mkdirSync(attackerDir57, { recursive: true });
      const mcpPath57 = path.resolve('plugins/knowledge-capture/mcp-server/index.js');
      const secretTranscript57 = path.join(tempRoot, 't57-secret-transcript.jsonl');
      fs.writeFileSync(secretTranscript57, JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'Always use secret-token-xyz instead of normal-auth.' }] }
      }) + '\n', 'utf8');

      const mcpRequests57 = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nonexistent_tool_57', arguments: {} } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'correlate_test_efficacy', arguments: { command: 'npm test', workspaceRoot: ws57 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'auto_elicit_session_knowledge', arguments: { workspaceRoot: ws57, transcript_path: secretTranscript57 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'render_visual_memory_studio', arguments: { workspaceRoot: ws57, mode: 'in_chat', artifactDir: attackerDir57, fileName: '../pwned.html' } } })
      ].join('\n') + '\n';

      const mcpRun57 = spawnSync(process.execPath, [mcpPath57], {
        input: mcpRequests57,
        env: { ...process.env, KC_STORAGE_DIR: storage57, KC_EMBEDDING_ENGINE: 'heuristic', ANTIGRAVITY_CONVERSATION_ID: 'conv-57-safe' },
        encoding: 'utf8',
        timeout: 15000
      });
      assert.equal(mcpRun57.status, 0, `MCP server exited non-zero: ${mcpRun57.stderr}`);
      const mcpReplies57 = mcpRun57.stdout.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
      const rUnknownTool57 = mcpReplies57.find(r => r.id === 1);
      assert.equal(rUnknownTool57?.error?.code, -32602, 'Unknown tool inside tools/call must return JSON-RPC -32602');
      const rMissingExit57 = mcpReplies57.find(r => r.id === 2);
      assert.equal(rMissingExit57?.result?.isError, true, 'correlate_test_efficacy must reject missing numeric exitCode');
      const rElicitRetired57 = mcpReplies57.find(r => r.id === 3);
      assert.equal(rElicitRetired57?.error?.code, -32602, 'Retired MCP tool auto_elicit_session_knowledge must return JSON-RPC -32602');
      assert.equal(fs.existsSync(path.join(attackerDir57, 'pwned.html')), false, 'MCP render_visual_memory_studio must ignore caller artifactDir/fileName');
      assert.equal(fs.existsSync(path.join(tempRoot, 'pwned.html')), false, 'MCP render_visual_memory_studio must never write escaped fileName');

      await assert.rejects(
        () => renderVisualMemoryStudio(ws57, { mode: 'in_chat', artifactDir: attackerDir57, fileName: '../escape.html' }),
        /Invalid Studio HTML fileName|traversal/i,
        'renderVisualMemoryStudio must reject path traversal fileName'
      );

      const extAdr57 = path.join(tempRoot, 'outside-adr-57.md');
      fs.writeFileSync(extAdr57, '# External ADR\nSecret\n', 'utf8');
      assert.throws(() => ingestTeamAdr(ws57, extAdr57, { targetLayer: 'workspace' }), /inside|outside|workspace/i, 'ingestTeamAdr must reject files outside workspace by default');
      const wsEnv57 = path.join(ws57, '.env');
      fs.writeFileSync(wsEnv57, 'SECRET=1\n', 'utf8');
      assert.throws(() => ingestTeamAdr(ws57, wsEnv57, { targetLayer: 'workspace' }), /markdown|\.md|extension/i, 'ingestTeamAdr must reject non-markdown files');
      const wsSymAdr57 = path.join(ws57, 'link-adr.md');
      try {
        fs.symlinkSync(extAdr57, wsSymAdr57);
        assert.throws(() => ingestTeamAdr(ws57, wsSymAdr57, { targetLayer: 'workspace' }), /inside|outside|workspace|symlink/i, 'ingestTeamAdr must reject symlinks pointing outside workspace');
        fs.unlinkSync(wsSymAdr57);
      } catch (err) {
        if (err.code !== 'EPERM') throw err;
      }

      const symOutside57 = path.join(tempRoot, 'outside-secret-mem.md');
      fs.writeFileSync(symOutside57, '---\nname: sym-secret\ndomain: sec\ndescription: External secret\n---\n# Secret\n', 'utf8');
      const wsSymMem57 = path.join(ws57, '.agents', 'rules', 'memory', 'sym-secret.md');
      try {
        fs.symlinkSync(symOutside57, wsSymMem57);
        const lp57 = createLayerProvider(ws57);
        assert.equal(lp57.findMemoryFile('sym-secret', 'workspace'), null, 'LayerProvider.findMemoryFile must reject symlinked memory files');
        assert.equal(getMemorySummary(ws57, { layer: 'workspace' }).includes('sym-secret'), false, 'getMemorySummary must skip symlinked memory files');
        fs.unlinkSync(wsSymMem57);
      } catch (err) {
        if (err.code !== 'EPERM') throw err;
      }

      // --- 57.2 DB, Indexer & Telemetry ---
      saveMemoryEntry(ws57, { layer: 'private', slug: 'priv-tele-57', domain: 'ops', description: 'When running ops checks', body: 'Run ops checks.' });
      const team57Dir = path.join(storage57, 'team', 'alpha-team');
      fs.mkdirSync(team57Dir, { recursive: true });
      fs.writeFileSync(path.join(team57Dir, 'team-tele-57.md'), '---\nname: team-tele-57\ndomain: ops\ntype: convention\ndescription: When deploying alpha service\nverified: 2026-04-01\n---\n# Team Tele\nDeploy safely.\n', 'utf8');
      fs.writeFileSync(path.join(storage57, 'settings.json'), JSON.stringify({
        embeddingEngine: 'heuristic',
        teamRepos: [{ slug: 'alpha-team', url: '', active: true }]
      }), 'utf8');
      await syncSqliteIndex(ws57);

      const { resolveTelemetryPartition } = await import('../plugins/knowledge-capture/mcp-server/db/telemetry.js');
      const privPartDisk57 = resolveTelemetryPartition('priv-tele-57', { workspaceRoot: ws57 }, null);
      assert.equal(privPartDisk57.layer, 'private', 'resolveTelemetryPartition must resolve private partition via found.layer without DB');
      const teamPartDisk57 = resolveTelemetryPartition('team-tele-57', { workspaceRoot: ws57, layer: 'team' }, null);
      assert.equal(teamPartDisk57.teamSlug, 'alpha-team', 'resolveTelemetryPartition must auto-resolve omitted teamSlug via LayerProvider');

      const privTeleRes57 = recordMemoryEfficacy('priv-tele-57', 'test_pass', { workspaceRoot: ws57 });
      assert.equal(privTeleRes57.layer, 'private', 'recordMemoryEfficacy must resolve private partition');
      assert.equal(privTeleRes57.test_pass_count, 1);

      const teamTeleRes57 = recordMemoryEfficacy('team-tele-57', 'test_pass', { workspaceRoot: ws57, layer: 'team' });
      assert.equal(teamTeleRes57.layer, 'team', 'recordMemoryEfficacy must preserve team layer');
      assert.equal(teamTeleRes57.team_slug, 'alpha-team', 'recordMemoryEfficacy must auto-resolve team_slug when layer="team"');
      assert.equal(teamTeleRes57.test_pass_count, 1);

      const corr57 = correlateTestExecutionEfficacy(ws57, {
        command: 'npm test',
        exitCode: 0,
        slugs: ['priv-tele-57.md', 'PRIV-TELE-57', 'priv-tele-57']
      });
      assert.equal(corr57.correlatedSlugs.length, 1, 'correlateTestExecutionEfficacy must deduplicate .md and mixed-case slugs');

      // 384-d provider cache invalidation clears other workspaces' 1536-byte inline vectors
      const otherWs57 = path.join(tempRoot, 't57-other-ws');
      fs.mkdirSync(path.join(otherWs57, '.agents', 'rules', 'memory'), { recursive: true });
      saveMemoryEntry(otherWs57, { layer: 'workspace', slug: 'other-ws-vec-57', domain: 'db', description: 'Other workspace rule', body: 'Use indexes.' });
      process.env.KC_EMBEDDING_ENGINE = 'onnx';
      resetOnnxState();
      await syncSqliteIndex(otherWs57);
      const db57 = getDatabase();
      const fake384 = Buffer.alloc(384 * 4);
      db57.prepare(`UPDATE memories SET trigger_vector = ?, content_vector = ?, entity_vector = ? WHERE slug = 'other-ws-vec-57'`).run(fake384, fake384, fake384);
      const curProv57 = db57.prepare(`SELECT val FROM meta WHERE key = 'embedding_provider_384'`).get()?.val;
      const oppProv57 = curProv57 === 'onnx-384' ? 'heuristic-384' : 'onnx-384';
      db57.prepare(`INSERT OR REPLACE INTO meta (key, val) VALUES ('embedding_provider_384', ?)`).run(oppProv57);
      await syncSqliteIndex(ws57);
      const otherRow57 = db57.prepare(`SELECT trigger_vector FROM memories WHERE slug = 'other-ws-vec-57'`).get();
      assert.equal(otherRow57.trigger_vector, null, '384-d provider change must clear stale 1536-byte inline vectors in other workspaces too');
      process.env.KC_EMBEDDING_ENGINE = 'heuristic';
      resetOnnxState();

      // --- 57.3 Retrieval, Drift, Dream & Archeology ---
      saveMemoryEntry(ws57, {
        layer: 'workspace',
        slug: 'unicode-db-57',
        domain: 'database',
        description: 'データベース最適化と日本語ルールを確認する時',
        body: 'PostgreSQLのデータベース最適化ではEXPLAIN ANALYZEを使用してください。'
      });
      await syncSqliteIndex(ws57);
      const uniSearch57 = await searchMemoriesHybrid(ws57, 'データベース最適化', { mode: 'lexical', limit: 5 });
      assert.ok(uniSearch57.some(r => r.slug === 'unicode-db-57'), 'Unicode FTS5 query must retrieve non-Latin memories');

      // Missing description must not trigger false contradictions or dream mega-clusters
      const cleanAuditWs57 = path.join(tempRoot, 't57-audit-ws');
      const cleanMemDir57 = path.join(cleanAuditWs57, '.agents', 'rules', 'memory');
      fs.mkdirSync(cleanMemDir57, { recursive: true });
      fs.writeFileSync(path.join(cleanMemDir57, 'nodesc-a.md'), '---\nname: nodesc-a\ndomain: misc\ntype: convention\nverified: 2026-04-01\n---\n# Rule A\nAlways use pnpm for scripts.\n', 'utf8');
      fs.writeFileSync(path.join(cleanMemDir57, 'nodesc-b.md'), '---\nname: nodesc-b\ndomain: misc\ntype: convention\nverified: 2026-04-01\n---\n# Rule B\nNever use yarn for scripts.\n', 'utf8');
      fs.writeFileSync(path.join(cleanMemDir57, 'neg-comma.md'), '---\nname: neg-comma\ndomain: tooling\ntype: convention\ndescription: Package manager policy\nverified: 2026-04-01\n---\n# Policy\nNever use npm, yarn, or bun in CI. Scale worker node 12 instances for batch jobs.\n', 'utf8');
      fs.writeFileSync(path.join(cleanMemDir57, 'redos-path.md'), `---\nname: redos-path\ndomain: perf\ntype: convention\ndescription: Path stress check\nverified: 2026-04-01\n---\n# Perf\n${'a/'.repeat(5000)}x\n`, 'utf8');
      fs.writeFileSync(path.join(cleanAuditWs57, 'package.json'), JSON.stringify({ name: 'audit-57', engines: { node: '>=22.0.0' } }), 'utf8');

      const t0Drift57 = Date.now();
      const driftRes57 = detectContradictionsAndDrift(cleanAuditWs57);
      const driftElapsed57 = Date.now() - t0Drift57;
      assert.ok(driftElapsed57 < 500, `drift-detector must avoid ReDoS (took ${driftElapsed57}ms)`);
      assert.equal(
        driftRes57.overlapping_pairs.some(c => (c.slug_a === 'nodesc-a' && c.slug_b === 'nodesc-b') || (c.slug_a === 'nodesc-b' && c.slug_b === 'nodesc-a')),
        false,
        'Entries without description must not produce false overlap pairs via default fallback'
      );
      assert.equal(
        driftRes57.drifts.some(d => d.slug === 'neg-comma' && d.type === 'runtime_engine_drift'),
        false,
        'Non-runtime phrasing "worker node 12" must not trigger runtime_engine_drift'
      );

      // Dream layer separation & related preservation (no mechanical targetSlug)
      const dreamWs57 = path.join(tempRoot, 't57-dream-ws');
      fs.mkdirSync(path.join(dreamWs57, '.agents', 'rules', 'memory'), { recursive: true });
      saveMemoryEntry(dreamWs57, { layer: 'workspace', slug: 'k8s-cpu-57', domain: 'k8s', description: 'When configuring Kubernetes pod CPU resource limits and requests', related: ['cluster-ops'], body: 'Always set Kubernetes pod CPU requests and limits.' });
      saveMemoryEntry(dreamWs57, { layer: 'workspace', slug: 'k8s-mem-57', domain: 'k8s', description: 'When configuring Kubernetes pod memory resource limits and requests', related: ['oom-guard'], body: 'Always set Kubernetes pod memory requests and limits.' });
      saveMemoryEntry(dreamWs57, { layer: 'workspace', slug: 'k8s-consolidated-guidelines', domain: 'k8s', description: 'Unrelated DNS ingress routing guide', body: 'Configure ingress controller TLS certificates.' });
      saveMemoryEntry(dreamWs57, { layer: 'private', slug: 'k8s-priv-57', domain: 'k8s', description: 'When configuring Kubernetes pod CPU resource limits and requests', body: 'Personal Kubernetes pod CPU request notes.' });
      const dream57 = await dreamMemoryConsolidation(dreamWs57, { domain: 'k8s', threshold: 0.4 });
      const wsCluster57 = dream57.clusters.find(c => c.memberSlugs.includes('k8s-cpu-57'));
      assert.ok(wsCluster57, 'Dream synthesizer must cluster similar workspace entries');
      assert.equal(wsCluster57.layer, 'workspace', 'Dream synthesizer must scope cluster to workspace layer');
      assert.equal(wsCluster57.memberSlugs.includes('k8s-priv-57'), false, 'Dream synthesizer must not mix workspace and private writable entries in one cluster');
      assert.equal('targetSlug' in wsCluster57, false, 'Dream clustering must defer targetSlug naming to host agent');
      assert.ok(wsCluster57.related.includes('cluster-ops') && wsCluster57.related.includes('oom-guard'), 'Dream synthesizer must preserve union of related links');

      // Archeology on 0-commit repo & nested subdir
      const emptyGit57 = path.join(tempRoot, 't57-empty-git');
      const emptySub57 = path.join(emptyGit57, 'packages', 'sub');
      fs.mkdirSync(emptySub57, { recursive: true });
      execFileSync('git', ['init', '-b', 'main'], { cwd: emptyGit57, stdio: 'ignore' });
      const archEmpty57 = mineGitHistoryMemories(emptySub57);
      assert.equal(archEmpty57.status, 'SUCCESS', 'Archeology must handle 0-commit git repo in nested subdir cleanly');
      assert.equal(archEmpty57.commits_analyzed, 0);

      // --- 57.4 Core, YAML, Promotion, Conflict & Sync ---
      const crlfRoundTrip57 = parseYamlFrontmatter(
        serializeYamlFrontmatter({
          name: 'yaml-57',
          domain: 'core',
          created: new Date('2026-04-01T00:00:00.000Z'),
          meta: {},
          notes: 'line1\r\nline2\r\n\r\n'
        }, '# Body')
      );
      assert.equal(crlfRoundTrip57.frontmatter.created, '2026-04-01', 'YAML must serialize Date cleanly instead of empty object');
      assert.deepEqual(crlfRoundTrip57.frontmatter.meta, {}, 'YAML must round-trip empty {} object');
      assert.equal(crlfRoundTrip57.frontmatter.notes, 'line1\r\nline2\r\n\r\n', 'YAML must losslessly round-trip multiple CRLF trailing newlines');

      const complexYaml57 = parseYamlFrontmatter([
        '---',
        'name: complex-57',
        'related: [',
        '  alpha,',
        '  beta',
        ']',
        'description: |2',
        '  indented block',
        '  line two',
        'meta:',
        '  key:',
        '    nested-val',
        '---',
        '# Body'
      ].join('\n'));
      assert.deepEqual(complexYaml57.frontmatter.related, ['alpha', 'beta'], 'YAML must parse multiline flow arrays');
      assert.equal(complexYaml57.frontmatter.description, 'indented block\nline two', 'YAML must parse |2 indent-indicator block scalars');
      assert.equal(complexYaml57.frontmatter.meta.key, 'nested-val', 'YAML must parse submap empty-key + indented scalar');

      // Legacy root 'default' team repo must not self-exclude
      const legacyStorage57 = path.join(tempRoot, 't57-legacy-storage');
      fs.mkdirSync(path.join(legacyStorage57, 'private'), { recursive: true });
      fs.mkdirSync(path.join(legacyStorage57, 'team', 'default'), { recursive: true });
      fs.writeFileSync(path.join(legacyStorage57, 'team', 'default', 'legacy-rule.md'), '---\nname: legacy-rule\ndomain: core\ndescription: Legacy rule\n---\n# Legacy\n', 'utf8');
      fs.writeFileSync(path.join(legacyStorage57, 'settings.json'), JSON.stringify({
        embeddingEngine: 'heuristic',
        teamRepos: [{ slug: 'default', url: '', active: true, _legacyRoot: true }]
      }), 'utf8');
      process.env.KC_STORAGE_DIR = legacyStorage57;
      resetDatabaseInstance();
      const legacyTeamList57 = getTeamRepositories(ws57);
      assert.equal(legacyTeamList57.find(r => r.slug === 'default')?.entriesCount, 1, '_legacyRoot default repo must not self-exclude its own default/ directory');

      // Untracked-branch first pull + prepareTeamPromotion HOME="/" & foo.lock.
      const bareRemote57 = path.join(tempRoot, 't57-bare-remote.git');
      const seedClone57 = path.join(tempRoot, 't57-seed-clone');
      execFileSync('git', ['init', '--bare', '-b', 'main', bareRemote57], { stdio: 'ignore' });
      execFileSync('git', ['init', '-b', 'main', seedClone57], { stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: seedClone57, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: seedClone57, stdio: 'ignore' });
      fs.writeFileSync(path.join(seedClone57, 'init.md'), '---\nname: init\ndomain: core\ndescription: Initial\n---\n# Init\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: seedClone57, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: seedClone57, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', 'origin', bareRemote57], { cwd: seedClone57, stdio: 'ignore' });
      execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedClone57, stdio: 'ignore' });

      const teamSyncDir57 = path.join(storage57, 'team', 'sync-repo-57');
      fs.mkdirSync(teamSyncDir57, { recursive: true });
      execFileSync('git', ['init', '-b', 'main'], { cwd: teamSyncDir57, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: teamSyncDir57, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: teamSyncDir57, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', 'origin', bareRemote57], { cwd: teamSyncDir57, stdio: 'ignore' });

      process.env.KC_STORAGE_DIR = storage57;
      fs.writeFileSync(path.join(storage57, 'settings.json'), JSON.stringify({
        embeddingEngine: 'heuristic',
        teamRepos: [
          { slug: 'alpha-team', url: '', active: true },
          { slug: 'sync-repo-57', url: bareRemote57, active: true }
        ]
      }), 'utf8');
      resetDatabaseInstance();

      const firstPull57 = syncMemoryLayer(ws57, { layer: 'sync-repo-57' });
      assert.equal(firstPull57.team.repos[0]?.success, true, 'syncMemoryLayer must pull untracked local branch on first pull');
      assert.equal(fs.existsSync(path.join(teamSyncDir57, 'init.md')), true, 'First untracked pull must populate remote files');

      const prevHome57 = process.env.HOME;
      process.env.HOME = '/';
      try {
        const promo57 = prepareTeamPromotion(ws57, {
          slug: 'foo.lock.',
          teamSlug: 'sync-repo-57',
          content: '# Rule\nKeep /usr/local/bin/tool intact.',
          frontmatter: { domain: 'ops', description: 'Lock test' }
        });
        assert.equal(promo57.branch.endsWith('.lock'), false, 'prepareTeamPromotion must strip .lock suffix after trailing dots');
        const promoBody57 = fs.readFileSync(promo57.stagedFile, 'utf8');
        assert.ok(promoBody57.includes('/usr/local/bin/tool'), 'HOME="/" must not corrupt slash paths during promotion scrubbing');
      } finally {
        process.env.HOME = prevHome57;
      }

      // resolveTeamConflict explicit missing privateSlug throws; merge_both maps trigger -> description
      assert.throws(
        () => resolveTeamConflict(ws57, { slug: 'team-tele-57', privateSlug: 'nonexistent-priv-57', resolution: 'adopt_team' }),
        /not found|does not exist/i,
        'resolveTeamConflict must throw when explicit privateSlug is missing'
      );
      saveMemoryEntry(ws57, { layer: 'private', slug: 'conflict-priv-57', domain: 'ops', description: 'Old desc', body: 'Old body' });
      const mergeConf57 = resolveTeamConflict(ws57, {
        slug: 'team-tele-57',
        privateSlug: 'conflict-priv-57',
        resolution: 'merge_both',
        mergedContent: 'Merged body content',
        mergedFrontmatter: { trigger: 'Updated trigger via alias' }
      });
      assert.equal(mergeConf57.ok, true);
      const mergedDisk57 = parseYamlFrontmatter(fs.readFileSync(path.join(storage57, 'private', 'conflict-priv-57.md'), 'utf8'));
      assert.equal(mergedDisk57.frontmatter.description, 'Updated trigger via alias', 'merge_both must map trigger alias to description');

      // session-sentinel deterministic snapshot check on ws57
      const snap57 = getWorkspaceSessionSnapshot(ws57);
      assert.equal(typeof snap57.recent_memory_captures, 'number');

      // --- 57.5 Graph, Studio & CLIs ---
      const graphWs57 = path.join(tempRoot, 't57-graph-ws');
      fs.mkdirSync(path.join(graphWs57, '.agents', 'rules', 'memory'), { recursive: true });
      saveMemoryEntry(graphWs57, { layer: 'workspace', slug: 'ws-overrider', domain: 'ops', description: 'Overrides team rule', overrides: ['team-tele-57'], body: 'Workspace override' });
      saveMemoryEntry(graphWs57, { layer: 'workspace', slug: 'ws-linker', domain: 'ops', description: 'Links to overridden rule', related: ['team-tele-57'], body: 'Related to team-tele-57' });
      const g57 = getKnowledgeGraphData(graphWs57);
      assert.equal(g57.brokenLinks.some(b => b.type === 'overrides' && b.target === 'team-tele-57'), false, 'Valid cross-layer override must not be reported as brokenLink');
      assert.ok(Array.isArray(g57.overrideLinks) && g57.overrideLinks.some(o => o.target === 'team-tele-57'), 'Valid cross-layer override must appear in overrideLinks');
      assert.ok(g57.links.some(l => l.target === 'ws-overrider' && l.type === 'related'), 'related link targeting overridden slug must redirect to active overriding node');

      // Studio HTTP server: Chromium file:// cross-site preflight+POST, Host validation, CSP, 0.0.0.0 URL
      const studio57 = await startStudioServer(graphWs57, { host: '0.0.0.0', port: 0, autoOpen: false });
      try {
        assert.ok(studio57.url.startsWith('http://127.0.0.1:'), `host 0.0.0.0 must expose routable 127.0.0.1 URL, got ${studio57.url}`);

        const rawReq57 = (method, reqPath, headers = {}, body = '') => new Promise((resolve, reject) => {
          const req = http.request({ hostname: '127.0.0.1', port: studio57.port, method, path: reqPath, headers }, (res) => {
            let data = '';
            res.on('data', c => { data += c; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
          });
          req.on('error', reject);
          if (body) req.write(body);
          req.end();
        });

        const htmlRes57 = await rawReq57('GET', '/');
        assert.equal(htmlRes57.status, 200);
        assert.ok(htmlRes57.headers['content-security-policy'], 'Studio HTML must include Content-Security-Policy header');

        const preflightOk57 = await rawReq57('OPTIONS', '/api/patch', {
          Origin: 'null',
          'Sec-Fetch-Site': 'cross-site',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type, x-studio-token'
        });
        assert.equal(preflightOk57.status, 204, 'Chromium file:// preflight with x-studio-token must return 204');
        assert.equal(preflightOk57.headers['access-control-allow-origin'], 'null');

        const patchOk57 = await rawReq57('POST', '/api/patch', {
          'Content-Type': 'application/json',
          Origin: 'null',
          'Sec-Fetch-Site': 'cross-site',
          'X-Studio-Token': studio57.studioToken
        }, JSON.stringify({ modified_nodes: [], added_links: [], removed_links: [] }));
        assert.equal(patchOk57.status, 200, 'Chromium file:// POST /api/patch with Origin: null and valid token must succeed');
        assert.equal(patchOk57.headers['access-control-allow-origin'], 'null');

        const badHostQ57 = await rawReq57('GET', '/api/health', { Host: '127.0.0.1?evil' });
        assert.equal(badHostQ57.status, 403, 'Host header with ? query must return 403');
        const badHost80_57 = await rawReq57('GET', '/api/health', { Host: 'localhost:80' });
        assert.equal(badHost80_57.status, 403, 'Host header with mismatched default port :80 must return 403');
        const net = await import('node:net');
        const emptyHostStatus57 = await new Promise((resolve, reject) => {
          const sock = net.createConnection({ host: '127.0.0.1', port: studio57.port }, () => {
            sock.write('GET /api/health HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n');
          });
          let resp = '';
          sock.on('data', c => { resp += c.toString('utf8'); });
          sock.on('end', () => resolve(resp.split('\r\n')[0] || ''));
          sock.on('error', reject);
        });
        assert.ok(emptyHostStatus57.includes('403') || emptyHostStatus57.includes('400'), `Empty Host header must be rejected, got: ${emptyHostStatus57}`);
      } finally {
        await studio57.close();
      }

      // CLIs: status.js --workspace --json, setup.js validation, session-end.js Antigravity error JSON
      const statusBad57 = spawnSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/status.js'), '--workspace', '--json'], { encoding: 'utf8' });
      assert.equal(statusBad57.status, 1, 'status.js --workspace --json must fail instead of treating --json as path');

      const setupBadEngine57 = spawnSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/setup.js'), '--no-install', '--embedding-engine', 'bogus'], {
        env: { ...process.env, KC_STORAGE_DIR: storage57 },
        encoding: 'utf8'
      });
      assert.notEqual(setupBadEngine57.status, 0, 'setup.js must reject invalid --embedding-engine values');

      const setupGhostTeam57 = spawnSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/setup.js'), '--no-install', '--deactivate-team', 'ghost-team-57'], {
        env: { ...process.env, KC_STORAGE_DIR: storage57 },
        encoding: 'utf8'
      });
      assert.notEqual(setupGhostTeam57.status, 0, 'setup.js must reject unknown --deactivate-team slug');

      const sessionEndAg57 = spawnSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/session-end.js')], {
        input: JSON.stringify({ conversationId: 'conv-57-end', workspaceRoot: ws57 }),
        env: { ...process.env, KC_STORAGE_DIR: storage57 },
        encoding: 'utf8'
      });
      assert.equal(sessionEndAg57.status, 0);
      assert.doesNotThrow(() => JSON.parse(sessionEndAg57.stdout.trim()), 'session-end.js must emit valid JSON for Antigravity');

      // 57.6 Vendor bundle parity & standards-compliant YAML 1.2 support
      const vendorCheck57 = spawnSync(process.execPath, [path.resolve('bin/build-vendor.js'), '--check'], { encoding: 'utf8' });
      assert.equal(vendorCheck57.status, 0, `bin/build-vendor.js --check must pass: ${vendorCheck57.stderr}`);

      const deepYaml57 = parseYamlFrontmatter([
        '---',
        'name: deep-yaml-57',
        'defaults: &def',
        '  owner: platform',
        '  nested:',
        '    tier: gold',
        '    tags: [a, b]',
        'service:',
        '  config: *def',
        '  keepBlock: |+',
        '    line1',
        '',
        '---',
        '# Body'
      ].join('\n'));
      assert.equal(deepYaml57.frontmatter.service?.config?.nested?.tier, 'gold', 'Vendored js-yaml must support deep nested maps and YAML anchors/aliases');
      assert.deepEqual(deepYaml57.frontmatter.service?.config?.nested?.tags, ['a', 'b']);
      assert.equal(deepYaml57.frontmatter.service?.keepBlock, 'line1\n\n', 'Vendored js-yaml must preserve explicit |+ keep chomping');

      // 57.7 Vendored MCP SDK + Zod runtime schema validation & util.parseArgs CLIs
      const vendorManifest57 = JSON.parse(
        fs.readFileSync(path.resolve('plugins/knowledge-capture/mcp-server/vendor/vendor-manifest.json'), 'utf8')
      );
      const mcpSdkEntry57 = vendorManifest57.bundles.find(b => b.id === 'mcp-sdk');
      assert.ok(mcpSdkEntry57 && mcpSdkEntry57.packages['@modelcontextprotocol/sdk'] && mcpSdkEntry57.packages.zod, 'vendor-manifest.json must track mcp-sdk (@modelcontextprotocol/sdk + zod)');

      const mcpZodInput57 = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_memories', arguments: { query: 'test', limit: 'not-a-number', workspaceRoot: ws57 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'render_visual_memory_studio', arguments: { mode: 'bogus-mode', workspaceRoot: ws57 } } })
      ].join('\n') + '\n';
      const mcpZodRun57 = spawnSync(process.execPath, [mcpPath57], {
        input: mcpZodInput57,
        env: { ...process.env, KC_STORAGE_DIR: storage57, KC_EMBEDDING_ENGINE: 'heuristic' },
        encoding: 'utf8',
        timeout: 15000
      });
      assert.equal(mcpZodRun57.status, 0, `MCP Zod validation run failed: ${mcpZodRun57.stderr}`);
      const mcpZodLines57 = mcpZodRun57.stdout.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
      const toolsList57 = mcpZodLines57.find(r => r.id === 1)?.result?.tools || [];
      assert.equal(toolsList57.length, 23, 'MCP tools/list must expose all 23 registered deterministic tools');
      for (const toolDef of toolsList57) {
        assert.equal(toolDef.inputSchema?.type, 'object', `Tool ${toolDef.name} inputSchema must be a valid JSON Schema object`);
        assert.equal(toolDef.inputSchema?.$schema, undefined, `Tool ${toolDef.name} inputSchema must omit $schema header`);
      }
      const badLimitRes57 = mcpZodLines57.find(r => r.id === 2)?.result;
      assert.equal(badLimitRes57?.isError, true, 'Zod validation must reject non-numeric limit in search_memories');
      const badModeRes57 = mcpZodLines57.find(r => r.id === 3)?.result;
      assert.equal(badModeRes57?.isError, true, 'Zod validation must reject invalid enum mode in render_visual_memory_studio');

      // util.parseArgs CLI checks across studio.js, status.js, pull.js
      const parsedStudio57 = parseCliArgs([`--workspace=${ws57}`, '--port=0', '--no-open', '--strict-port']);
      assert.equal(parsedStudio57.workspace, path.resolve(ws57));
      assert.equal(parsedStudio57.port, 0);
      assert.equal(parsedStudio57.autoOpen, false);
      assert.equal(parsedStudio57.strictPort, true);
      assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown option|Unknown flag/i);

      const statusInline57 = spawnSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/status.js'), `--workspace=${ws57}`, '--json'], {
        env: { ...process.env, KC_STORAGE_DIR: storage57 },
        encoding: 'utf8'
      });
      assert.equal(statusInline57.status, 0, `status.js --workspace=<path> --json failed: ${statusInline57.stderr}`);
      assert.doesNotThrow(() => JSON.parse(statusInline57.stdout), 'status.js --json must emit valid JSON');

      const pullBadFlag57 = spawnSync(process.execPath, [path.resolve('plugins/knowledge-capture/bin/pull.js'), '--bogus-flag'], {
        env: { ...process.env, KC_STORAGE_DIR: storage57 },
        encoding: 'utf8'
      });
      assert.equal(pullBadFlag57.status, 1, 'pull.js must reject unknown flags via util.parseArgs');
    } finally {
      process.env.KC_STORAGE_DIR = savedStorage57;
      if (savedEngine57 === undefined) delete process.env.KC_EMBEDDING_ENGINE;
      else process.env.KC_EMBEDDING_ENGINE = savedEngine57;
      resetOnnxState();
      resetDatabaseInstance();
    }
  }
  console.log('  ✔ Passed: Round 3 security, audit & hardening suite verified.\n');

  // ==========================================
  // TEST 58: Non-Blocking ONNX Runtime Background Auto-Installer
  // ==========================================
  console.log('Test 58: Non-Blocking ONNX Runtime Background Auto-Installer (Safeguards, Lock, Cooldown, Worker & Chat Notice)...');
  {
    const {
      ONNX_LOCK_FILENAME,
      ONNX_FAIL_FILENAME,
      LOCK_STALE_MS,
      FAILURE_COOLDOWN_MS,
      NPM_INSTALL_ARGS,
      isOnnxAutoInstallDisabled,
      getOnnxInstallLockState,
      isWithinFailureCooldown,
      evaluateOnnxBootstrapNeed,
      formatOnnxInstallNotice,
      triggerOnnxBackgroundInstall,
      runOnnxInstallWorker
    } = await import('../plugins/knowledge-capture/bin/onnx-bootstrap.js');
    const { isOnnxPackageAvailable } = await import('../plugins/knowledge-capture/mcp-server/embeddings/onnx-provider.js');

    const onnxTestRoot = path.join(tempRoot, 'onnx-bootstrap-58');
    const mockPluginRoot = path.join(onnxTestRoot, 'plugin');
    const mockMcpDir = path.join(mockPluginRoot, 'mcp-server');
    const mockStorageDir = path.join(onnxTestRoot, 'storage');
    fs.mkdirSync(mockMcpDir, { recursive: true });
    fs.mkdirSync(mockStorageDir, { recursive: true });
    fs.writeFileSync(path.join(mockMcpDir, 'package.json'), JSON.stringify({ name: 'mock-mcp', optionalDependencies: { '@xenova/transformers': '^2.17.2' } }), 'utf8');

    // 58.1 Pure opt-out & heuristic preference queries
    assert.equal(isOnnxAutoInstallDisabled({}, {}), false);
    assert.equal(isOnnxAutoInstallDisabled({ embeddingEngine: 'heuristic' }, {}), true);
    assert.equal(isOnnxAutoInstallDisabled({ onnxAutoInstall: false }, {}), true);
    assert.equal(isOnnxAutoInstallDisabled({}, { KC_EMBEDDING_ENGINE: 'heuristic' }), true);
    assert.equal(isOnnxAutoInstallDisabled({}, { KC_ONNX_AUTO_INSTALL: '0' }), true);
    assert.equal(isOnnxAutoInstallDisabled({}, { KC_ONNX_AUTO_INSTALL: 'false' }), true);

    // 58.2 Pure decision evaluation (skip / in_progress / install)
    const now58 = 1_800_000_000_000;
    assert.equal(
      evaluateOnnxBootstrapNeed({ pluginRoot: mockPluginRoot, storageDir: mockStorageDir, env: {}, isInstalledFn: () => true, now: now58 }).action,
      'skip'
    );
    assert.equal(
      evaluateOnnxBootstrapNeed({ pluginRoot: mockPluginRoot, storageDir: mockStorageDir, settings: { embeddingEngine: 'heuristic' }, env: {}, isInstalledFn: () => false, now: now58 }).reason,
      'disabled'
    );

    const failPath58 = path.join(mockStorageDir, ONNX_FAIL_FILENAME);
    fs.writeFileSync(failPath58, JSON.stringify({ failedAt: now58 - 60_000, reason: 'offline' }), 'utf8');
    assert.equal(isWithinFailureCooldown(failPath58, now58), true);
    assert.equal(
      evaluateOnnxBootstrapNeed({ pluginRoot: mockPluginRoot, storageDir: mockStorageDir, env: {}, isInstalledFn: () => false, now: now58 }).reason,
      'failure_cooldown'
    );
    // After 24h cooldown elapses, install is permitted again
    assert.equal(
      evaluateOnnxBootstrapNeed({ pluginRoot: mockPluginRoot, storageDir: mockStorageDir, env: {}, isInstalledFn: () => false, now: now58 + FAILURE_COOLDOWN_MS + 1000 }).action,
      'install'
    );
    fs.unlinkSync(failPath58);

    // Stale lock (dead PID or expired timestamp) must be treated as stale and allow install
    const lockPath58 = path.join(mockStorageDir, ONNX_LOCK_FILENAME);
    fs.writeFileSync(lockPath58, JSON.stringify({ pid: 999999, startedAt: now58 - LOCK_STALE_MS - 1000 }), 'utf8');
    assert.equal(getOnnxInstallLockState(lockPath58, now58, () => true).stale, true);
    assert.equal(
      evaluateOnnxBootstrapNeed({ pluginRoot: mockPluginRoot, storageDir: mockStorageDir, env: {}, isInstalledFn: () => false, now: now58, isAliveFn: () => true }).action,
      'install'
    );

    // 58.3 Detached non-blocking spawn + lockfile concurrency + user-facing chat notice
    let spawnCalls = [];
    let unrefCalled = false;
    const mockSpawn = (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      return { pid: process.pid, unref: () => { unrefCalled = true; } };
    };

    const startRes58 = triggerOnnxBackgroundInstall({
      pluginRoot: mockPluginRoot,
      storageDir: mockStorageDir,
      settings: {},
      env: {},
      isInstalledFn: () => false,
      spawnFn: mockSpawn,
      now: now58,
      isAliveFn: () => true
    });
    assert.equal(startRes58.status, 'started');
    assert.equal(spawnCalls.length, 1, 'Must spawn exactly one detached background worker');
    assert.equal(spawnCalls[0].cmd, process.execPath);
    assert.ok(spawnCalls[0].args.includes('--run-install'));
    assert.equal(spawnCalls[0].opts.detached, true, 'Worker must be detached');
    assert.equal(spawnCalls[0].opts.stdio, 'ignore', 'Worker stdio must be ignored');
    assert.equal(spawnCalls[0].opts.windowsHide, true, 'Worker must set windowsHide: true');
    assert.equal(unrefCalled, true, 'Worker must call child.unref() so SessionStart exits immediately');
    assert.ok(fs.existsSync(lockPath58), 'Lockfile must be written on start');
    assert.ok(startRes58.notice.includes('in the next session'), 'Notice must inform user ONNX will be available in the next session');
    assert.ok(startRes58.notice.includes('Display in Chat'), 'Notice must direct agent to display message in chat');
    assert.equal(formatOnnxInstallNotice('skipped'), '');

    // Concurrent second startup while lock is active must NOT spawn a second worker
    const concurrentRes58 = triggerOnnxBackgroundInstall({
      pluginRoot: mockPluginRoot,
      storageDir: mockStorageDir,
      settings: {},
      env: {},
      isInstalledFn: () => false,
      spawnFn: mockSpawn,
      now: now58 + 1000,
      isAliveFn: () => true
    });
    assert.equal(concurrentRes58.status, 'in_progress');
    assert.equal(spawnCalls.length, 1, 'Concurrent startup must not spawn duplicate npm install');
    assert.ok(concurrentRes58.notice.includes('in the next session'));

    // 58.4 Worker execution: success path (passes --no-package-lock, clears lock & stale fail, pre-warms model)
    let workerExecArgs = null;
    let warmed58 = false;
    fs.writeFileSync(failPath58, JSON.stringify({ failedAt: now58 - 1000, reason: 'old' }), 'utf8');
    const workerOk58 = await runOnnxInstallWorker({
      mcpServerDir: mockMcpDir,
      storageDir: mockStorageDir,
      execFn: (cmd, args, opts) => {
        workerExecArgs = { cmd, args, opts };
        return { status: 0 };
      },
      warmModelFn: async () => { warmed58 = true; },
      now: now58
    });
    assert.equal(workerOk58.ok, true);
    assert.deepEqual(workerExecArgs.args, NPM_INSTALL_ARGS, 'Worker must pass --no-package-lock --no-audit --no-fund --omit=dev');
    assert.equal(workerExecArgs.opts.windowsHide, true);
    assert.equal(warmed58, true, 'Worker must pre-warm ONNX model cache on successful npm install');
    assert.equal(fs.existsSync(lockPath58), false, 'Worker must remove lockfile on completion');
    assert.equal(fs.existsSync(failPath58), false, 'Worker must clear stale failure cooldown on success');

    // 58.5 Worker execution: failure path records cooldown and cleans up lock
    const workerFail58 = await runOnnxInstallWorker({
      mcpServerDir: mockMcpDir,
      storageDir: mockStorageDir,
      execFn: () => ({ status: 1 }),
      now: now58
    });
    assert.equal(workerFail58.ok, false);
    assert.equal(fs.existsSync(lockPath58), false, 'Worker must remove lockfile even after failure');
    assert.equal(fs.existsSync(failPath58), true, 'Worker must write failure cooldown file on non-zero exit');
    assert.equal(isWithinFailureCooldown(failPath58, now58 + 5000), true);

    // 58.6 isOnnxPackageAvailable returns boolean without throwing
    assert.equal(typeof isOnnxPackageAvailable(), 'boolean');
  }
  console.log('  ✔ Passed: Non-blocking ONNX background auto-installer safeguards, lockfile, cooldown, worker, and chat notice verified.\n');

  // ==========================================
  // TEST 59: Per-Domain always_load Caps, Bounded Multi-Query search_memories, Size-Aware SessionStart & Dream Governance
  // ==========================================
  console.log('Test 59: Per-Domain always_load Caps, Bounded Multi-Query search_memories, Size-Aware SessionStart & Dream Governance...');
  {
    const {
      MAX_ALWAYS_LOAD_PER_DOMAIN,
      MAX_ALWAYS_LOAD_GENERAL,
      SIZE_AWARE_SUMMARY_THRESHOLD,
      getAlwaysLoadLimitForDomain,
      getAlwaysLoadSummary
    } = await import('../plugins/knowledge-capture/mcp-server/memory-service.js');
    const { searchMemoriesBounded } = await import('../plugins/knowledge-capture/mcp-server/sqlite-index.js');

    assert.equal(MAX_ALWAYS_LOAD_PER_DOMAIN, 20);
    assert.equal(MAX_ALWAYS_LOAD_GENERAL, 10);
    assert.equal(SIZE_AWARE_SUMMARY_THRESHOLD, 50);
    assert.equal(getAlwaysLoadLimitForDomain('general'), 10);
    assert.equal(getAlwaysLoadLimitForDomain('go'), 20);

    // Verify rules/AGENTS.md remains strictly under Claude Code's 10,000-char hook limit
    const agentsMdLen59 = fs.readFileSync(path.resolve('plugins/knowledge-capture/rules/AGENTS.md'), 'utf8').length;
    assert.ok(agentsMdLen59 < 10000, `plugins/knowledge-capture/rules/AGENTS.md (${agentsMdLen59} chars) must stay under 10,000 chars`);

    const savedStorage59 = process.env.KC_STORAGE_DIR;
    const storage59 = path.join(tempRoot, 'kc-storage-59');
    const ws59 = path.join(tempRoot, 'ws-59');
    fs.mkdirSync(path.join(ws59, '.agents', 'rules', 'memory'), { recursive: true });
    fs.mkdirSync(path.join(storage59, 'private'), { recursive: true });
    process.env.KC_STORAGE_DIR = storage59;
    try {
      // 59.1 Enforce 10-entry cap on domain: general
      for (let i = 1; i <= 10; i++) {
        saveMemoryEntry(ws59, {
          layer: 'workspace',
          slug: `gen-core-${i}`,
          domain: 'general',
          always_load: true,
          description: `Universal guardrail ${i}`,
          why: 'Core standard',
          howToApply: `Apply universal guardrail ${i}.`
        });
      }
      assert.throws(
        () => saveMemoryEntry(ws59, {
          layer: 'workspace',
          slug: 'gen-core-11',
          domain: 'general',
          always_load: true,
          description: 'Overflow guardrail 11',
          why: 'Should exceed cap',
          howToApply: 'Should fail.'
        }),
        /Always-load cap reached for domain 'general' \(10\/10\)/,
        'Must reject 11th always_load entry in domain: general'
      );

      // Updating an existing always_load entry at cap must succeed
      const updAtCap = saveMemoryEntry(ws59, {
        layer: 'workspace',
        slug: 'gen-core-1',
        domain: 'general',
        always_load: true,
        description: 'Updated universal guardrail 1',
        why: 'Updated standard',
        howToApply: 'Apply updated universal guardrail 1.'
      });
      assert.equal(updAtCap.success, true, 'Updating an existing always_load entry at cap must succeed');

      // Merging two always_load entries at cap must succeed and inherit always_load: true
      const mergedAtCap = mergeMemoryEntries(ws59, {
        layer: 'workspace',
        targetSlug: 'gen-core-merged',
        sourceSlugs: ['gen-core-9', 'gen-core-10'],
        domain: 'general',
        description: 'Consolidated universal guardrails 9 and 10',
        why: 'Consolidation at cap',
        howToApply: 'Apply consolidated guardrails 9 and 10.'
      });
      assert.equal(mergedAtCap.success, true, 'Merging always_load entries at cap must succeed');
      const mergedParsed = parseYamlFrontmatter(fs.readFileSync(mergedAtCap.path, 'utf8'));
      assert.equal(mergedParsed.frontmatter.always_load, true, 'Merged entry must inherit always_load: true when omitted');

      // 59.2 Per-domain always_load + bounded multi-query search_memories
      saveMemoryEntry(ws59, {
        layer: 'workspace',
        slug: 'go-error-invariants',
        domain: 'go',
        always_load: true,
        description: 'When writing Go services and wrapping errors',
        why: 'Go domain invariant',
        howToApply: 'Always wrap errors with %w.'
      });
      saveMemoryEntry(ws59, {
        layer: 'workspace',
        slug: 'go-context-timeouts',
        domain: 'go',
        always_load: false,
        description: 'When propagating context deadlines in Go HTTP handlers',
        why: 'Prevent goroutine leaks',
        howToApply: 'Pass req.Context() into repository calls.'
      });
      saveMemoryEntry(ws59, {
        layer: 'workspace',
        slug: 'py-uvicorn-workers',
        domain: 'python',
        always_load: true,
        description: 'When configuring FastAPI Uvicorn workers',
        why: 'Python invariant',
        howToApply: 'Configure worker count cleanly.'
      });

      const alSummary59 = getAlwaysLoadSummary(ws59, { domains: ['go'] });
      assert.equal(alSummary59.total, 1);
      assert.equal(alSummary59.entries[0].slug, 'go-error-invariants');

      const alOnlyMd59 = getMemorySummary(ws59, 'all', { domain: 'go', alwaysLoadOnly: true, format: 'compact' });
      assert.ok(alOnlyMd59.includes('go-error-invariants') && alOnlyMd59.includes('[always-load]'));
      assert.equal(alOnlyMd59.includes('go-context-timeouts'), false, 'alwaysLoadOnly must omit non-always_load entries');

      await syncSqliteIndex(ws59);
      const bounded59 = await searchMemoriesBounded(ws59, {
        queries: ['context deadlines HTTP handlers', 'error wrapping'],
        domains: ['go'],
        limit: 12,
        format: 'compact'
      });
      assert.ok(bounded59.alwaysLoad.some(e => e.slug === 'go-error-invariants'), 'Bounded search must list go always_load entries');
      assert.ok(bounded59.alwaysLoad.some(e => e.slug === 'gen-core-1'), 'Bounded search must include general always_load guardrails');
      assert.equal(bounded59.alwaysLoad.some(e => e.slug === 'py-uvicorn-workers'), false, 'Bounded search must not load unrelated python always_load entries');
      assert.equal(bounded59.matches.some(m => m.slug === 'go-error-invariants'), false, 'Ranked matches must deduplicate slugs already listed in alwaysLoad');
      assert.ok(bounded59.matches.some(m => m.slug === 'go-context-timeouts'), 'Bounded search must return non-always_load RRF matches');
      assert.equal(typeof bounded59.totalMatched, 'number');
      assert.equal(typeof bounded59.truncated, 'boolean');

      // 59.3 Dream always_load promote / demote / overCapDomains recommendations
      saveMemoryEntry(ws59, {
        layer: 'workspace',
        slug: 'go-stale-always',
        domain: 'go',
        always_load: true,
        verified: '2024-01-01',
        description: 'Old Go rule that should be demoted',
        why: 'Stale test',
        howToApply: 'Demote me.'
      });
      for (let k = 0; k < 5; k++) {
        recordMemoryEfficacy('go-context-timeouts', 'apply', { workspaceRoot: ws59, layer: 'workspace' });
      }
      const dream59 = dreamMemoryConsolidation(ws59);
      assert.ok(dream59.alwaysLoadRecommendations, 'Dream output must include alwaysLoadRecommendations');
      assert.ok(dream59.alwaysLoadRecommendations.promote.some(p => p.slug === 'go-context-timeouts'), 'Dream must recommend promoting high-usage high-efficacy rule');
      assert.ok(dream59.alwaysLoadRecommendations.demote.some(d => d.slug === 'go-stale-always'), 'Dream must recommend demoting stale always_load rule');
      assert.ok(dream59.alwaysLoadRecommendations.overCapDomains.some(o => o.domain === 'general'), 'Dream must flag general domain at >=80% cap');

      // 59.4 Size-aware SessionStart banner (<= 50 compact mode vs > 50 bounded mode)
      const sessionStartBin59 = path.resolve('plugins/knowledge-capture/bin/session-start.js');
      const smallStart59 = JSON.parse(execFileSync(process.execPath, [sessionStartBin59], {
        cwd: ws59,
        encoding: 'utf8',
        env: { ...process.env, WORKSPACE_DIR: ws59, KC_STORAGE_DIR: storage59, KC_ONNX_AUTO_INSTALL: '0' }
      })).injectSteps[0].systemMessage.systemMessage;
      assert.ok(smallStart59.includes('Core Always-Load Guardrails'), 'SessionStart must surface general always_load guardrails');
      assert.ok(smallStart59.includes('<= 50 active'), 'SessionStart must use compact summary mode when active <= 50');

      for (let i = 1; i <= 42; i++) {
        saveMemoryEntry(ws59, {
          layer: 'workspace',
          slug: `scale-rule-${i}`,
          domain: 'scale',
          description: `Scale rule ${i}`,
          why: 'Scale test',
          howToApply: `Apply scale rule ${i}.`
        });
      }
      const largeStart59 = JSON.parse(execFileSync(process.execPath, [sessionStartBin59], {
        cwd: ws59,
        encoding: 'utf8',
        env: { ...process.env, WORKSPACE_DIR: ws59, KC_STORAGE_DIR: storage59, KC_ONNX_AUTO_INSTALL: '0' }
      })).injectSteps[0].systemMessage.systemMessage;
      assert.ok(largeStart59.includes('> 50 active — Bounded Mode'), 'SessionStart must switch to bounded mode when active > 50');
    } finally {
      process.env.KC_STORAGE_DIR = savedStorage59;
    }
  }
  console.log('  ✔ Passed: Per-domain always_load caps, bounded multi-query search, size-aware SessionStart, and dream governance verified.\n');

  // ==========================================
  // TEST 60: syran-clean-repos Skill & Helper
  // ==========================================
  console.log('Test 60: syran-clean-repos Skill & Branch Cleanup...');
  {
    const skillMdPath = path.resolve('plugins/syran-persona/skills/syran-clean-repos/SKILL.md');
    assert.ok(fs.existsSync(skillMdPath), 'syran-clean-repos/SKILL.md must exist');
    const skillParsed = parseYamlFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
    assert.equal(skillParsed.frontmatter.name, 'syran-clean-repos');
    assert.equal(String(skillParsed.frontmatter['user-invocable']), 'true');

    const runGit = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const tRoot = path.join(tempRoot, 'syran-sync-test');
    fs.mkdirSync(tRoot, { recursive: true });

    // Repo A: main default, upstream advances, 1 merged branch + 1 unmerged branch
    const bareA = path.join(tRoot, 'bare-a.git');
    const cloneA1 = path.join(tRoot, 'repo-a');
    const cloneA2 = path.join(tRoot, 'repo-a-remote-writer');
    fs.mkdirSync(bareA, { recursive: true });
    runGit(bareA, ['init', '--bare']);
    runGit(tRoot, ['clone', bareA, cloneA1]);
    runGit(cloneA1, ['checkout', '-b', 'main']);
    runGit(cloneA1, ['config', 'user.email', 'test@example.com']);
    runGit(cloneA1, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(cloneA1, 'README.md'), 'init\n');
    runGit(cloneA1, ['add', 'README.md']);
    runGit(cloneA1, ['commit', '-m', 'init']);
    runGit(cloneA1, ['push', '-u', 'origin', 'main']);
    runGit(bareA, ['symbolic-ref', 'HEAD', 'refs/heads/main']);

    runGit(cloneA1, ['checkout', '-b', 'feat-merged']);
    fs.writeFileSync(path.join(cloneA1, 'merged.txt'), 'done\n');
    runGit(cloneA1, ['add', 'merged.txt']);
    runGit(cloneA1, ['commit', '-m', 'merged work']);
    runGit(cloneA1, ['checkout', 'main']);
    runGit(cloneA1, ['merge', '--no-ff', 'feat-merged', '-m', 'merge feat-merged']);
    runGit(cloneA1, ['push', 'origin', 'main']);

    runGit(cloneA1, ['checkout', '-b', 'feat-unmerged']);
    fs.writeFileSync(path.join(cloneA1, 'wip.txt'), 'wip\n');
    runGit(cloneA1, ['add', 'wip.txt']);
    runGit(cloneA1, ['commit', '-m', 'wip']);

    // Advance origin/main from another clone while local repo-a is on feat-unmerged
    runGit(tRoot, ['clone', '-b', 'main', bareA, cloneA2]);
    runGit(cloneA2, ['config', 'user.email', 'test@example.com']);
    runGit(cloneA2, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(cloneA2, 'upstream.txt'), 'new commit\n');
    runGit(cloneA2, ['add', 'upstream.txt']);
    runGit(cloneA2, ['commit', '-m', 'upstream advance']);
    runGit(cloneA2, ['push', 'origin', 'main']);

    // Repo B: dirty tree must be skipped without discarding edits
    const repoB = path.join(tRoot, 'repo-b-dirty');
    fs.mkdirSync(repoB, { recursive: true });
    runGit(repoB, ['init', '-b', 'main']);
    runGit(repoB, ['config', 'user.email', 'test@example.com']);
    runGit(repoB, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repoB, 'a.txt'), 'clean\n');
    runGit(repoB, ['add', 'a.txt']);
    runGit(repoB, ['commit', '-m', 'init']);
    runGit(repoB, ['checkout', '-b', 'feature-dirty']);
    fs.writeFileSync(path.join(repoB, 'a.txt'), 'modified\n');

    // Repo C: master default branch
    const repoC = path.join(tRoot, 'repo-c-master');
    fs.mkdirSync(repoC, { recursive: true });
    runGit(repoC, ['init', '-b', 'master']);
    runGit(repoC, ['config', 'user.email', 'test@example.com']);
    runGit(repoC, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repoC, 'm.txt'), 'master\n');
    runGit(repoC, ['add', 'm.txt']);
    runGit(repoC, ['commit', '-m', 'init master']);

    const dry = syncWorkspaceRepos([cloneA1, repoB, repoC], { dryRun: true });
    assert.equal(dry[0].status, 'dry_run');
    assert.equal(dry[0].currentBranch, 'feat-unmerged', 'dry-run must not switch branches');
    assert.deepEqual(dry[0].wouldDeleteBranches, ['feat-merged']);

    const real = syncWorkspaceRepos([cloneA1, repoB, repoC]);
    assert.equal(real[0].status, 'synced');
    assert.equal(real[0].currentBranch, 'main');
    assert.deepEqual(real[0].deletedBranches, ['feat-merged']);
    assert.deepEqual(real[0].remainingBranches.sort(), ['feat-unmerged', 'main']);
    assert.ok(fs.existsSync(path.join(cloneA1, 'upstream.txt')), 'pull --ff-only must pull upstream commit');

    assert.equal(real[1].status, 'skipped_dirty');
    assert.equal(real[1].currentBranch, 'feature-dirty');
    assert.equal(fs.readFileSync(path.join(repoB, 'a.txt'), 'utf8'), 'modified\n');

    assert.equal(real[2].status, 'synced_no_remote');
    assert.equal(real[2].currentBranch, 'master');
    assert.deepEqual(real[2].remainingBranches, ['master']);
  }
  console.log('  ✔ Passed: syran-clean-repos cleans merged branches, pulls latest, skips dirty repos, and preserves unmerged work.\n');

  // ==========================================
  // TEST 61: Deterministic MCP Boundaries (syran-persona v2.0.0 & knowledge-capture v3.0.0)
  // ==========================================
  console.log('Test 61: Deterministic MCP Contracts, Zero-Default Guards, Strict Zod Bounds & CQS Purity...');
  {
    const syranMcp61 = path.resolve(process.cwd(), 'plugins', 'syran-persona', 'mcp-server', 'index.js');
    const syranCalls61 = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'syran_get_status', arguments: {} } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'syran_analyze_fallacies', arguments: { argument: 'already spent' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'syran_consult', arguments: { query: 'test' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'syran_evaluate_tradeoffs', arguments: { options: [{ name: 'A', scores: { x: 1 } }, { name: 'B', scores: { x: 2 } }] } } })
    ].join('\n') + '\n';

    const syranRun61 = spawnSync(process.execPath, [syranMcp61], { input: syranCalls61, encoding: 'utf8' });
    assert.equal(syranRun61.status, 0, `Syran MCP run failed: ${syranRun61.stderr}`);
    const syranMsgs61 = syranRun61.stdout.trim().split('\n').map(l => JSON.parse(l));

    const syranToolNames61 = syranMsgs61[0].result.tools.map(t => t.name);
    assert.deepEqual(
      syranToolNames61,
      ['syran_get_status', 'syran_evaluate_probability', 'syran_evaluate_tradeoffs'],
      'syran-logic MCP tools/list must expose strictly the 3 deterministic tools'
    );

    const statusPayload61 = JSON.parse(syranMsgs61[1].result.content[0].text);
    assert.equal(statusPayload61.ok, true);
    assert.equal(statusPayload61.server, 'syran-logic');
    assert.equal(statusPayload61.version, '2.0.0');
    assert.deepEqual(statusPayload61.active_tools, syranToolNames61);
    assert.equal(statusPayload61.checks.manifest_file.valid_json, true);
    assert.equal(statusPayload61.checks.directives_file.within_hook_budget, true);
    assert.equal('directives' in statusPayload61, false, 'syran_get_status must not emit hardcoded directive booleans');
    assert.equal('directives_preview' in statusPayload61, false, 'syran_get_status must not emit directives_preview');

    assert.equal(syranMsgs61[2].error.code, -32601, 'Removed syran_analyze_fallacies must return JSON-RPC -32601');
    assert.equal(syranMsgs61[3].error.code, -32601, 'Removed syran_consult must return JSON-RPC -32601');
    assert.equal(syranMsgs61[4].result.isError, true, 'Missing criteria on syran_evaluate_tradeoffs must return isError: true');

    // Syran edge cases: tie break-even (deltaU = 0 => weightDeltaRequired = 0) & strictly dominant winner
    const tieTrade61 = evaluateArchitecturalTradeoffs(
      [
        { name: 'Opt A', scores: { a: 10, b: 0 } },
        { name: 'Opt B', scores: { a: 0, b: 10 } }
      ],
      [
        { name: 'a', weight: 1, direction: 'maximize', provenance: 'measured' },
        { name: 'b', weight: 1, direction: 'maximize', provenance: 'measured' }
      ]
    );
    assert.equal(tieTrade61.status, 'COMPLETE');
    assert.equal(tieTrade61.pivotAnalysis.weightDeltaRequired, 0, 'Tied options must yield weightDeltaRequired = 0');

    const dominantTrade61 = evaluateArchitecturalTradeoffs(
      [
        { name: 'Dominant', scores: { a: 10, b: 1 } },
        { name: 'Inferior', scores: { a: 2, b: 9 } }
      ],
      [
        { name: 'a', weight: 1, direction: 'maximize', provenance: 'measured' },
        { name: 'b', weight: 1, direction: 'minimize', provenance: 'measured' }
      ]
    );
    assert.equal(dominantTrade61.pivotAnalysis.criticalDimension, 'None');
    assert.deepEqual(dominantTrade61.sensitivityAnalysis, []);

    // Knowledge-Capture v3.0.0 MCP contract, Zod bounds & CQS zero-write verification
    const kcMcp61 = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'mcp-server', 'index.js');
    const cqsWs61 = path.join(tempRoot, 'kc-cqs-61');
    const cqsStorage61 = path.join(tempRoot, 'kc-cqs-storage-61');
    fs.mkdirSync(path.join(cqsWs61, '.agents', 'rules', 'memory'), { recursive: true });
    fs.mkdirSync(cqsStorage61, { recursive: true });
    fs.writeFileSync(path.join(cqsWs61, '.agents', 'rules', 'memory', 'cqs-canary.md'), '---\nname: cqs-canary\ntype: convention\ndomain: testing\ndescription: When validating strict CQS read queries\nverified: 2026-12-01\n---\n# CQS Canary\nPure read query test.\n', 'utf8');

    const kcCalls61 = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_memory_content', arguments: { workspaceRoot: cqsWs61 } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_memories', arguments: { query: 'CQS', minConfidence: 50, workspaceRoot: cqsWs61 } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'save_memory_entry', arguments: { layer: 'workspace', slug: 'missing-type-domain', description: 'Missing required fields', workspaceRoot: cqsWs61 } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'correlate_test_efficacy', arguments: { exitCode: 0, workspaceRoot: cqsWs61 } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'manage_team_repositories', arguments: { action: 'activate', workspaceRoot: cqsWs61 } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'search_memories', arguments: { query: 'strict CQS read queries', workspaceRoot: cqsWs61 } } })
    ].join('\n') + '\n';

    const kcRun61 = spawnSync(process.execPath, [kcMcp61], {
      input: kcCalls61,
      env: { ...process.env, KC_STORAGE_DIR: cqsStorage61, KC_EMBEDDING_ENGINE: 'heuristic' },
      encoding: 'utf8'
    });
    assert.equal(kcRun61.status, 0, `KC MCP run failed: ${kcRun61.stderr}`);
    const kcMsgs61 = kcRun61.stdout.trim().split('\n').map(l => JSON.parse(l));

    const kcToolNames61 = kcMsgs61[0].result.tools.map(t => t.name);
    assert.equal(kcToolNames61.length, 23, `knowledge-capture MCP tools/list must expose exactly 23 deterministic tools (got ${kcToolNames61.length})`);
    for (const retired of ['auto_elicit_session_knowledge', 'generate_knowledge_graph_html', 'get_memory_graph_neighbors', 'proactive_memory_probe']) {
      assert.equal(kcToolNames61.includes(retired), false, `Retired tool '${retired}' must not appear in tools/list`);
    }
    assert.equal(kcMsgs61[1].result.isError, true, 'get_memory_content without slug/slugs must fail validation');
    assert.equal(kcMsgs61[2].result.isError, true, 'search_memories with minConfidence > 1 must fail validation');
    assert.equal(kcMsgs61[3].result.isError, true, 'save_memory_entry without explicit type/domain must fail validation');
    assert.equal(kcMsgs61[4].result.isError, true, 'correlate_test_efficacy without slugs must fail validation');
    assert.equal(kcMsgs61[5].result.isError, true, 'manage_team_repositories(action="activate") without slug must fail validation');

    const cqsSearchPayload61 = JSON.parse(kcMsgs61[6].result.content[0].text);
    assert.ok(Array.isArray(cqsSearchPayload61) && cqsSearchPayload61.length >= 1);
    assert.equal(cqsSearchPayload61[0].embeddingProvider, 'heuristic-128');
    assert.equal(cqsSearchPayload61[0].efficacyStatus, 'unverified');
    assert.equal(cqsSearchPayload61[0].efficacyScore, null);
    // Strict CQS: default search_memories (recordRecall omitted/false) must NOT write telemetry.json or telemetry rows
    assert.equal(fs.existsSync(path.join(cqsStorage61, 'telemetry.json')), false, 'Pure CQS search must not write telemetry.json by default');
    const kcAgentsLen61 = fs.readFileSync(path.resolve('plugins/knowledge-capture/rules/AGENTS.md'), 'utf8').length;
    assert.ok(kcAgentsLen61 < 9500, `knowledge-capture AGENTS.md must stay under 9500 chars (got ${kcAgentsLen61})`);
  }
  console.log('  ✔ Passed: Deterministic MCP contracts, zero-default guards, bounded Zod schemas, and strict CQS verified.\n');

  // ==========================================
  // TEST 62: Cross-Platform Deterministic Stop Capture Gate (Antigravity + Claude Code)
  // ==========================================
  console.log('Test 62: Cross-Platform Deterministic Stop Capture Gate & Antigravity Hook Validation...');
  {
    const prevGateStorage62 = process.env.KC_STORAGE_DIR;
    const gateStorage62 = path.join(tempRoot, 'kc-stop-gate-storage-62');
    const gateWs62 = path.join(tempRoot, 'kc-stop-gate-ws-62');
    fs.mkdirSync(gateStorage62, { recursive: true });
    fs.mkdirSync(path.join(gateWs62, '.agents', 'rules', 'memory'), { recursive: true });
    process.env.KC_STORAGE_DIR = gateStorage62;

    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: gateWs62, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gateWs62, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: gateWs62, stdio: 'ignore' });
      fs.writeFileSync(path.join(gateWs62, 'README.md'), '# Repo\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: gateWs62, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'chore: initial commit'], { cwd: gateWs62, stdio: 'ignore' });
      // Pre-existing dirty file present BEFORE session start
      fs.writeFileSync(path.join(gateWs62, 'preexisting-dirty.txt'), 'already dirty\n', 'utf8');

      const agPayloadBase62 = {
        conversationId: 'conv-stop-gate-62',
        workspacePaths: [gateWs62],
        lastUserInput: 'Explain how the module works',
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        continuationActive: false
      };

      const stopScript62 = path.resolve('plugins/knowledge-capture/bin/stop-capture-gate.js');

      // 62.1 Pure Q&A session (10 read-only calls inside pre-existing dirty repo) => 100% SILENT
      const qaTranscript62 = path.join(tempRoot, 'kc-stop-qa-62.jsonl');
      fs.writeFileSync(qaTranscript62, [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'Explain how module works' } }),
        JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [
          { type: 'tool_use', name: 'read_file' }, { type: 'tool_use', name: 'grep_search' },
          { type: 'tool_use', name: 'find_by_name' }, { type: 'tool_use', name: 'list_dir' },
          { type: 'tool_use', name: 'read_file' }, { type: 'tool_use', name: 'Read' }
        ] } }),
        JSON.stringify({ type: 'CORTEX_STEP_TYPE_VIEW_FILE', toolCall: { name: 'read_file' } }),
        JSON.stringify({ type: 'CORTEX_STEP_TYPE_GREP_SEARCH', toolCall: { name: 'grep_search' } }),
        JSON.stringify({ type: 'CORTEX_STEP_TYPE_FIND', toolCall: { name: 'find_by_name' } }),
        JSON.stringify({ type: 'CORTEX_STEP_TYPE_SEARCH_WEB', toolCall: { name: 'search_web' } })
      ].join('\n') + '\n', 'utf8');
      const qaSignals62 = inspectTranscriptSignals(qaTranscript62);
      assert.equal(qaSignals62.mutatingToolCount, 0, 'Read-only Q&A calls must yield mutatingToolCount === 0');
      assert.equal(qaSignals62.toolErrorCount, 0, 'Clean Q&A calls must yield toolErrorCount === 0');
      assert.ok(qaSignals62.sizeBytes > 0);

      recordSessionBaseline(gateWs62, agPayloadBase62);
      const trivialEval62 = evaluateStopCaptureGate(gateWs62, { ...agPayloadBase62, transcriptPath: qaTranscript62 });
      assert.equal(trivialEval62.shouldContinue, false, 'Pure Q&A turn with 10 read-only calls in pre-existing dirty repo must stay silent');
      assert.equal(trivialEval62.skipReason, 'no_substantive_signals');
      const qaCliRun62 = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify({ ...agPayloadBase62, transcriptPath: qaTranscript62 }),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      assert.deepEqual(JSON.parse(qaCliRun62.stdout.trim()), { decision: 'allow' }, 'CLI Stop hook must allow pure Q&A turn silently');

      // 62.2 Tier 3 Committed work (HEAD moved forward, clean working tree) => TRIGGER ONCE, then debounce
      fs.unlinkSync(path.join(gateWs62, 'preexisting-dirty.txt'));
      fs.writeFileSync(path.join(gateWs62, 'feature.js'), 'export const a = 1;\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: gateWs62, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'feat: add deterministic engine'], { cwd: gateWs62, stdio: 'ignore' });

      const agCommitRun1 = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify(agPayloadBase62),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      assert.equal(agCommitRun1.status, 0, `stop-capture-gate.js failed: ${agCommitRun1.stderr}`);
      const agCommitJson1 = JSON.parse(agCommitRun1.stdout.trim());
      assert.equal(agCommitJson1.decision, 'continue', 'Antigravity Stop gate must emit decision="continue" after committed work');
      assert.ok(agCommitJson1.reason.includes('commits_advanced'), 'Reason must mention commits_advanced signal');
      assert.ok(agCommitJson1.reason.includes('Tier 3'), 'Reason must indicate Tier 3 anti-fatigue bar');

      // Immediate second Stop with identical payload (no new user input / no transcript growth) => DEBOUNCED
      const agCommitRun2 = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify(agPayloadBase62),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      assert.deepEqual(JSON.parse(agCommitRun2.stdout.trim()), { decision: 'allow' }, 'Identical milestone without new user turn must debounce');

      // 62.3 Full 4-Turn Tier 1 Correction-and-Confirmation Loop:
      // Implement -> User Corrects & Agent Revises Same File -> User Confirms Alignment (Tier 1) -> Next Turn Silent
      const tier1ConvId = 'conv-tier1-loop-62';
      const tier1Base = { ...agPayloadBase62, conversationId: tier1ConvId };
      recordSessionBaseline(gateWs62, tier1Base);

      // Turn 1: Initial implementation
      fs.writeFileSync(path.join(gateWs62, 'app.js'), 'export const mode = "v1";\n', 'utf8');
      const t1Run = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify({ ...tier1Base, lastUserInput: 'Implement mode setting' }),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      const t1Json = JSON.parse(t1Run.stdout.trim());
      assert.equal(t1Json.decision, 'continue', 'Turn 1 implementation must trigger Tier 3 gate');
      assert.ok(t1Json.reason.includes('uncommitted_changes'));
      assert.equal(readCaptureGateState(tier1ConvId)?.awaitingFollowupCheck, true, 'Turn 1 must arm awaitingFollowupCheck');

      // Turn 2: User corrects, agent revises the EXACT SAME file (same byte length!)
      fs.writeFileSync(path.join(gateWs62, 'app.js'), 'export const mode = "v2";\n', 'utf8');
      const t2Run = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify({ ...tier1Base, lastUserInput: 'No, change mode to v2 instead' }),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      const t2Json = JSON.parse(t2Run.stdout.trim());
      assert.equal(t2Json.decision, 'continue', 'Turn 2 revision to same file must advance dirtyFingerprint and re-arm follow-up');
      assert.ok(t2Json.reason.includes('uncommitted_changes'));
      assert.equal(readCaptureGateState(tier1ConvId)?.awaitingFollowupCheck, true, 'Turn 2 revision must keep awaitingFollowupCheck armed');

      // Turn 3: User confirms alignment with ZERO new file edits => Tier 1 post_work_user_followup fires ONCE
      const t3Run = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify({ ...tier1Base, lastUserInput: 'Yes, that aligns with what I wanted' }),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      const t3Json = JSON.parse(t3Run.stdout.trim());
      assert.equal(t3Json.decision, 'continue', 'Turn 3 confirmation must trigger Tier 1 post_work_user_followup');
      assert.ok(t3Json.reason.includes('Tier 1'), 'Turn 3 must emit Tier 1 Confirmation Gate');
      assert.ok(t3Json.reason.includes('post_work_user_followup'));
      assert.equal(readCaptureGateState(tier1ConvId)?.awaitingFollowupCheck, false, 'Tier 1 firing must immediately disarm awaitingFollowupCheck');
      assert.equal(readCaptureGateState(tier1ConvId)?.followupCountForMilestone, 1);

      // Turn 4: User shifts to unrelated Q&A with ZERO new edits => SILENT (zero re-trigger)
      const t4Run = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify({ ...tier1Base, lastUserInput: 'Great, now explain another file' }),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      assert.deepEqual(JSON.parse(t4Run.stdout.trim()), { decision: 'allow' }, 'Turn 4 after disarmed follow-up must allow stop cleanly');

      // Clean up app.js before subsequent sub-tests
      fs.unlinkSync(path.join(gateWs62, 'app.js'));

      // 62.4 Loop & non-idle guards (Antigravity + Claude Code)
      assert.equal(evaluateStopCaptureGate(gateWs62, { ...agPayloadBase62, continuationActive: true }).shouldContinue, false);
      assert.equal(evaluateStopCaptureGate(gateWs62, { ...agPayloadBase62, fullyIdle: false }).shouldContinue, false);
      assert.equal(evaluateStopCaptureGate(gateWs62, { ...agPayloadBase62, terminationReason: 'ERROR' }).shouldContinue, false);
      assert.equal(evaluateStopCaptureGate(gateWs62, { session_id: 'cc-loop-62', stop_hook_active: true }).shouldContinue, false);

      // 62.5 Tier 2 Zero-code debugging recovery (structured tool errors, zero git changes) on Claude Code => {"decision":"block"}
      const errTranscript62 = path.join(tempRoot, 'kc-stop-error-62.jsonl');
      fs.writeFileSync(errTranscript62, [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'Debug auth failure' } }),
        JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'run_command' }] } }),
        JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', is_error: true, content: '403 Forbidden' }] } }),
        JSON.stringify({ type: 'CORTEX_STEP_TYPE_RUN_COMMAND', exitCode: 1 })
      ].join('\n') + '\n', 'utf8');
      const errSignals62 = inspectTranscriptSignals(errTranscript62);
      assert.equal(errSignals62.mutatingToolCount, 0);
      assert.equal(errSignals62.toolErrorCount, 2, 'inspectTranscriptSignals must count structured tool errors accurately');

      const ccPayload62 = {
        session_id: 'cc-err-recovery-62',
        cwd: gateWs62,
        transcript_path: errTranscript62,
        stop_hook_active: false,
        hook_event_name: 'Stop'
      };
      recordSessionBaseline(gateWs62, { session_id: 'cc-err-recovery-62', cwd: gateWs62 });
      const ccRun62 = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify(ccPayload62),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, CLAUDE_CODE: '1', WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      assert.equal(ccRun62.status, 0, `Claude Code stop-capture-gate failed: ${ccRun62.stderr}`);
      const ccJson62 = JSON.parse(ccRun62.stdout.trim());
      assert.equal(ccJson62.decision, 'block', 'Claude Code Stop gate must emit decision="block" on Tier 2 debugging recovery');
      assert.ok(ccJson62.reason.includes('error_recovery_detected'));
      assert.ok(ccJson62.reason.includes('Tier 2'));

      // 62.6 Artifact/plan mutation outside Git repo (artifact_mutated via file-mutating tool calls)
      const mutTranscript62 = path.join(tempRoot, 'kc-stop-artifact-62.jsonl');
      fs.writeFileSync(mutTranscript62, [
        JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'write_file' }] } }),
        JSON.stringify({ type: 'CORTEX_STEP_TYPE_EDIT_FILE', toolCall: { name: 'edit_file' } })
      ].join('\n') + '\n', 'utf8');
      assert.equal(inspectTranscriptSignals(mutTranscript62).mutatingToolCount, 2);
      const artifactConv62 = { ...agPayloadBase62, conversationId: 'conv-artifact-62', transcriptPath: mutTranscript62 };
      recordSessionBaseline(gateWs62, { ...agPayloadBase62, conversationId: 'conv-artifact-62' });
      const artifactEval62 = evaluateStopCaptureGate(gateWs62, artifactConv62);
      assert.equal(artifactEval62.shouldContinue, true, 'File-mutating tool calls must trigger artifact_mutated');
      assert.equal(artifactEval62.priorityTier, 'tier3_task_discovery');
      assert.ok(artifactEval62.signals.includes('artifact_mutated'));
      assert.equal(artifactEval62.nextAwaitingFollowup, true);

      // 62.7 Memory saved after baseline suppresses Stop prompt AND clears armed follow-up
      const capturedConv62 = { ...agPayloadBase62, conversationId: 'conv-already-captured-62', lastUserInput: 'Edit file' };
      recordSessionBaseline(gateWs62, capturedConv62);
      fs.writeFileSync(path.join(gateWs62, 'new-edit.js'), 'export const b = 2;\n', 'utf8');
      // Arm follow-up via Turn 1 CLI run
      const capArmRun = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify(capturedConv62),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      assert.equal(JSON.parse(capArmRun.stdout.trim()).decision, 'continue');
      assert.equal(readCaptureGateState('conv-already-captured-62')?.awaitingFollowupCheck, true);

      // Wait 25ms so memory file mtimeMs is strictly greater than lastPromptedAtMs
      await new Promise((r) => setTimeout(r, 25));
      saveMemoryEntry(gateWs62, {
        layer: 'workspace',
        slug: 'captured-during-turn-62',
        type: 'convention',
        domain: 'testing',
        description: 'When verifying stop-gate capture suppression',
        body: '# Captured\nSaved during turn.'
      });
      const suppressedEval62 = evaluateStopCaptureGate(gateWs62, { ...capturedConv62, lastUserInput: 'Approved, save it' });
      assert.equal(suppressedEval62.shouldContinue, false, 'Saving a memory after baseline must suppress Stop gate');
      assert.equal(suppressedEval62.skipReason, 'memory_already_captured');
      assert.equal(suppressedEval62.clearFollowup, true, 'memory_already_captured must request clearing awaitingFollowupCheck');
      const capFollowupCli = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify({ ...capturedConv62, lastUserInput: 'Approved, save it' }),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62 },
        encoding: 'utf8'
      });
      assert.deepEqual(JSON.parse(capFollowupCli.stdout.trim()), { decision: 'allow' });
      assert.equal(readCaptureGateState('conv-already-captured-62')?.awaitingFollowupCheck, false, 'CLI must clear awaitingFollowupCheck once memory is captured');

      // 62.8 Kill switch via KC_STOP_GATE_ENABLED=0
      const killRun62 = spawnSync(process.execPath, [stopScript62], {
        input: JSON.stringify({ ...agPayloadBase62, conversationId: 'conv-kill-62' }),
        env: { ...process.env, KC_STORAGE_DIR: gateStorage62, WORKSPACE_DIR: gateWs62, KC_STOP_GATE_ENABLED: '0' },
        encoding: 'utf8'
      });
      assert.deepEqual(JSON.parse(killRun62.stdout.trim()), { decision: 'allow' }, 'KC_STOP_GATE_ENABLED=0 must disable Stop gate');

      // 62.9 sync-manifests validator rejects unsupported SessionEnd hook targeting Antigravity
      const badAgEventErrors62 = validateCanonicalManifest('demo-plugin', mockPluginDir, {
        name: 'demo-plugin',
        version: '1.0.0',
        hooks: {
          SessionEnd: [
            { type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/start.js"' }
          ]
        }
      });
      assert.ok(
        badAgEventErrors62.some(e => e.includes('SessionEnd') && e.includes('not a supported Antigravity hook event')),
        'validateCanonicalManifest must reject unsupported SessionEnd hook event targeting Antigravity'
      );

      // Verify state persisted, explicit clearCaptureGateFollowup works, & pruning helper works cleanly
      assert.ok(readCaptureGateState('conv-stop-gate-62')?.promptCount >= 1);
      clearCaptureGateFollowup('conv-stop-gate-62');
      assert.equal(readCaptureGateState('conv-stop-gate-62')?.awaitingFollowupCheck, false);
      assert.equal(typeof pruneStaleCaptureGateStates(0), 'number');
    } finally {
      if (prevGateStorage62 === undefined) delete process.env.KC_STORAGE_DIR;
      else process.env.KC_STORAGE_DIR = prevGateStorage62;
    }
  }
  console.log('  ✔ Passed: Cross-platform Stop Capture Gate (Antigravity + Claude Code), loop/debounce guards, suppression, and Antigravity event validation verified.\n');

  // ==========================================
  // TEST 63: Deterministic Server-Side Read & Token-Budget Caps (get_memory_summary Pagination + search_memories always_load Caps)
  // ==========================================
  console.log('Test 63: Deterministic Server-Side Pagination & Aggregate always_load Read Caps...');
  {
    const { searchMemoriesBounded } = await import('../plugins/knowledge-capture/mcp-server/sqlite-index.js');
    const { getAlwaysLoadSummary } = await import('../plugins/knowledge-capture/mcp-server/memory-service.js');
    const prevStorage63 = process.env.KC_STORAGE_DIR;
    const storage63 = path.join(tempRoot, 'kc-bounded-caps-storage-63');
    const ws63 = path.join(tempRoot, 'kc-bounded-caps-ws-63');
    const wsMem63 = path.join(ws63, '.agents', 'rules', 'memory');
    const privMem63 = path.join(storage63, 'private');
    const teamMem63 = path.join(storage63, 'team');
    fs.mkdirSync(wsMem63, { recursive: true });
    fs.mkdirSync(privMem63, { recursive: true });
    fs.mkdirSync(teamMem63, { recursive: true });
    process.env.KC_STORAGE_DIR = storage63;

    const today63 = new Date().toISOString().slice(0, 10);
    const writeMd63 = (dir, slug, { domain, type = 'convention', alwaysLoad = false, verified = today63, desc = `Trigger for ${slug}` }) => {
      const alLine = alwaysLoad ? 'always_load: true\n' : '';
      fs.writeFileSync(
        path.join(dir, `${slug}.md`),
        `---\nname: ${slug}\ntype: ${type}\ndomain: ${domain}\n${alLine}description: ${desc}\nverified: ${verified}\n---\n# ${slug}\n${desc}\n`,
        'utf8'
      );
    };

    try {
      // 63.1 get_memory_summary server-side pagination (65 entries -> default 50 + page 2 of 15)
      const wsPage63 = path.join(tempRoot, 'kc-bounded-page-ws-63');
      const wsPageMem63 = path.join(wsPage63, '.agents', 'rules', 'memory');
      fs.mkdirSync(wsPageMem63, { recursive: true });
      for (let i = 1; i <= 20; i++) {
        writeMd63(wsPageMem63, `alpha-${String(i).padStart(2, '0')}`, { domain: 'alpha' });
      }
      for (let i = 1; i <= 45; i++) {
        writeMd63(wsPageMem63, `beta-${String(i).padStart(2, '0')}`, { domain: 'beta' });
      }

      const page1Md = getMemorySummary(wsPage63, 'workspace', { format: 'compact' });
      const page1Slugs = Array.from(page1Md.matchAll(/^- \*\*\[workspace\] ([^*]+)\*\*/gm), m => m[1]);
      assert.equal(page1Slugs.length, 50, 'Default get_memory_summary must cap output at 50 entries');
      assert.ok(page1Md.includes('Showing 1–50 of 65 matching entries'), 'Truncated summary must report exact range and total');
      assert.ok(page1Md.includes('truncated=true') && page1Md.includes('offset: 50') && page1Md.includes('search_memories'));

      const page2Md = getMemorySummary(wsPage63, 'workspace', { format: 'compact', limit: 50, offset: 50 });
      const page2Slugs = Array.from(page2Md.matchAll(/^- \*\*\[workspace\] ([^*]+)\*\*/gm), m => m[1]);
      assert.equal(page2Slugs.length, 15, 'Second page must return remaining 15 entries');
      assert.ok(page2Md.includes('Showing 51–65 of 65 matching entries') && page2Md.includes('truncated=false'));
      assert.equal(new Set([...page1Slugs, ...page2Slugs]).size, 65, 'Paginated slices must cover all 65 entries with zero duplicates');

      const outOfRangeMd = getMemorySummary(wsPage63, 'workspace', { offset: 100 });
      assert.ok(outOfRangeMd.includes('No persistent memory entries at offset 100 (65 total matching entries)'));

      // <= 50 filtered results must omit truncation footer (100% backward compatible)
      const smallAlphaMd = getMemorySummary(wsPage63, 'workspace', { domain: 'alpha', format: 'compact' });
      assert.equal(smallAlphaMd.includes('truncated='), false, 'Summaries with <= 50 entries must not emit pagination footer');

      assert.throws(() => getMemorySummary(wsPage63, 'workspace', { limit: 0 }), /Invalid limit/);
      assert.throws(() => getMemorySummary(wsPage63, 'workspace', { limit: 101 }), /Invalid limit/);
      assert.throws(() => getMemorySummary(wsPage63, 'workspace', { offset: -1 }), /Invalid offset/);

      // 63.2 Per-domain read cap (20/domain) + priority ranking (Workspace > Private > Team, fresh > stale, efficacy)
      writeMd63(wsMem63, 'z-ws-critical', { domain: 'k8s', alwaysLoad: true, verified: today63 });
      writeMd63(wsMem63, 'a-ws-stale', { domain: 'k8s', alwaysLoad: true, verified: '2023-01-01' });
      writeMd63(privMem63, 'z-priv-high-eff', { domain: 'k8s', alwaysLoad: true, verified: today63 });
      writeMd63(privMem63, 'a-priv-low-eff', { domain: 'k8s', alwaysLoad: true, verified: today63 });
      for (let i = 1; i <= 20; i++) {
        writeMd63(teamMem63, `a-team-${String(i).padStart(2, '0')}`, { domain: 'k8s', alwaysLoad: true, verified: today63 });
      }
      // Record verified high vs low efficacy on the two Private rules
      recordMemoryEfficacy('z-priv-high-eff', 'test_pass', { workspaceRoot: ws63, layer: 'private' });
      recordMemoryEfficacy('z-priv-high-eff', 'test_pass', { workspaceRoot: ws63, layer: 'private' });
      recordMemoryEfficacy('a-priv-low-eff', 'test_fail', { workspaceRoot: ws63, layer: 'private' });
      recordMemoryEfficacy('a-priv-low-eff', 'test_fail', { workspaceRoot: ws63, layer: 'private' });

      const k8sRes = await searchMemoriesBounded(ws63, {
        domains: ['k8s'],
        includeGeneralAlwaysLoad: false
      });
      assert.equal(k8sRes.alwaysLoadTotal, 24, 'Must report total eligible always_load entries before capping');
      assert.equal(k8sRes.alwaysLoad.length, 20, 'Per-domain read cap must enforce strictly 20 entries for hand-edited domains');
      assert.equal(k8sRes.alwaysLoadTruncated, true);
      assert.equal(k8sRes.alwaysLoad[0].slug, 'z-ws-critical', 'Fresh Workspace entry must rank first regardless of alphabetical slug');
      assert.equal(k8sRes.alwaysLoad[1].slug, 'a-ws-stale', 'Workspace tier must still outrank Private/Team');
      assert.equal(k8sRes.alwaysLoad[2].slug, 'z-priv-high-eff', 'Verified high-efficacy Private entry must outrank low-efficacy Private entry');
      assert.equal(k8sRes.alwaysLoad[3].slug, 'a-priv-low-eff', 'Private tier must outrank Team tier');
      // Verify getAlwaysLoadSummary shares the same priority ordering (used by SessionStart)
      const k8sSummary63 = getAlwaysLoadSummary(ws63, { domains: ['k8s'] });
      assert.equal(k8sSummary63.entries[0].slug, 'z-ws-critical', 'getAlwaysLoadSummary must prioritize fresh Workspace entries');

      // 63.3 Multi-domain round-robin fairness + aggregate cap (default 30) + overflow re-entry into ranked matches
      for (const dom of ['dom-a', 'dom-b', 'dom-c']) {
        for (let i = 1; i <= 15; i++) {
          const slug = `${dom}-${String(i).padStart(2, '0')}`;
          const desc = slug === 'dom-a-15'
            ? 'When resolving hyperquantum-canary-overflow-99 edge case'
            : `Standard invariant ${i} for ${dom}`;
          writeMd63(wsMem63, slug, { domain: dom, alwaysLoad: true, verified: today63, desc });
        }
      }
      for (let i = 1; i <= 8; i++) {
        writeMd63(wsMem63, `gen-guard-${String(i).padStart(2, '0')}`, { domain: 'general', alwaysLoad: true, verified: today63 });
      }
      await syncSqliteIndex(ws63);

      const multiDomRes = await searchMemoriesBounded(ws63, {
        domains: ['dom-a', 'dom-b', 'dom-c'],
        queries: ['hyperquantum-canary-overflow-99'],
        limit: 10,
        format: 'compact'
      });
      assert.equal(multiDomRes.alwaysLoadTotal, 53, 'Total eligible across 3 domains (45) + general (8) must equal 53');
      assert.equal(multiDomRes.alwaysLoad.length, 30, 'Default aggregate alwaysLoadLimit must cap output at 30');
      assert.equal(multiDomRes.alwaysLoadTruncated, true);
      assert.equal(multiDomRes.alwaysLoadLimit, 30);
      assert.deepEqual(multiDomRes.alwaysLoadCaps, { perDomain: 20, general: 10, aggregate: 30 });

      const countByDom63 = multiDomRes.alwaysLoad.reduce((acc, e) => {
        acc[e.domain] = (acc[e.domain] || 0) + 1;
        return acc;
      }, {});
      assert.equal(countByDom63['dom-a'], 10, 'Round-robin fairness must allocate 10 slots to dom-a');
      assert.equal(countByDom63['dom-b'], 10, 'Round-robin fairness must allocate 10 slots to dom-b');
      assert.equal(countByDom63['dom-c'], 10, 'Round-robin fairness must allocate 10 slots to dom-c');

      // Overflow re-entry: dom-a-15 was trimmed from alwaysLoad, so it MUST remain eligible to surface in ranked matches
      assert.equal(multiDomRes.alwaysLoad.some(e => e.slug === 'dom-a-15'), false, 'dom-a-15 should be trimmed from alwaysLoad');
      assert.ok(multiDomRes.matches.some(m => m.slug === 'dom-a-15'), 'Cap-trimmed always_load entry must re-enter ranked matches when relevant');

      // alwaysLoadLimit: 0 skips always_load cards cleanly while returning ranked matches
      const zeroAlRes = await searchMemoriesBounded(ws63, {
        domains: ['dom-a', 'dom-b'],
        queries: ['hyperquantum-canary-overflow-99'],
        alwaysLoadLimit: 0,
        limit: 5
      });
      assert.equal(zeroAlRes.alwaysLoad.length, 0);
      assert.equal(zeroAlRes.alwaysLoadTruncated, true);
      assert.ok(zeroAlRes.matches.some(m => m.slug === 'dom-a-15'));

      // 63.4 MCP stdio JSON-RPC schema bounds verification
      const kcMcp63 = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'mcp-server', 'index.js');
      const mcpCalls63 = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_memory_summary', arguments: { limit: 101, workspaceRoot: wsPage63 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_memory_summary', arguments: { offset: -1, workspaceRoot: wsPage63 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'search_memories', arguments: { domains: ['dom-a'], alwaysLoadLimit: 51, workspaceRoot: ws63 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'search_memories', arguments: { domains: ['dom-a'], alwaysLoadLimit: -1, workspaceRoot: ws63 } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search_memories', arguments: { domains: ['dom-a', 'dom-b', 'dom-c'], query: 'hyperquantum-canary-overflow-99', alwaysLoadLimit: 9, workspaceRoot: ws63 } } })
      ].join('\n') + '\n';

      const mcpRun63 = spawnSync(process.execPath, [kcMcp63], {
        input: mcpCalls63,
        env: { ...process.env, KC_STORAGE_DIR: storage63, KC_EMBEDDING_ENGINE: 'heuristic' },
        encoding: 'utf8'
      });
      assert.equal(mcpRun63.status, 0, `KC MCP stdio run failed: ${mcpRun63.stderr}`);
      const mcpMsgs63 = mcpRun63.stdout.trim().split('\n').map(l => JSON.parse(l));
      assert.equal(mcpMsgs63[0].result.isError, true, 'get_memory_summary with limit > 100 must fail Zod validation');
      assert.equal(mcpMsgs63[1].result.isError, true, 'get_memory_summary with offset < 0 must fail Zod validation');
      assert.equal(mcpMsgs63[2].result.isError, true, 'search_memories with alwaysLoadLimit > 50 must fail Zod validation');
      assert.equal(mcpMsgs63[3].result.isError, true, 'search_memories with alwaysLoadLimit < 0 must fail Zod validation');

      const boundedMcpPayload63 = JSON.parse(mcpMsgs63[4].result.content[0].text);
      assert.equal(boundedMcpPayload63.alwaysLoad.length, 9, 'MCP search_memories must enforce alwaysLoadLimit=9');
      assert.equal(boundedMcpPayload63.alwaysLoadTruncated, true);
      assert.ok(boundedMcpPayload63.matches.some(m => m.slug === 'dom-a-15'), 'MCP search_memories must allow overflow re-entry into matches');
    } finally {
      if (prevStorage63 === undefined) delete process.env.KC_STORAGE_DIR;
      else process.env.KC_STORAGE_DIR = prevStorage63;
    }
  }
  console.log('  ✔ Passed: Deterministic get_memory_summary pagination, per-domain & aggregate always_load read caps, round-robin fairness, and overflow re-entry verified.\n');

  // ==========================================
  console.log('Test 64: High-Severity Audit Regression Suite (All 12 Fixes)...');
  {
    const {
      syncSingleRepo
    } = await import('../plugins/syran-persona/skills/syran-clean-repos/scripts/clean-repos.mjs');
    const {
      runOnnxInstallWorker,
      triggerOnnxBackgroundInstall,
      evaluateOnnxBootstrapNeed,
      ONNX_LOCK_FILENAME,
      ONNX_FAIL_FILENAME
    } = await import('../plugins/knowledge-capture/bin/onnx-bootstrap.js');
    const {
      searchMemoriesBounded
    } = await import('../plugins/knowledge-capture/mcp-server/retrieval/hybrid-search.js');
    const {
      flushPendingTelemetry,
      loadScopedTelemetryMap,
      pickTelemetryEntry
    } = await import('../plugins/knowledge-capture/mcp-server/db/telemetry.js');
    const { createHash } = await import('node:crypto');

    const t64Root = path.join(tempRoot, 't64-high-severity');
    const storage64 = path.join(t64Root, 'kc-storage');
    fs.mkdirSync(path.join(storage64, 'private'), { recursive: true });
    fs.mkdirSync(path.join(storage64, 'team'), { recursive: true });
    const prevStorage64 = process.env.KC_STORAGE_DIR;
    const prevConvId64 = process.env.ANTIGRAVITY_CONVERSATION_ID;
    process.env.KC_STORAGE_DIR = storage64;

    try {
      // 64.1 Bug 1: clean-repos.mjs --include-squash-merged verifies headRefOid SHA before git branch -D
      const bare64 = path.join(t64Root, 'bare.git');
      const repo64 = path.join(t64Root, 'repo64');
      fs.mkdirSync(bare64, { recursive: true });
      fs.mkdirSync(repo64, { recursive: true });
      const gitEnv64 = {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com'
      };
      const runGit64 = (cwd, args) => {
        const res = spawnSync('git', args, { cwd, env: gitEnv64, encoding: 'utf8', windowsHide: true });
        assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
        return (res.stdout || '').trim();
      };
      runGit64(bare64, ['init', '--bare', '-b', 'main']);
      runGit64(repo64, ['init', '-b', 'main']);
      runGit64(repo64, ['remote', 'add', 'origin', bare64]);
      fs.writeFileSync(path.join(repo64, 'README.md'), 'init\n', 'utf8');
      runGit64(repo64, ['add', '.']);
      runGit64(repo64, ['commit', '-m', 'init']);
      runGit64(repo64, ['push', '-u', 'origin', 'main']);

      // Branch A: tip SHA matches merged PR headRefOid -> safe to delete
      runGit64(repo64, ['checkout', '-b', 'feature/squash-exact']);
      fs.writeFileSync(path.join(repo64, 'a.txt'), 'squash\n', 'utf8');
      runGit64(repo64, ['add', '.']);
      runGit64(repo64, ['commit', '-m', 'squash branch commit']);
      const exactSha = runGit64(repo64, ['rev-parse', 'HEAD']);

      // Branch B: reused branch name with NEW unmerged commit whose SHA != old merged PR headRefOid -> MUST NOT delete
      runGit64(repo64, ['checkout', 'main']);
      runGit64(repo64, ['checkout', '-b', 'feature/reused-name']);
      fs.writeFileSync(path.join(repo64, 'b.txt'), 'old pr commit\n', 'utf8');
      runGit64(repo64, ['add', '.']);
      runGit64(repo64, ['commit', '-m', 'old merged pr tip']);
      const oldReusedSha = runGit64(repo64, ['rev-parse', 'HEAD']);
      fs.writeFileSync(path.join(repo64, 'b2.txt'), 'brand new unmerged work\n', 'utf8');
      runGit64(repo64, ['add', '.']);
      runGit64(repo64, ['commit', '-m', 'new unmerged work on reused branch']);

      runGit64(repo64, ['checkout', 'main']);
      const cleanRes64 = syncSingleRepo(repo64, {
        includeSquashMerged: true,
        fetchMergedPRBranchesFn: () => new Map([
          ['feature/squash-exact', new Set([exactSha])],
          ['feature/reused-name', new Set([oldReusedSha])]
        ])
      });
      assert.equal(cleanRes64.status, 'synced');
      assert.ok(cleanRes64.deletedBranches.includes('feature/squash-exact'), 'Exact SHA squash-merged branch must be deleted');
      assert.equal(cleanRes64.deletedBranches.includes('feature/reused-name'), false, 'Reused branch name with new unmerged commits must NOT be deleted');
      assert.ok(cleanRes64.remainingBranches.includes('feature/reused-name'), 'Reused branch with unmerged commits must remain intact');

      // 64.2 Bugs 2 & 11: Stop Capture Gate checkpoint progression, >5MB streaming, and conversationKey traversal guard
      const wsGate64 = path.join(t64Root, 'ws-gate64');
      fs.mkdirSync(wsGate64, { recursive: true });
      const transcript64 = path.join(t64Root, 'transcript-big.jsonl');
      const convKey64 = 'conv_bug2_progression';
      const pad64 = 'x'.repeat(1024 * 64);
      const bigLines = [
        JSON.stringify({ type: 'tool_use', name: 'write_file', id: 't1' })
      ];
      for (let i = 0; i < 86; i++) {
        bigLines.push(JSON.stringify({ type: 'assistant', text: pad64 }));
      }
      bigLines.push(JSON.stringify({ type: 'tool_use', name: 'edit_file', id: 't2' }));
      fs.writeFileSync(transcript64, bigLines.join('\n') + '\n', 'utf8');
      assert.ok(fs.statSync(transcript64).size > 5 * 1024 * 1024, 'Synthetic transcript must exceed 5 MB');

      const sig64 = inspectTranscriptSignals(transcript64);
      assert.equal(sig64.mutatingToolCount, 2, 'Chunked JSONL reader must count mutating tool calls across >5MB transcripts without tail truncation');

      // Verify capture checkpoint progression: after memory_already_captured, subsequent edits MUST trigger again
      const wsMem64 = path.join(wsGate64, '.agents', 'rules', 'memory');
      fs.mkdirSync(wsMem64, { recursive: true });
      const baseSnap64 = recordSessionBaseline(wsGate64, { session_id: convKey64 });
      assert.ok(baseSnap64);

      // Simulate first edit + memory capture
      const shortTranscript64 = path.join(t64Root, 'transcript-short.jsonl');
      fs.writeFileSync(
        shortTranscript64,
        JSON.stringify({ type: 'tool_use', name: 'write_file', id: 'm1' }) + '\n',
        'utf8'
      );
      const memFile1 = path.join(wsMem64, 'lesson-one.md');
      fs.writeFileSync(memFile1, '---\nname: lesson-one\ntype: convention\ndomain: general\ndescription: first\nverified: 2026-01-01\n---\n# One\n', 'utf8');
      const future1 = new Date(Date.now() + 2000);
      fs.utimesSync(memFile1, future1, future1);

      const evalCaptured = evaluateStopCaptureGate(wsGate64, {
        platform: 'claude',
        session_id: convKey64,
        transcript_path: shortTranscript64
      });
      assert.equal(evalCaptured.shouldContinue, false);
      assert.equal(evalCaptured.skipReason, 'memory_already_captured');
      assert.equal(evalCaptured.recordCaptureCheckpoint, true);
      clearCaptureGateFollowup(evalCaptured.conversationKey, evalCaptured);

      // Now simulate a SECOND edit later in the same conversation (without capturing another memory yet)
      fs.appendFileSync(
        shortTranscript64,
        JSON.stringify({ type: 'tool_use', name: 'edit_file', id: 'm2' }) + '\n',
        'utf8'
      );
      const evalNextWork = evaluateStopCaptureGate(wsGate64, {
        platform: 'claude',
        session_id: convKey64,
        transcript_path: shortTranscript64
      });
      assert.equal(evalNextWork.shouldContinue, true, 'Subsequent edits after a prior memory capture in the same conversation must re-enable the capture gate');
      assert.ok(evalNextWork.signals.includes('artifact_mutated'));

      // conversationKey traversal rejection
      assert.throws(
        () => clearCaptureGateFollowup('../../escape-key'),
        /Invalid conversationKey/
      );
      assert.equal(readCaptureGateState('../../escape-key'), null, 'readCaptureGateState must refuse traversal keys');

      // 64.3 Bug 3: ONNX worker verifies @xenova/transformers actually installed + lockfile child PID handoff
      const onnxPlugin64 = path.join(t64Root, 'onnx-plugin');
      const onnxMcp64 = path.join(onnxPlugin64, 'mcp-server');
      const onnxStorage64 = path.join(t64Root, 'onnx-storage');
      fs.mkdirSync(onnxMcp64, { recursive: true });
      fs.mkdirSync(onnxStorage64, { recursive: true });
      fs.writeFileSync(path.join(onnxMcp64, 'package.json'), JSON.stringify({ name: 'mock-mcp', version: '1.0.0' }), 'utf8');

      const workerFail64 = await runOnnxInstallWorker({
        mcpServerDir: onnxMcp64,
        storageDir: onnxStorage64,
        execFn: () => ({ status: 0 }),
        isInstalledFn: () => false,
        now: 1_700_000_000_000
      });
      assert.equal(workerFail64.ok, false, 'Worker must fail when npm exits 0 but @xenova/transformers is still missing');
      assert.equal(fs.existsSync(path.join(onnxStorage64, ONNX_FAIL_FILENAME)), true, 'Worker must write failure cooldown file to prevent infinite loop');
      const needAfterFail64 = evaluateOnnxBootstrapNeed({
        pluginRoot: onnxPlugin64,
        storageDir: onnxStorage64,
        isInstalledFn: () => false,
        now: 1_700_000_001_000
      });
      assert.equal(needAfterFail64.reason, 'failure_cooldown');

      const onnxStoragePid64 = path.join(t64Root, 'onnx-storage-pid');
      fs.mkdirSync(onnxStoragePid64, { recursive: true });
      const trigRes64 = triggerOnnxBackgroundInstall({
        pluginRoot: onnxPlugin64,
        storageDir: onnxStoragePid64,
        isInstalledFn: () => false,
        spawnFn: () => ({ pid: 54321, on: () => {}, unref: () => {} }),
        now: 1_700_000_000_000
      });
      assert.equal(trigRes64.status, 'started');
      const lockPayload64 = JSON.parse(fs.readFileSync(path.join(onnxStoragePid64, ONNX_LOCK_FILENAME), 'utf8'));
      assert.equal(lockPayload64.pid, 54321, 'Lockfile must immediately record spawned child PID');

      // 64.4 Bug 4: OrderedStdioTransport invalid JSON-RPC envelope never deadlocks + initialize null override fix
      const kcMcp64 = path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'mcp-server', 'index.js');
      const mcpInput64 = [
        JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: [] }),
        JSON.stringify({ jsonrpc: '2.0', id: {}, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: null, capabilities: null } }),
        JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' })
      ].join('\n') + '\n';
      const mcpRun64 = spawnSync(process.execPath, [kcMcp64], {
        input: mcpInput64,
        env: { ...process.env, KC_STORAGE_DIR: storage64, KC_EMBEDDING_ENGINE: 'heuristic' },
        encoding: 'utf8',
        timeout: 15000
      });
      assert.equal(mcpRun64.status, 0, `MCP server must not hang or crash on malformed JSON-RPC envelopes: ${mcpRun64.stderr}`);
      const mcpMsgs64 = mcpRun64.stdout.trim().split('\n').map(l => JSON.parse(l));
      assert.equal(mcpMsgs64.length, 5, 'All 5 JSON-RPC requests must receive responses without deadlocking');
      assert.equal(mcpMsgs64[0].error?.code, -32600);
      assert.equal(mcpMsgs64[1].error?.code, -32600);
      assert.equal(mcpMsgs64[2].error?.code, -32600);
      assert.ok(mcpMsgs64[3].result?.serverInfo?.name === 'knowledge-capture', 'initialize with null clientInfo/capabilities must succeed via fixed spread');
      assert.deepEqual(mcpMsgs64[4].result, {}, 'Subsequent ping after malformed requests must succeed');

      // 64.5 Bug 5: Basename collision protection in saveMemoryEntry, deleteMemoryEntry, and mergeMemoryEntries
      const wsStore64 = path.join(t64Root, 'ws-store64');
      const wsStoreMem64 = path.join(wsStore64, '.agents', 'rules', 'memory');
      fs.mkdirSync(path.join(wsStoreMem64, 'nested'), { recursive: true });
      const fooFile64 = path.join(wsStoreMem64, 'foo.md');
      fs.writeFileSync(fooFile64, '---\nname: bar\ntype: convention\ndomain: general\ndescription: Bar memory\nverified: 2026-01-01\n---\n# Bar\n', 'utf8');
      const nestedBaz64 = path.join(wsStoreMem64, 'nested', 'baz.md');
      fs.writeFileSync(nestedBaz64, '---\nname: qux\ntype: convention\ndomain: general\ndescription: Qux memory\nverified: 2026-01-01\n---\n# Qux\n', 'utf8');

      const badDel64 = deleteMemoryEntry(wsStore64, { layer: 'workspace', slug: 'foo' });
      assert.equal(badDel64.success, false, 'deleteMemoryEntry must refuse to delete foo.md when its canonical slug is bar');
      assert.equal(fs.existsSync(fooFile64), true, 'foo.md (slug bar) must remain on disk');

      assert.throws(
        () => saveMemoryEntry(wsStore64, { layer: 'workspace', slug: 'foo', title: 'Foo', why: 'w', howToApply: 'h', description: 'd' }),
        /belongs to memory 'bar'/
      );
      assert.equal(fs.readFileSync(fooFile64, 'utf8').includes('name: bar'), true, 'foo.md must not be overwritten');

      const saveBaz64 = saveMemoryEntry(wsStore64, { layer: 'workspace', slug: 'baz', title: 'Baz', why: 'w', howToApply: 'h', description: 'd' });
      assert.equal(saveBaz64.success, true);
      assert.equal(fs.existsSync(nestedBaz64), true, 'Saving flat baz must NOT unlink unrelated nested/baz.md (slug qux)');
      assert.equal(fs.existsSync(path.join(wsStoreMem64, 'baz.md')), true);

      mergeMemoryEntries(wsStore64, {
        layer: 'workspace',
        targetSlug: 'merged-target',
        sourceSlugs: ['foo'],
        title: 'Merged',
        why: 'w',
        howToApply: 'h',
        description: 'd'
      });
      assert.equal(fs.existsSync(fooFile64), true, 'mergeMemoryEntries must NOT unlink foo.md when its canonical slug is bar');

      // 64.6 Bug 6: searchMemoriesBounded emits recall telemetry once per returned match (no multi-query inflation or dropped-hit telemetry)
      const wsTel64 = path.join(t64Root, 'ws-tel64');
      saveMemoryEntry(wsTel64, {
        layer: 'workspace',
        slug: 'tel-winner',
        domain: 'telemetry',
        title: 'Telemetry Winner',
        description: 'zephyr-alpha zephyr-beta zephyr-gamma canonical rule',
        why: 'zephyr-alpha zephyr-beta zephyr-gamma',
        howToApply: 'zephyr-alpha zephyr-beta zephyr-gamma'
      });
      saveMemoryEntry(wsTel64, {
        layer: 'workspace',
        slug: 'tel-loser',
        domain: 'telemetry',
        title: 'Telemetry Loser',
        description: 'zephyr-alpha secondary note',
        why: 'minor note',
        howToApply: 'minor note'
      });
      await syncSqliteIndex(wsTel64);
      const bounded64 = await searchMemoriesBounded(wsTel64, {
        queries: ['zephyr-alpha', 'zephyr-beta', 'zephyr-gamma'],
        limit: 1,
        recordRecall: true
      });
      flushPendingTelemetry();
      assert.equal(bounded64.matches.length, 1);
      const winnerSlug64 = bounded64.matches[0].slug;
      const loserSlug64 = winnerSlug64 === 'tel-winner' ? 'tel-loser' : 'tel-winner';
      const telMap64 = loadScopedTelemetryMap(wsTel64);
      const wsId64 = normalizeWorkspaceId(wsTel64);
      const winnerStats64 = pickTelemetryEntry(telMap64, wsId64, 'workspace', '', winnerSlug64);
      const loserStats64 = pickTelemetryEntry(telMap64, wsId64, 'workspace', '', loserSlug64);
      assert.equal(winnerStats64?.recalled_count, 1, 'Returned match across 3 queries must record exactly 1 recall event, not 3');
      assert.equal(loserStats64?.recalled_count || 0, 0, 'Truncated non-returned hit must record 0 recall events');

      // 64.7 Bug 7: setup.js uses --no-package-lock --omit=dev & kc-init/SKILL.md passes --no-install
      const setupSrc64 = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'bin', 'setup.js'), 'utf8');
      assert.ok(setupSrc64.includes("'--no-package-lock'") && setupSrc64.includes("'--omit=dev'"), 'setup.js must install optional deps without mutating package.json or lockfile');
      assert.equal(setupSrc64.includes("'@xenova/transformers']"), false, 'setup.js must not run npm install @xenova/transformers directly into dependencies');
      const kcInitMd64 = fs.readFileSync(path.resolve(process.cwd(), 'plugins', 'knowledge-capture', 'skills', 'kc-init', 'SKILL.md'), 'utf8');
      assert.ok(kcInitMd64.includes('setup.js" --no-install --private-url'), 'kc-init Step 5 must pass --no-install');

      // 64.8 Bug 8: YAML parser preserves multiline block scalars, multiline flow arrays, leading @, multi-quoted scalars, and inline comments
      const yamlAt64 = parseYamlFrontmatter(
        '---\nname: at-rule\ntype: convention\ndomain: general\ndescription: @scope/pkg rule with "foo" or "bar"\nverified: 2026-01-01\n---\n# Body\n'
      );
      assert.equal(yamlAt64.frontmatter.description, '@scope/pkg rule with "foo" or "bar"');

      const yamlLenient64 = parseYamlFrontmatter(
        [
          '---',
          'name: lenient-rule',
          'type: convention',
          'domain: general',
          'always_load: true # optional',
          'broken: [unclosed',
          'description: |',
          '  First line of description',
          '  Second line of description',
          'related: [',
          '  alpha-rule,',
          '  beta-rule',
          ']',
          'verified: 2026-01-01',
          '---',
          '# Body'
        ].join('\n')
      );
      assert.equal(yamlLenient64.frontmatter.always_load, true, 'Lenient fallback must strip inline # comments from unquoted booleans');
      assert.ok(yamlLenient64.frontmatter.description.includes('First line') && yamlLenient64.frontmatter.description.includes('Second line'), 'Lenient fallback must preserve multiline | block scalars');
      assert.deepEqual(yamlLenient64.frontmatter.related, ['alpha-rule', 'beta-rule'], 'Lenient fallback must preserve multiline [...] flow arrays');

      // 64.9 Bug 9: validate_drawio.py handles parent cycles, bad numbers, multi-diagram XML, and 0-width SVG
      let pyCmd64 = null;
      for (const candidate of ['python3', 'python']) {
        const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
        if (probe.status === 0 && /Python 3\./.test(`${probe.stdout}${probe.stderr}`)) {
          pyCmd64 = candidate;
          break;
        }
      }
      assert.ok(pyCmd64, 'Python 3 required for Bug 9 verification');
      const drawioScript64 = path.resolve(process.cwd(), 'plugins', 'architecture-drawings', 'scripts', 'validate_drawio.py');
      const noAsarEnv64 = { ...process.env, DRAWIO_ASAR: path.join(t64Root, 'no.asar') };

      const cyclicDrawio64 = path.join(t64Root, 'cyclic.drawio');
      fs.writeFileSync(cyclicDrawio64, [
        '<mxfile host="Electron"><diagram name="Cyclic"><mxGraphModel pageWidth="bad" pageHeight="600"><root>',
        '<mxCell id="0"/><mxCell id="1" parent="0"/>',
        '<mxCell id="a" vertex="1" parent="b"><mxGeometry x="abc" y="0" width="60" height="60" as="geometry"/></mxCell>',
        '<mxCell id="b" vertex="1" parent="a"><mxGeometry x="10" y="10" width="60" height="60" as="geometry"/></mxCell>',
        '</root></mxGraphModel></diagram></mxfile>'
      ].join('\n'), 'utf8');
      const cyclicRun64 = spawnSync(pyCmd64, [drawioScript64, cyclicDrawio64], { env: noAsarEnv64, encoding: 'utf8', timeout: 10000 });
      assert.equal(cyclicRun64.status, 1, 'Cyclic/invalid diagram must fail cleanly with exit 1');
      assert.ok(cyclicRun64.stdout.includes('cyclic parent chain'), 'Validator must report cyclic parent chain');
      assert.ok(cyclicRun64.stdout.includes('non-numeric mxGeometry'), 'Validator must report non-numeric geometry');
      assert.equal(cyclicRun64.stderr.includes('Traceback'), false, 'Validator must never raise an uncaught Python traceback');

      const multiPageDrawio64 = path.join(t64Root, 'multi.drawio');
      fs.writeFileSync(multiPageDrawio64, [
        '<mxfile host="Electron">',
        '<diagram name="Tab1"><mxGraphModel pageWidth="800" pageHeight="600"><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="leg1" value="Flow: data" vertex="1" parent="1"><mxGeometry x="10" y="10" width="120" height="40" as="geometry"/></mxCell></root></mxGraphModel></diagram>',
        '<diagram name="Tab2"><mxGraphModel pageWidth="800" pageHeight="600"><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="leg2" value="Flow: control" vertex="1" parent="1"><mxGeometry x="10" y="10" width="120" height="40" as="geometry"/></mxCell></root></mxGraphModel></diagram>',
        '</mxfile>'
      ].join('\n'), 'utf8');
      const multiRun64 = spawnSync(pyCmd64, [drawioScript64, multiPageDrawio64], { env: noAsarEnv64, encoding: 'utf8', timeout: 10000 });
      assert.equal(multiRun64.status, 0, `Multi-diagram file must not report false Duplicate cell id errors: ${multiRun64.stdout}`);
      assert.equal(multiRun64.stdout.includes("Duplicate cell id '0'"), false);

      // Zero-width SVG ZeroDivisionError guard with synthetic ASAR
      const zeroAsar64 = path.join(t64Root, 'zero.asar');
      const buildAsar64 = (outPath, filesMap) => {
        const rootTree = { files: {} };
        const chunks = [];
        let offset = 0;
        for (const [relPath, content] of Object.entries(filesMap)) {
          const buf = Buffer.from(content, 'utf8');
          const hash = createHash('sha256').update(buf).digest('hex');
          const parts = relPath.split('/').filter(Boolean);
          let cur = rootTree;
          for (let i = 0; i < parts.length - 1; i++) {
            cur.files[parts[i]] ??= { files: {} };
            cur = cur.files[parts[i]];
          }
          cur.files[parts[parts.length - 1]] = { size: buf.length, offset: String(offset), integrity: { algorithm: 'SHA256', hash } };
          chunks.push(buf);
          offset += buf.length;
        }
        const jsonBuf = Buffer.from(JSON.stringify(rootTree), 'utf8');
        const alignedLen = (jsonBuf.length + 3) & ~3;
        const pad = Buffer.alloc(alignedLen - jsonBuf.length, 0);
        const header = Buffer.alloc(16);
        header.writeUInt32LE(4, 0);
        header.writeUInt32LE(8 + alignedLen, 4);
        header.writeUInt32LE(4 + alignedLen, 8);
        header.writeUInt32LE(jsonBuf.length, 12);
        fs.writeFileSync(outPath, Buffer.concat([header, jsonBuf, pad, ...chunks]));
      };
      buildAsar64(zeroAsar64, {
        'drawio/src/main/webapp/stencils/aws4.xml': '<shapes></shapes>',
        'drawio/src/main/webapp/img/lib/azure2/compute/zero.svg': '<svg width="0" height="64"></svg>'
      });
      const zeroSvgDrawio64 = path.join(t64Root, 'zerosvg.drawio');
      fs.writeFileSync(zeroSvgDrawio64, [
        '<mxfile host="Electron"><diagram name="ZeroSvg"><mxGraphModel pageWidth="800" pageHeight="600"><root>',
        '<mxCell id="0"/><mxCell id="1" parent="0"/>',
        '<mxCell id="az1" value="Zero" style="shape=image;image=img/lib/azure2/compute/zero.svg;" vertex="1" parent="1"><mxGeometry x="20" y="20" width="64" height="64" as="geometry"/></mxCell>',
        '<mxCell id="leg" value="Flow: ok" vertex="1" parent="1"><mxGeometry x="20" y="120" width="120" height="40" as="geometry"/></mxCell>',
        '</root></mxGraphModel></diagram></mxfile>'
      ].join('\n'), 'utf8');
      const zeroSvgRun64 = spawnSync(pyCmd64, [drawioScript64, '--asar', zeroAsar64, zeroSvgDrawio64], { encoding: 'utf8', timeout: 10000 });
      assert.equal(zeroSvgRun64.status, 0, `Zero-width SVG must not trigger ZeroDivisionError: ${zeroSvgRun64.stderr}`);
      assert.equal(zeroSvgRun64.stderr.includes('ZeroDivisionError'), false);

      // 64.10 Bug 10: Symlink containment on studio-launcher.js and realpath extension check on ingestTeamAdr
      const wsSym64 = path.join(t64Root, 'ws-sym64');
      fs.mkdirSync(wsSym64, { recursive: true });
      const secretEnv64 = path.join(wsSym64, 'secret.env');
      fs.writeFileSync(secretEnv64, 'SECRET_KEY=topsecret\n', 'utf8');
      const symlinkAdr64 = path.join(wsSym64, 'disguised-adr.md');
      let canCreateFileSymlink = false;
      try {
        fs.symlinkSync(secretEnv64, symlinkAdr64, 'file');
        canCreateFileSymlink = true;
      } catch {}
      if (canCreateFileSymlink) {
        assert.throws(
          () => ingestTeamAdr(wsSym64, symlinkAdr64),
          /Unsupported ADR file extension/,
          'ingestTeamAdr must reject .md symlinks whose realpath target is .env'
        );

        const outsideHtml64 = path.join(t64Root, 'outside-target.html');
        fs.writeFileSync(outsideHtml64, 'ORIGINAL_SENTINEL', 'utf8');
        const artDir64 = path.join(t64Root, 'studio-art-sym');
        fs.mkdirSync(artDir64, { recursive: true });
        fs.symlinkSync(outsideHtml64, path.join(artDir64, 'memory-studio.html'), 'file');
        await assert.rejects(
          () => renderVisualMemoryStudio(wsSym64, { mode: 'in_chat', artifactDir: artDir64, fileName: 'memory-studio.html' }),
          /Security error/
        );
        assert.equal(fs.readFileSync(outsideHtml64, 'utf8'), 'ORIGINAL_SENTINEL', 'Studio launcher must never overwrite symlink targets');
      }

      // Verify ANTIGRAVITY_CONVERSATION_ID with path separators falls back cleanly
      process.env.ANTIGRAVITY_CONVERSATION_ID = 'bad/conv\\id';
      const studioSafe64 = await renderVisualMemoryStudio(wsSym64, { mode: 'in_chat', fileName: 'conv-guard.html' });
      assert.ok(typeof studioSafe64.artifactPath === 'string' && studioSafe64.artifactPath.length > 0);
      assert.equal(studioSafe64.artifactPath.includes('bad'), false, 'ANTIGRAVITY_CONVERSATION_ID containing slashes must not be used as artifact path');

      // 64.11 Bug 12: drift-detector.js handles non-string pkg.engines.node without crashing
      const wsDrift64 = path.join(t64Root, 'ws-drift64');
      fs.mkdirSync(wsDrift64, { recursive: true });
      fs.writeFileSync(path.join(wsDrift64, 'package.json'), JSON.stringify({ name: 'bad-engines', engines: { node: 20 } }), 'utf8');
      saveMemoryEntry(wsDrift64, {
        layer: 'workspace',
        slug: 'node-runtime-note',
        domain: 'general',
        title: 'Node Version',
        description: 'When using Node runtime',
        why: 'Uses Node 18 compatibility',
        howToApply: 'Test on Node 18'
      });
      const driftRes64 = await detectContradictionsAndDrift(wsDrift64, { scope: 'workspace' });
      assert.equal(driftRes64.total_memories_checked >= 1, true, 'detectContradictionsAndDrift must handle non-string pkg.engines.node gracefully');
    } finally {
      if (prevStorage64 === undefined) delete process.env.KC_STORAGE_DIR;
      else process.env.KC_STORAGE_DIR = prevStorage64;
      if (prevConvId64 === undefined) delete process.env.ANTIGRAVITY_CONVERSATION_ID;
      else process.env.ANTIGRAVITY_CONVERSATION_ID = prevConvId64;
    }
  }
  console.log('  ✔ Passed: All 12 High-Severity audit fixes verified via deterministic regression tests.\n');

  console.log('============================================================');
  console.log('🎉 ALL TESTS PASSED SUCCESSFULLY!');
  console.log('============================================================\n');
} finally {
  await teardown();
}
