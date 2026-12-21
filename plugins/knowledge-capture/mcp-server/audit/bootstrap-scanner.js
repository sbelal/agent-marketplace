import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getGitExecEnv, stripMdExt } from '../core/storage-paths.js';
import { parseYamlFrontmatter, serializeYamlFrontmatter } from '../core/yaml-parser.js';
import { findMarkdownFiles, scanLayerEntries } from '../retrieval/shadow-resolver.js';
import { atomicWriteFileSync, parsePorcelainZ, filterDirtyEntriesForSubdirs } from '../core/memory-store.js';

const MAX_ADR_BYTES = 2 * 1024 * 1024;
const ALLOWED_ADR_EXTENSIONS = new Set(['.md', '.markdown', '.txt']);

function extractHeadingTitle(markdown, fallback) {
  if (!markdown || typeof markdown !== 'string') return fallback;
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
  const titleMatch = withoutFences.match(/^\s*#\s+(.+)$/m);
  return titleMatch ? titleMatch[1].trim() : fallback;
}

/**
 * Ingests an Architectural Decision Record (ADR) file cleanly into memory.
 */
export function ingestTeamAdr(workspaceRoot, adrFilePath, options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  if (!adrFilePath || typeof adrFilePath !== 'string' || !adrFilePath.trim()) {
    throw new Error('A valid ADR file path is required.');
  }
  const resolvedWorkspace = path.resolve(workspaceRoot || process.cwd());
  const resolvedAdrPath = path.isAbsolute(adrFilePath)
    ? path.resolve(adrFilePath)
    : path.resolve(resolvedWorkspace, adrFilePath);

  if (safeOpts.allowExternalPath !== true) {
    const rel = path.relative(resolvedWorkspace, resolvedAdrPath);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      throw new Error(`Security error: ADR path "${adrFilePath}" must resolve inside workspace "${resolvedWorkspace}".`);
    }
  }

  if (!fs.existsSync(resolvedAdrPath)) {
    throw new Error(`ADR file not found at ${resolvedAdrPath}`);
  }
  const stat = fs.statSync(resolvedAdrPath);
  if (!stat.isFile()) {
    throw new Error(`ADR path is not a regular file: ${resolvedAdrPath}`);
  }
  const realAdr = fs.realpathSync(resolvedAdrPath);
  if (safeOpts.allowExternalPath !== true && fs.existsSync(resolvedWorkspace)) {
    const realWs = fs.realpathSync(resolvedWorkspace);
    const realRel = path.relative(realWs, realAdr);
    if (!realRel || realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {
      throw new Error(`Security error: ADR symlink resolves outside workspace "${realWs}".`);
    }
  }
  const ext = path.extname(resolvedAdrPath).toLowerCase();
  const realExt = path.extname(realAdr).toLowerCase();
  if (!ALLOWED_ADR_EXTENSIONS.has(ext) || !ALLOWED_ADR_EXTENSIONS.has(realExt)) {
    const badExt = !ALLOWED_ADR_EXTENSIONS.has(ext) ? ext : realExt;
    throw new Error(`Unsupported ADR file extension "${badExt || '(none)'}". Expected .md, .markdown, or .txt.`);
  }
  if (stat.size > MAX_ADR_BYTES) {
    throw new Error(`ADR file exceeds maximum allowed size of ${MAX_ADR_BYTES} bytes.`);
  }

  const targetLayer = String(safeOpts.targetLayer || 'workspace').trim().toLowerCase();
  if (targetLayer === 'team/') {
    throw new Error('Invalid targetLayer "team/". Specify a team repository slug after "team/".');
  }
  const isTeamLayer = targetLayer === 'team' || targetLayer.startsWith('team/');
  if (targetLayer !== 'workspace' && targetLayer !== 'private' && !isTeamLayer) {
    throw new Error(`Invalid targetLayer "${safeOpts.targetLayer}". Expected 'workspace', 'private', 'team', or 'team/<slug>'.`);
  }
  const rawContent = fs.readFileSync(resolvedAdrPath, 'utf8');
  const parsedAdr = rawContent.trimStart().startsWith('---')
    ? parseYamlFrontmatter(rawContent, { applyDefaults: false })
    : { frontmatter: {}, body: rawContent };
  const content = parsedAdr.body || '';
  const baseName = path.basename(resolvedAdrPath, path.extname(resolvedAdrPath));
  let slug = `adr-${baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.replace(/--+/g, '-').replace(/^-|-$/g, '') || 'adr-entry';
  if (slug === 'adr') slug = 'adr-entry';

  const paths = resolveStoragePaths(resolvedWorkspace);
  let targetDir = paths.workspaceDir;
  let matchedRepo = null;
  if (targetLayer === 'private') {
    targetDir = paths.privateDir;
  } else if (isTeamLayer) {
    const specifiedSlug = safeOpts.teamSlug || (targetLayer.startsWith('team/') ? targetLayer.slice(5).trim() : null);
    if (targetLayer.startsWith('team/') && !specifiedSlug) {
      throw new Error('Invalid targetLayer: team repository slug cannot be empty.');
    }
    if (paths.activeTeamDirs && paths.activeTeamDirs.length > 0) {
      matchedRepo = specifiedSlug
        ? paths.activeTeamDirs.find(r => r.slug.toLowerCase() === specifiedSlug.toLowerCase())
        : paths.activeTeamDirs[0];
      if (!matchedRepo) {
        throw new Error(`Team repository '${specifiedSlug}' was not found in settings or is not active.`);
      }
      targetDir = matchedRepo.dir;
    } else if (paths.settings?.teamRepos && paths.settings.teamRepos.length > 0) {
      throw new Error('No active team repositories are configured in settings.');
    } else if (specifiedSlug && specifiedSlug.toLowerCase() !== 'default') {
      throw new Error(`Team repository '${specifiedSlug}' was not found in settings or is not active.`);
    } else {
      targetDir = paths.teamDir;
    }
  }

  if (isTeamLayer && !fs.existsSync(path.join(targetDir, '.git'))) {
    throw new Error(`Team repository at '${targetDir}' is not initialized with Git. Run /kc-init first.`);
  }

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const title = extractHeadingTitle(content, `ADR: ${baseName}`);

  const frontmatter = {
    name: slug,
    type: 'convention',
    domain: 'architecture',
    description: `When architectural decisions relating to ${title} apply`,
    verified: new Date().toISOString().slice(0, 10),
    related: []
  };

  const serialized = serializeYamlFrontmatter(frontmatter, content);
  const targetFile = path.join(targetDir, `${slug}.md`);

  let branchName = null;
  if (isTeamLayer) {
    const gitEnv = getGitExecEnv();
    const dirtyRaw = execFileSync('git', ['status', '--porcelain', '-z'], {
      cwd: targetDir,
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const dirtyEntries = filterDirtyEntriesForSubdirs(targetDir, parsePorcelainZ(dirtyRaw), matchedRepo?.excludeDirs || []);
    if (dirtyEntries.length > 0) {
      throw new Error(`Team repository at '${targetDir}' has uncommitted changes. Commit or stash before ingesting ADR.`);
    }

    let hasCommits = false;
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
        cwd: targetDir,
        env: gitEnv,
        stdio: 'ignore'
      });
      hasCommits = true;
    } catch {}

    const desiredBranch = `adr/${slug}`;
    let baseBranch = null;
    try {
      const sym = execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', '--short'], {
        cwd: targetDir,
        env: gitEnv,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (sym) baseBranch = sym.replace(/^origin\//, '');
    } catch {}
    if (!baseBranch) {
      for (const cand of ['main', 'master']) {
        try {
          execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${cand}`], {
            cwd: targetDir,
            env: gitEnv,
            stdio: 'ignore'
          });
          baseBranch = cand;
          break;
        } catch {}
      }
    }
    if (!baseBranch && hasCommits) {
      try {
        const cur = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
          cwd: targetDir,
          env: gitEnv,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim();
        if (cur && cur !== 'HEAD' && !cur.startsWith('promote/') && !cur.startsWith('adr/')) {
          baseBranch = cur;
        }
      } catch {}
    }
    if (!baseBranch && hasCommits) {
      try {
        const localBranches = execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], {
          cwd: targetDir,
          env: gitEnv,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore']
        })
          .split(/\r?\n/)
          .map(b => b.trim())
          .filter(b => b && !b.startsWith('promote/') && !b.startsWith('adr/'));
        if (localBranches.length > 0) {
          baseBranch = localBranches[0];
        }
      } catch {}
    }
    if (hasCommits && !baseBranch) {
      throw new Error(`Could not determine a non-promotion base branch for team repository at '${targetDir}'. Checkout the default branch before ingesting ADR.`);
    }

    if (hasCommits && baseBranch) {
      execFileSync('git', ['checkout', baseBranch], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
    }

    if (hasCommits) {
      execFileSync('git', ['checkout', '-B', desiredBranch], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
    } else {
      try {
        execFileSync('git', ['checkout', '-b', desiredBranch], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
      } catch {
        execFileSync('git', ['symbolic-ref', 'HEAD', `refs/heads/${desiredBranch}`], { cwd: targetDir, env: gitEnv, stdio: 'ignore' });
      }
    }
    branchName = desiredBranch;
  }

  atomicWriteFileSync(targetFile, serialized, 'utf8');

  return {
    success: true,
    slug,
    title,
    layer: targetLayer,
    branch: branchName,
    path: targetFile
  };
}

/**
 * Deterministic repository governance and tooling artifact inventory scanner (/kc-bootstrap).
 * Discovers ADRs, CI workflows, linter configs, runtime pins, container manifests, and project docs
 * without fabricating hardcoded textbook guidelines. The host agent inspects discovered files to
 * author grounded Workspace memories.
 */
export function bootstrapRepoMemories(workspaceRoot = process.cwd()) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const discoveredArtifacts = [];
  const seenPaths = new Set();

  function addArtifact(fullPath, category, suggestedDomain, extra = {}) {
    const relPath = path.relative(resolvedRoot, fullPath).replace(/\\/g, '/');
    const key = relPath.toLowerCase();
    if (!relPath || seenPaths.has(key)) return;
    let sizeBytes = 0;
    try {
      const st = fs.statSync(fullPath);
      if (!st.isFile()) return;
      sizeBytes = st.size;
    } catch {
      return;
    }
    seenPaths.add(key);
    discoveredArtifacts.push({
      path: relPath,
      category,
      suggestedDomain,
      sizeBytes,
      ...extra
    });
  }

  // 1. Scan ADR files
  const adrDirs = ['docs/adr', 'docs/adrs', 'adr', 'doc/adr'];
  for (const adrDir of adrDirs) {
    const fullDir = path.join(resolvedRoot, adrDir);
    if (fs.existsSync(fullDir)) {
      const files = findMarkdownFiles(fullDir);
      for (const f of files) {
        const base = stripMdExt(f);
        if (base.toUpperCase() === 'README' || base.toLowerCase().startsWith('template')) continue;
        let heading = null;
        try {
          const content = fs.readFileSync(f, 'utf8');
          heading = extractHeadingTitle(content, null);
        } catch {}
        addArtifact(f, 'adr', 'architecture', heading ? { heading } : {});
      }
    }
  }

  // 2. Scan CI/CD Workflows
  const githubWorkflowsDir = path.join(resolvedRoot, '.github', 'workflows');
  if (fs.existsSync(githubWorkflowsDir)) {
    try {
      const wfFiles = fs.readdirSync(githubWorkflowsDir)
        .filter(f => f.endsWith('.yml') || f.endsWith('.yaml'))
        .sort();
      for (const wf of wfFiles) {
        addArtifact(path.join(githubWorkflowsDir, wf), 'ci-cd', 'ci-cd');
      }
    } catch {}
  }
  const gitlabCiPath = path.join(resolvedRoot, '.gitlab-ci.yml');
  if (fs.existsSync(gitlabCiPath)) {
    addArtifact(gitlabCiPath, 'ci-cd', 'ci-cd');
  }

  // 3. Scan Linters, Formatters & Runtime / Language Tooling
  const toolingMap = [
    { file: '.golangci.yml', category: 'linter', domain: 'go' },
    { file: '.golangci.yaml', category: 'linter', domain: 'go' },
    { file: 'go.mod', category: 'runtime', domain: 'go' },
    { file: 'ruff.toml', category: 'linter', domain: 'python' },
    { file: 'pyproject.toml', category: 'runtime', domain: 'python' },
    { file: 'Cargo.toml', category: 'runtime', domain: 'rust' },
    { file: 'tsconfig.json', category: 'runtime', domain: 'typescript' },
    { file: '.eslintrc.json', category: 'linter', domain: 'typescript' },
    { file: '.eslintrc.js', category: 'linter', domain: 'typescript' },
    { file: '.eslintrc.yml', category: 'linter', domain: 'typescript' },
    { file: 'eslint.config.js', category: 'linter', domain: 'javascript' },
    { file: 'eslint.config.mjs', category: 'linter', domain: 'javascript' },
    { file: 'eslint.config.cjs', category: 'linter', domain: 'javascript' },
    { file: 'biome.json', category: 'linter', domain: 'typescript' },
    { file: '.nvmrc', category: 'runtime', domain: 'javascript' },
    { file: '.node-version', category: 'runtime', domain: 'javascript' }
  ];

  for (const item of toolingMap) {
    const full = path.join(resolvedRoot, item.file);
    if (fs.existsSync(full)) {
      addArtifact(full, item.category, item.domain);
    }
  }

  // 4. Scan Container & Infrastructure
  const containerFiles = ['Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
  for (const cf of containerFiles) {
    const full = path.join(resolvedRoot, cf);
    if (fs.existsSync(full)) {
      addArtifact(full, 'container', 'devops');
    }
  }

  // 5. Scan Contributing & Architecture Guidelines
  const guideFiles = ['CONTRIBUTING.md', 'ARCHITECTURE.md'];
  for (const gf of guideFiles) {
    const full = path.join(resolvedRoot, gf);
    if (fs.existsSync(full)) {
      let heading = null;
      try {
        heading = extractHeadingTitle(fs.readFileSync(full, 'utf8'), null);
      } catch {}
      addArtifact(full, 'docs', 'general', heading ? { heading } : {});
    }
  }

  const { activeEntries: existingWorkspaceEntries } = scanLayerEntries(resolvedRoot, 'workspace');
  const existingWorkspaceSlugs = existingWorkspaceEntries.map(e => e.slug);

  return {
    workspace: resolvedRoot,
    totalDiscovered: discoveredArtifacts.length,
    existingWorkspaceSlugs,
    discoveredArtifacts
  };
}
