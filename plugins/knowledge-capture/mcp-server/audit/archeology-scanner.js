import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getGitExecEnv } from '../core/storage-paths.js';

function parseBoundedInt(rawValue, defaultVal, min, max, fieldName) {
  if (rawValue === undefined || rawValue === null) {
    return defaultVal;
  }
  if (typeof rawValue !== 'number' || !Number.isInteger(rawValue) || rawValue < min || rawValue > max) {
    throw new Error(`Invalid ${fieldName}: must be an integer between ${min} and ${max}.`);
  }
  return rawValue;
}

const SIGNAL_RULES = [
  { name: 'revert', weight: 3, pattern: /\b(revert(?:ed|s)?|undo)\b/i },
  { name: 'workaround_gotcha', weight: 3, pattern: /\b(workaround|gotcha|caveat|quirk)\b/i },
  { name: 'concurrency_or_resource', weight: 3, pattern: /\b(race condition|deadlock|memory leak|oom|breaking change)\b/i },
  { name: 'deprecation_or_hotfix', weight: 2, pattern: /\b(deprecat(?:ed|ion)|timeout|hotfix)\b/i },
  { name: 'bug_fix', weight: 1, pattern: /\b(fix(?:ed|es)?|bug|patch)\b/i }
];

/**
 * Deterministic Git Commit Signal Scanner (/kc-bootstrap history).
 * Scans recent non-merge commits for bug fixes, reverts, workarounds, and resource issues,
 * returning structured commit records without hardcoded domain/type guesses or boilerplate prose.
 */
export function mineGitHistoryMemories(workspaceRoot = process.cwd(), options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const maxCommits = parseBoundedInt(safeOpts.maxCommits, 100, 1, 500, 'maxCommits');
  const maxResults = parseBoundedInt(safeOpts.limit, 10, 1, 50, 'limit');
  const gitEnv = getGitExecEnv();

  let insideWorkTree = false;
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      timeout: 3000,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    insideWorkTree = out === 'true';
  } catch {}
  if (!insideWorkTree) {
    return {
      status: 'NOT_A_GIT_REPO',
      message: 'Workspace is not a Git repository.',
      commits_analyzed: 0,
      commits_matched: 0,
      commits: []
    };
  }

  let logOutput = '';
  try {
    logOutput = execFileSync(
      'git',
      ['log', '-n', String(maxCommits), '--no-merges', '--format=%x1eCOMMIT:%H%x1f%an%x1f%ad%x1f%s%n%b%nEND_COMMIT', '--date=short'],
      {
        cwd: workspaceRoot,
        encoding: 'utf8',
        timeout: 5000,
        maxBuffer: 10 * 1024 * 1024,
        env: gitEnv,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
  } catch (err) {
    const stderrText = err?.stderr ? String(err.stderr) : String(err?.message || '');
    if (/does not have any commits yet|unknown revision|bad default revision/i.test(stderrText)) {
      return {
        status: 'SUCCESS',
        commits_analyzed: 0,
        commits_matched: 0,
        commits: []
      };
    }
    return {
      status: 'GIT_ERROR',
      message: err.message,
      commits_analyzed: 0,
      commits_matched: 0,
      commits: []
    };
  }

  const commitBlocks = logOutput.split('\x1eCOMMIT:').filter(b => b.trim());
  const matched = [];
  let orderIdx = 0;

  for (const block of commitBlocks) {
    const lines = block.split(/\r?\n/);
    const header = lines[0] || '';
    const parts = header.split('\x1f');
    if (parts.length < 4) continue;

    const hash = parts[0].trim();
    const author = parts[1].trim();
    const date = parts[2].trim();
    const subject = parts.slice(3).join('\x1f').trim();
    const bodyLines = lines.slice(1).filter(l => l.trim() && l.trim() !== 'END_COMMIT');
    const body = bodyLines.join('\n').trim();
    const fullMessage = body ? `${subject}\n${body}` : subject;

    const matchedSignals = [];
    let signalScore = 0;
    for (const rule of SIGNAL_RULES) {
      if (rule.pattern.test(fullMessage)) {
        matchedSignals.push(rule.name);
        signalScore += rule.weight;
      }
    }

    if (matchedSignals.length === 0) continue;
    if (bodyLines.length > 0) signalScore += 1;

    matched.push({
      hash,
      shortHash: hash.slice(0, 8),
      author,
      date,
      subject,
      body,
      matchedSignals,
      signalScore,
      _orderIdx: orderIdx++
    });
  }

  matched.sort((a, b) => (b.signalScore - a.signalScore) || (a._orderIdx - b._orderIdx));
  const topCommits = matched.slice(0, maxResults).map(({ _orderIdx, ...rest }) => rest);

  return {
    status: 'SUCCESS',
    commits_analyzed: commitBlocks.length,
    commits_matched: topCommits.length,
    commits: topCommits
  };
}
