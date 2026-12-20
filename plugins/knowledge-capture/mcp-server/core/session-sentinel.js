import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getGitExecEnv, stripMdExt } from './storage-paths.js';
import { parsePorcelainZ } from './memory-store.js';
import { findMarkdownFiles } from '../retrieval/shadow-resolver.js';

const RECENT_CAPTURE_WINDOW_MS = 3 * 3600 * 1000;

/**
 * Pure deterministic query: Inspects workspace Git working-tree state and recent
 * memory file modification times to support the SessionEnd lifecycle hook.
 * Performs zero regex-based semantic extraction and emits zero boilerplate drafts.
 */
export function getWorkspaceSessionSnapshot(workspaceRoot = process.cwd()) {
  const resolvedRoot = path.resolve(workspaceRoot || process.cwd());
  const modifiedFiles = [];
  let hasUncommittedChanges = false;

  const gitDir = path.join(resolvedRoot, '.git');
  if (fs.existsSync(gitDir)) {
    try {
      const statusOutput = execFileSync('git', ['status', '--porcelain', '-z'], {
        cwd: resolvedRoot,
        encoding: 'utf8',
        timeout: 3000,
        env: getGitExecEnv(),
        stdio: ['ignore', 'pipe', 'ignore']
      });
      const parsedStatus = parsePorcelainZ(statusOutput);
      if (parsedStatus.length > 0) {
        hasUncommittedChanges = true;
        for (const entry of parsedStatus) {
          modifiedFiles.push({
            status: entry.status.trim() || entry.status,
            file: entry.file
          });
        }
      }
    } catch {}
  }

  const paths = resolveStoragePaths(resolvedRoot);
  const cutoffMs = Date.now() - RECENT_CAPTURE_WINDOW_MS;

  const countRecentFiles = (dir) => {
    let count = 0;
    try {
      const files = findMarkdownFiles(dir);
      for (const filePath of files) {
        if (stripMdExt(filePath).toUpperCase() === 'README') continue;
        const stat = fs.statSync(filePath);
        if (stat.mtimeMs >= cutoffMs) {
          count++;
        }
      }
    } catch {}
    return count;
  };

  const recentMemoryCaptures = countRecentFiles(paths.workspaceDir) + countRecentFiles(paths.privateDir);
  const elicitationPromptRecommended = hasUncommittedChanges && recentMemoryCaptures === 0;

  return {
    workspace: resolvedRoot,
    has_uncommitted_changes: hasUncommittedChanges,
    modified_files: modifiedFiles,
    recent_memory_captures: recentMemoryCaptures,
    elicitation_prompt_recommended: elicitationPromptRecommended
  };
}
