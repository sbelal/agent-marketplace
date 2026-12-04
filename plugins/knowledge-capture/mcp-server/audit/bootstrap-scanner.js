import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getGitExecEnv, stripMdExt } from '../core/storage-paths.js';
import { parseYamlFrontmatter, serializeYamlFrontmatter } from '../core/yaml-parser.js';
import { findMarkdownFiles } from '../retrieval/shadow-resolver.js';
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
  if (safeOpts.allowExternalPath !== true && fs.existsSync(resolvedWorkspace)) {
    const realWs = fs.realpathSync(resolvedWorkspace);
    const realAdr = fs.realpathSync(resolvedAdrPath);
    const realRel = path.relative(realWs, realAdr);
    if (!realRel || realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {
      throw new Error(`Security error: ADR symlink resolves outside workspace "${realWs}".`);
    }
  }
  const ext = path.extname(resolvedAdrPath).toLowerCase();
  if (!ALLOWED_ADR_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported ADR file extension "${ext || '(none)'}". Expected .md, .markdown, or .txt.`);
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
 * Scans workspace codebase for existing patterns, ADRs, linters, and CI workflows
 * to bootstrap initial Workspace-scoped persistent memories.
 */
export function bootstrapRepoMemories(workspaceRoot = process.cwd()) {
  const candidates = [];
  const seenSlugs = new Set();

  function addCandidate(cand) {
    if (seenSlugs.has(cand.slug)) return;
    seenSlugs.add(cand.slug);
    candidates.push(cand);
  }

  // 1. Scan ADR files
  const adrDirs = ['docs/adr', 'docs/adrs', 'adr', 'doc/adr'];
  for (const adrDir of adrDirs) {
    const fullDir = path.join(workspaceRoot, adrDir);
    if (fs.existsSync(fullDir)) {
      const files = findMarkdownFiles(fullDir);
      for (const f of files) {
        const base = stripMdExt(f);
        if (base.toUpperCase() === 'README' || base.startsWith('template')) continue;
        try {
          const content = fs.readFileSync(f, 'utf8');
          const title = extractHeadingTitle(content, `ADR: ${base}`);
          const rawSlug = `adr-${base.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.replace(/--+/g, '-').replace(/^-|-$/g, '') || 'adr-entry';
          let normalizedSlug = rawSlug === 'adr' ? 'adr-entry' : rawSlug;
          if (seenSlugs.has(normalizedSlug)) {
            const relParent = path.relative(fullDir, path.dirname(f)).replace(/[\\/]+/g, '-').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
            if (relParent) {
              normalizedSlug = `adr-${relParent}-${base.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.replace(/--+/g, '-').replace(/^-|-$/g, '');
            }
          }
          addCandidate({
            slug: normalizedSlug,
            title,
            domain: 'architecture',
            type: 'convention',
            description: `When architectural decisions from ${title} apply to development`,
            why: `Codifies architectural decision record from ${path.relative(workspaceRoot, f)}.`,
            howToApply: `Refer to ${path.relative(workspaceRoot, f)} for design boundaries and rationale.`,
            sourceFile: path.relative(workspaceRoot, f)
          });
        } catch {}
      }
    }
  }

  // 2. Scan CI/CD Workflows
  const githubWorkflowsDir = path.join(workspaceRoot, '.github', 'workflows');
  const gitlabCiPath = path.join(workspaceRoot, '.gitlab-ci.yml');
  if (fs.existsSync(githubWorkflowsDir)) {
    try {
      const wfFiles = fs.readdirSync(githubWorkflowsDir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml'));
      if (wfFiles.length > 0) {
        addCandidate({
          slug: 'ci-pipeline-conventions',
          title: 'CI/CD Pipeline Validation & Testing Standards',
          domain: 'ci-cd',
          type: 'convention',
          description: 'When running tests, opening pull requests, or modifying automated workflows',
          why: `Repository enforces automated CI checks defined in .github/workflows/ (${wfFiles.join(', ')}).`,
          howToApply: 'Ensure all tests, formatting, and lint suites pass locally before submitting code to upstream branches.',
          sourceFile: '.github/workflows/'
        });
      }
    } catch {}
  }
  if (!seenSlugs.has('ci-pipeline-conventions') && fs.existsSync(gitlabCiPath)) {
    addCandidate({
      slug: 'ci-pipeline-conventions',
      title: 'GitLab CI/CD Pipeline Validation & Testing Standards',
      domain: 'ci-cd',
      type: 'convention',
      description: 'When running tests, opening merge requests, or modifying automated GitLab CI pipelines',
      why: 'Repository enforces automated CI checks defined in .gitlab-ci.yml.',
      howToApply: 'Ensure all pipeline stages, tests, and lint jobs pass before merging.',
      sourceFile: '.gitlab-ci.yml'
    });
  }

  // 3. Scan Linters, Formatters & Runtime / Language Tooling
  const linterMap = [
    { file: '.golangci.yml', slug: 'go-linter-standards', domain: 'go', title: 'GolangCI Linting & Code Hygiene Standards' },
    { file: '.golangci.yaml', slug: 'go-linter-standards', domain: 'go', title: 'GolangCI Linting & Code Hygiene Standards' },
    { file: 'go.mod', slug: 'go-module-toolchain', domain: 'go', title: 'Go Module & Toolchain Standards' },
    { file: 'ruff.toml', slug: 'python-ruff-standards', domain: 'python', title: 'Python Ruff Formatting & Linting Governance' },
    { file: 'pyproject.toml', slug: 'python-project-standards', domain: 'python', title: 'Python Project Configuration & Packaging Standards' },
    { file: 'Cargo.toml', slug: 'rust-cargo-standards', domain: 'rust', title: 'Rust Cargo Workspace & Build Standards' },
    { file: 'tsconfig.json', slug: 'typescript-compiler-standards', domain: 'typescript', title: 'TypeScript Compiler Strictness & Module Standards' },
    { file: '.eslintrc.json', slug: 'eslint-code-standards', domain: 'typescript', title: 'ESLint Coding Standards & Best Practices' },
    { file: '.eslintrc.js', slug: 'eslint-code-standards', domain: 'typescript', title: 'ESLint Coding Standards & Best Practices' },
    { file: '.eslintrc.yml', slug: 'eslint-code-standards', domain: 'typescript', title: 'ESLint Coding Standards & Best Practices' },
    { file: 'eslint.config.js', slug: 'eslint-code-standards', domain: 'javascript', title: 'ESLint Flat Config Standards & Best Practices' },
    { file: 'eslint.config.mjs', slug: 'eslint-code-standards', domain: 'javascript', title: 'ESLint Flat Config Standards & Best Practices' },
    { file: 'eslint.config.cjs', slug: 'eslint-code-standards', domain: 'javascript', title: 'ESLint Flat Config Standards & Best Practices' },
    { file: 'biome.json', slug: 'biome-formatting-governance', domain: 'typescript', title: 'Biome Formatting & Linting Governance' },
    { file: '.nvmrc', slug: 'node-runtime-version-pin', domain: 'javascript', title: 'Pinned Node.js Runtime Version Standard' },
    { file: '.node-version', slug: 'node-runtime-version-pin', domain: 'javascript', title: 'Pinned Node.js Runtime Version Standard' }
  ];

  for (const lint of linterMap) {
    if (fs.existsSync(path.join(workspaceRoot, lint.file))) {
      addCandidate({
        slug: lint.slug,
        title: lint.title,
        domain: lint.domain,
        type: 'convention',
        description: `When configuring, formatting, or linting ${lint.domain} codebase files`,
        why: `Repository enforces strict tooling configuration via ${lint.file}.`,
        howToApply: `Verify clean execution against ${lint.file} before committing changes.`,
        sourceFile: lint.file
      });
    }
  }

  // 4. Scan Container & Infrastructure
  const containerFiles = ['Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
  const foundContainer = containerFiles.find(cf => fs.existsSync(path.join(workspaceRoot, cf)));
  if (foundContainer) {
    addCandidate({
      slug: 'docker-container-build-governance',
      title: 'Docker Container Build & Packaging Guidelines',
      domain: 'devops',
      type: 'platform-fact',
      description: 'When creating, building, or modifying container images, Dockerfiles, or Compose services',
      why: `Repository standardizes container execution via ${foundContainer}.`,
      howToApply: 'Use multi-stage builds, pin minimal base images, and do not run processes as root.',
      sourceFile: foundContainer
    });
  }

  // 5. Scan Contributing & Architecture Guidelines
  const guideFiles = ['CONTRIBUTING.md', 'ARCHITECTURE.md'];
  for (const gf of guideFiles) {
    if (fs.existsSync(path.join(workspaceRoot, gf))) {
      const base = path.basename(gf, '.md').toLowerCase();
      addCandidate({
        slug: `project-${base}-governance`,
        title: `Project ${gf} Conventions`,
        domain: 'general',
        type: 'convention',
        description: `When onboarding or contributing architectural changes to the project`,
        why: `Core development workflows and governance documented in ${gf}.`,
        howToApply: `Follow contribution and architecture patterns described in ${gf}.`,
        sourceFile: gf
      });
    }
  }

  return candidates;
}
