import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveStoragePaths, getGitExecEnv, stripMdExt } from './storage-paths.js';
import { parsePorcelainZ } from './memory-store.js';
import { findMarkdownFiles } from '../retrieval/shadow-resolver.js';
import { searchMemoriesHybrid } from '../retrieval/hybrid-search.js';

const MAX_TAIL_BYTES = 512 * 1024;
const MAX_JSON_ARRAY_BYTES = 5 * 1024 * 1024;

function extractContentText(content, { excludeToolUse = false, depth = 0 } = {}) {
  if (!content || depth > 16) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(block => {
        if (!block) return '';
        if (typeof block === 'string') return block;
        if (Array.isArray(block)) {
          return extractContentText(block, { excludeToolUse, depth: depth + 1 });
        }
        if (typeof block === 'object') {
          if (excludeToolUse && (block.type === 'tool_result' || block.type === 'tool_use')) {
            return '';
          }
          if (typeof block.text === 'string') return block.text;
          if (block.content !== undefined) return extractContentText(block.content, { excludeToolUse, depth: depth + 1 });
          if (typeof block.message === 'string') return block.message;
          if (block.systemMessage?.systemMessage) return String(block.systemMessage.systemMessage);
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object') {
    if (excludeToolUse && (content.type === 'tool_result' || content.type === 'tool_use')) {
      return '';
    }
    if (typeof content.text === 'string') return content.text;
    if (content.content !== undefined) return extractContentText(content.content, { excludeToolUse, depth: depth + 1 });
    if (typeof content.message === 'string') return content.message;
    if (content.systemMessage?.systemMessage) return String(content.systemMessage.systemMessage);
    return '';
  }
  return String(content);
}

function normalizeTranscriptItem(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (obj.message && typeof obj.message === 'object') {
    return {
      role: obj.message.role || obj.type,
      content: obj.message.content ?? obj.content
    };
  }
  return obj;
}

function readBoundedFromFd(fd, offset, maxBytes) {
  const buf = Buffer.alloc(maxBytes);
  let totalRead = 0;
  while (totalRead < maxBytes) {
    const bytesRead = fs.readSync(fd, buf, totalRead, maxBytes - totalRead, offset + totalRead);
    if (bytesRead <= 0) break;
    totalRead += bytesRead;
  }
  return buf.subarray(0, totalRead).toString('utf8');
}

function readTranscriptFromPath(transcriptPath) {
  if (!transcriptPath || typeof transcriptPath !== 'string' || !fs.existsSync(transcriptPath)) {
    return null;
  }
  try {
    const stat = fs.statSync(transcriptPath);
    if (!stat.isFile() || stat.size === 0) return null;

    let firstNonWs = '';
    const fd = fs.openSync(transcriptPath, 'r');
    let raw = '';
    let isTailRead = false;
    try {
      const headBuf = Buffer.alloc(Math.min(256, stat.size));
      const headRead = fs.readSync(fd, headBuf, 0, headBuf.length, 0);
      firstNonWs = headBuf.subarray(0, headRead).toString('utf8').trimStart().charAt(0);

      if (firstNonWs === '[') {
        if (stat.size > MAX_JSON_ARRAY_BYTES) return null;
        raw = readBoundedFromFd(fd, 0, stat.size);
      } else if (stat.size > MAX_TAIL_BYTES) {
        isTailRead = true;
        const startOffset = stat.size - MAX_TAIL_BYTES;
        raw = readBoundedFromFd(fd, startOffset, MAX_TAIL_BYTES);
      } else {
        raw = readBoundedFromFd(fd, 0, stat.size);
      }
    } finally {
      fs.closeSync(fd);
    }

    const startsAtLineBoundary = raw.startsWith('\n') || raw.startsWith('\r\n');
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (firstNonWs === '[' && trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed) || parsed.length === 0) return null;
      return parsed.slice(-200).map(item => normalizeTranscriptItem(item));
    }

    let rawLines = trimmed.split(/\r?\n/);
    if (isTailRead && !startsAtLineBoundary && rawLines.length > 1) {
      rawLines = rawLines.slice(1);
    }
    const lines = rawLines.slice(-200);
    const messages = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        messages.push(normalizeTranscriptItem(JSON.parse(line)));
      } catch {}
    }
    return messages.length > 0 ? messages : null;
  } catch {
    return null;
  }
}

/**
 * Zero-Turn Proactive Recall Probe.
 * Evaluates natural language input or working context against indexed memory triggers in < 5ms.
 */
export async function proactiveMemoryProbe(workspaceRoot = process.cwd(), queryOrContext = '', options = {}) {
  if (!queryOrContext || typeof queryOrContext !== 'string' || !queryOrContext.trim()) {
    return { triggered: false, count: 0, matches: [], advisoryMessage: '' };
  }

  const safeOptions = (options && typeof options === 'object') ? options : {};
  const threshold = (typeof safeOptions.threshold === 'number' && Number.isFinite(safeOptions.threshold))
    ? Math.max(0, Math.min(1, safeOptions.threshold))
    : 0.55;
  const rawLimit = safeOptions.limit;
  const limit = (typeof rawLimit === 'number' && Number.isFinite(rawLimit))
    ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
    : 3;
  const matches = await searchMemoriesHybrid(workspaceRoot, queryOrContext, {
    limit,
    mode: 'hybrid'
  });

  const highConfidence = matches.filter(m => (m.confidenceDecimal || m.confidence / 100) >= threshold);

  if (highConfidence.length === 0) {
    return { triggered: false, count: 0, matches: [], advisoryMessage: '' };
  }

  const bullets = highConfidence.map(m => {
    return `- **[${m.layer}] ${m.slug}** (${m.confidence}% match): ${m.description}`;
  });

  const advisoryMessage = `> [!NOTE]\n> 🧠 **Proactive Knowledge Advisory (${highConfidence.length} relevant convention(s) detected):**\n` +
    bullets.join('\n') +
    `\n> Recall full guidance anytime via \`get_memory_content(slug="...")\`.\n`;

  return {
    triggered: true,
    count: highConfidence.length,
    matches: highConfidence,
    advisoryMessage
  };
}

function toTextArray(input, opts = {}) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map(item => extractContentText(item, opts)).filter(Boolean);
  }
  const text = extractContentText(input, opts);
  return text ? [text] : [];
}

/**
 * Pure query: Audits current workspace git diffs, modified files, user feedback/preferences,
 * and trajectory debugging breakthrough signals to automatically detect and propose
 * session-end memory candidates before closing a session or compacting context.
 */
export function autoElicitSessionKnowledge(workspaceRoot = process.cwd(), options = {}) {
  const safeOptions = (options && typeof options === 'object') ? options : {};
  const result = {
    workspace: workspaceRoot,
    has_uncommitted_changes: false,
    modified_files: [],
    recent_memory_captures: 0,
    elicitation_needed: false,
    suggested_candidates: [],
    signal_evidence: {
      modified_files_sample: [],
      user_preference_excerpts: [],
      error_log_excerpts: []
    },
    session_summary: ''
  };

  const gitDir = path.join(workspaceRoot, '.git');
  if (fs.existsSync(gitDir)) {
    try {
      const statusOutput = execFileSync('git', ['status', '--porcelain', '-z'], {
        cwd: workspaceRoot,
        encoding: 'utf8',
        timeout: 3000,
        env: getGitExecEnv(),
        stdio: ['ignore', 'pipe', 'ignore']
      });

      const parsedStatus = parsePorcelainZ(statusOutput);
      if (parsedStatus.length > 0) {
        result.has_uncommitted_changes = true;
        for (const entry of parsedStatus) {
          result.modified_files.push({
            status: entry.status.trim() || entry.status,
            file: entry.file
          });
        }
        result.signal_evidence.modified_files_sample = result.modified_files.slice(0, 10);
      }
    } catch {}
  }

  // Hydrate transcript from transcript_path (Claude Code SessionEnd hook) if inline transcript omitted
  const rawTranscript = safeOptions.transcript !== undefined
    ? safeOptions.transcript
    : readTranscriptFromPath(safeOptions.transcript_path || safeOptions.transcriptPath);
  const effectiveTranscript = Array.isArray(rawTranscript)
    ? rawTranscript.slice(-200).map(normalizeTranscriptItem)
    : (typeof rawTranscript === 'string' && rawTranscript.length > MAX_TAIL_BYTES
      ? rawTranscript.slice(-MAX_TAIL_BYTES)
      : rawTranscript);
  const hasNonEmptyTranscript = Boolean(
    effectiveTranscript &&
    ((typeof effectiveTranscript === 'string' && effectiveTranscript.trim().length > 0) ||
      (Array.isArray(effectiveTranscript) && effectiveTranscript.length > 0))
  );
  const resolvedOptions = hasNonEmptyTranscript
    ? { ...safeOptions, transcript: effectiveTranscript }
    : safeOptions;

  const paths = resolveStoragePaths(workspaceRoot);
  const now = Date.now();
  const threeHoursAgo = now - (3 * 3600 * 1000);

  const checkRecentFiles = (dir) => {
    let count = 0;
    try {
      const files = findMarkdownFiles(dir);
      for (const filePath of files) {
        if (stripMdExt(filePath).toUpperCase() === 'README') continue;
        const stat = fs.statSync(filePath);
        if (stat.mtimeMs >= threeHoursAgo) {
          count++;
        }
      }
    } catch {}
    return count;
  };

  result.recent_memory_captures = checkRecentFiles(paths.workspaceDir) + checkRecentFiles(paths.privateDir);

  // 1. Audit Git code changes
  if (result.modified_files.length > 0) {
    const filePaths = result.modified_files.map(m => m.file);
    const hasDeps = filePaths.some(f => /package\.json|go\.mod|requirements\.txt|Cargo\.toml|pom\.xml|build\.gradle/i.test(f));
    const hasTests = filePaths.some(f => /test|spec|__tests__/i.test(f));
    const codeFiles = filePaths.filter(f => /\.(js|mjs|ts|go|py|rs|java|cpp|c|rb|php)$/i.test(f));

    if (hasDeps) {
      result.suggested_candidates.push({
        slug: 'session-dependency-updates',
        title: 'Dependency and Package Upgrades',
        domain: 'architecture',
        type: 'convention',
        layer: 'workspace',
        description: 'When updating project package dependencies or runtime toolchains',
        suggested_body: `# Dependency and Package Upgrades\n\n## Why It Matters\nDependencies were updated or modified during this session.\n\n## How to Apply\n- Verify all package locks are committed synchronously.\n- Confirm runtime test suite passes under target engine version.`
      });
    }

    if (hasTests) {
      result.suggested_candidates.push({
        slug: 'session-test-regression-rules',
        title: 'Test Verification and Regression Rules',
        domain: 'testing',
        type: 'tool-gotcha',
        layer: 'workspace',
        description: 'When running or writing test suites for recently modified modules',
        suggested_body: `# Test Verification and Regression Rules\n\n## Why It Matters\nNew test fixtures or assertions were established in this session.\n\n## How to Apply\n- Ensure tests run deterministically without background task hanging.\n- Maintain separation between mock environments and real storage.`
      });
    }

    if (codeFiles.length > 0 && result.suggested_candidates.length < 3) {
      const primaryFile = codeFiles[0];
      const rawModuleName = path.basename(primaryFile, path.extname(primaryFile));
      const cleanModuleSlug = rawModuleName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/--+/g, '-').replace(/^-|-$/g, '') || 'module';
      result.suggested_candidates.push({
        slug: `${cleanModuleSlug}-session-patterns`,
        title: `${rawModuleName} Architecture & Implementation Decisions`,
        domain: 'architecture',
        type: 'convention',
        layer: 'workspace',
        description: `When modifying or extending the ${rawModuleName} module`,
        suggested_body: `# ${rawModuleName} Architecture & Implementation Decisions\n\n## Why It Matters\nCore architectural logic was updated in ${primaryFile}.\n\n## How to Apply\n- Maintain separation between core domain logic and platform adapters.\n- Verify cross-platform path resolution.`
      });
    }
  }

  // 2. Trajectory-Based User Feedback, Corrections & Preference / "Ways of Working" Elicitation
  const feedbackTexts = [
    ...toTextArray(resolvedOptions.userFeedback),
    ...toTextArray(resolvedOptions.feedback)
  ];

  if (Array.isArray(resolvedOptions.transcript)) {
    for (const item of resolvedOptions.transcript) {
      if (item && typeof item === 'object') {
        const isUser = item.role === 'user' || item.type === 'USER_INPUT' || item.source === 'USER_EXPLICIT';
        if (isUser && item.content) {
          const text = extractContentText(item.content, { excludeToolUse: true });
          if (text) feedbackTexts.push(text);
        }
      }
    }
  } else if (typeof resolvedOptions.transcript === 'string') {
    feedbackTexts.push(resolvedOptions.transcript);
  }

  let userPrefSignals = 0;
  for (const text of feedbackTexts) {
    if (!text || typeof text !== 'string') continue;

    // Detect prose rewrite / verbosity / conclusion preference
    const isProseRewrite = /rewrite that prose|less verbose|be concise|more concise|too verbose|too wordy|conclusions? instead of detailed analysis|document(?:ing)? the conclusions|documenting conclusions|focus on conclusions|just the conclusions|conclusions first|brief prose|summary instead of analysis/i.test(text);
    if (isProseRewrite) {
      userPrefSignals++;
      result.signal_evidence.user_preference_excerpts.push(text.slice(0, 200));
      if (!result.suggested_candidates.some(c => c.slug === 'user-preference-concise-conclusions')) {
        result.suggested_candidates.push({
          slug: 'user-preference-concise-conclusions',
          title: 'User Preference: Concise Conclusions Over Verbose Analysis',
          domain: 'workflow',
          type: 'convention',
          layer: 'private',
          description: 'When presenting solutions, architectural summaries, or prose explanations for the user',
          suggested_body: `# User Preference: Concise Conclusions Over Verbose Analysis\n\n## Preferred Way of Working\n- State conclusions, decisions, and outcomes upfront without lengthy narrative analysis.\n- The user prefers succinct conclusions rather than detailed step-by-step recitation.\n- Focus on actionable insights, key findings, and final recommendations.\n\n## Contrast / Anti-Pattern\n- Avoid verbose multi-paragraph analytical justifications when a direct conclusion or bulleted summary suffices.\n\n## How to Apply\n- Put key findings and conclusions first.\n- Reserve exhaustive technical deep dives or line-by-line analyses for when explicitly requested.`,
          elicited_from: 'user_feedback'
        });
      }
    }

    // Detect explicit "prefer X over Y" (bounded non-overlapping classes prevent ReDoS) and "always/never do X" independently
    const preferMatch = text.match(/\bprefer[ \t]+([^\s,.;\n](?:[^,.;\n]{0,78}?[^\s,.;\n])?)[ \t]+(?:over|instead of)[ \t]+([^\s,.;\n][^,.;\n]{0,79})/i);
    if (preferMatch) {
      userPrefSignals++;
      result.signal_evidence.user_preference_excerpts.push(text.slice(0, 200));
      const preferred = preferMatch[1].trim();
      const avoided = preferMatch[2].trim();
      const prefPart = preferred.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase().replace(/--+/g, '-').slice(0, 24).replace(/^-+|-+$/g, '') || 'custom';
      const slug = `user-preference-${prefPart}`.slice(0, 40).replace(/-+$/g, '');
      if (!result.suggested_candidates.some(c => c.slug === slug)) {
        result.suggested_candidates.push({
          slug,
          title: `User Preference: Prefer ${preferred} over ${avoided}`,
          domain: 'workflow',
          type: 'convention',
          layer: 'private',
          description: `When deciding between ${preferred} and ${avoided} in project implementation or workflows`,
          suggested_body: `# User Preference: Prefer ${preferred} over ${avoided}\n\n## Preferred Way of Working\n- Always adopt \`${preferred}\` as the standard approach.\n\n## Contrast / Anti-Pattern\n- Avoid using or proposing \`${avoided}\`.\n\n## How to Apply\n- Consistently follow this convention unless explicitly instructed otherwise.`,
          elicited_from: 'user_feedback'
        });
      }
    }

    const directiveMatch = text.match(/\b(always\s+use|never\s+use|avoid\s+using|do\s+not\s+use|don't\s+use)\s+([^,.;\n!?]{2,60})/i);
    if (directiveMatch) {
      userPrefSignals++;
      result.signal_evidence.user_preference_excerpts.push(text.slice(0, 200));
      const verb = directiveMatch[1].trim().toLowerCase();
      const subject = directiveMatch[2].trim();
      const isPositive = verb.startsWith('always');
      const subPart = subject.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase().replace(/--+/g, '-').slice(0, 24).replace(/^-+|-+$/g, '') || 'directive';
      const slug = `user-preference-${subPart}`.slice(0, 40).replace(/-+$/g, '');
      if (!result.suggested_candidates.some(c => c.slug === slug)) {
        result.suggested_candidates.push({
          slug,
          title: `User Preference: ${isPositive ? 'Always use' : 'Avoid'} ${subject}`,
          domain: 'workflow',
          type: 'preference',
          layer: 'private',
          description: `When selecting tools or approaches involving ${subject}`,
          suggested_body: `# User Preference: ${isPositive ? 'Always use' : 'Avoid'} ${subject}\n\n## Preferred Way of Working\n- ${isPositive ? `Always use \`${subject}\`.` : `Never/avoid using \`${subject}\`.`}\n\n## How to Apply\n- Follow this workflow preference across future sessions unless overridden.`,
          elicited_from: 'user_feedback'
        });
      }
    }
  }

  // 3. Trajectory-Based Zero-Code Debugging Capture
  const rawErrorLogs = toTextArray(resolvedOptions.errorLogs);
  const errorTexts = [...rawErrorLogs];

  // Only extract failed commands from recentCommands to prevent false positives on benign commands
  const rawCommands = Array.isArray(resolvedOptions.recentCommands) ? resolvedOptions.recentCommands : (resolvedOptions.recentCommands ? [resolvedOptions.recentCommands] : []);
  for (const cmd of rawCommands) {
    if (!cmd) continue;
    if (typeof cmd === 'object') {
      const parsedCode = (cmd.exitCode !== undefined && cmd.exitCode !== null && cmd.exitCode !== '')
        ? Number(cmd.exitCode)
        : NaN;
      if (Number.isFinite(parsedCode) && parsedCode !== 0) {
        errorTexts.push(`${cmd.command || 'command'} failed with exit code ${parsedCode}: ${cmd.stderr || cmd.error || ''}`);
      } else if (cmd.error) {
        errorTexts.push(`${cmd.command || 'command'}: ${cmd.error}`);
      }
    } else if (typeof cmd === 'string' && /(?:failed with exit code [1-9]\d*|command failed\b|fatal:|error:|exception:)/i.test(cmd)) {
      errorTexts.push(cmd);
    }
  }

  const transcriptErrorRe = /(?:(?:Error|Exception|TypeError|AssertionError):[^\n]+|(?:failed with exit code [1-9]\d*|command failed\b|ENOENT|ECONNREFUSED\b)[^\n]*)/gi;
  if (Array.isArray(resolvedOptions.transcript)) {
    for (const item of resolvedOptions.transcript) {
      if (item && typeof item === 'object' && item.content) {
        const textContent = extractContentText(item.content);
        const errorMatches = textContent.match(transcriptErrorRe);
        if (errorMatches) {
          errorTexts.push(...errorMatches.slice(0, 2));
        }
      }
    }
  } else if (typeof resolvedOptions.transcript === 'string') {
    const errorMatches = resolvedOptions.transcript.match(transcriptErrorRe);
    if (errorMatches) {
      errorTexts.push(...errorMatches.slice(0, 3));
    }
  }

  let debugSignals = 0;
  for (const errText of errorTexts) {
    if (!errText || typeof errText !== 'string') continue;
    const isFromExplicitErrorLog = rawErrorLogs.includes(errText);
    const errorMatch = errText.match(/(?:(?:Error|Exception|TypeError|AssertionError|Fatal|Crash):\s*[^\n,]+|(?:failed with exit code [1-9]\d*|command failed\b|ENOENT|ECONNREFUSED\b)[^\n,]*)/i)
      || (isFromExplicitErrorLog && errText.match(/^[a-zA-Z0-9_\-\.\/]+(?:[:\s][^\n,]+)?/i));

    if (errorMatch) {
      const rawSnippet = errorMatch[0].trim();
      const errSnippet = rawSnippet.slice(0, 60);
      const cleanPart = errSnippet.replace(/^(?:Error|Exception|TypeError|AssertionError|Fatal|Crash):\s*/i, '');
      const errSlugPart = cleanPart.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase().replace(/--+/g, '-').slice(0, 30).replace(/^-+|-+$/g, '');
      const slug = `debug-gotcha-${errSlugPart || 'runtime-issue'}`;
      if (!result.suggested_candidates.some(c => c.slug === slug)) {
        debugSignals++;
        result.signal_evidence.error_log_excerpts.push(errText.slice(0, 200));
        result.suggested_candidates.push({
          slug,
          title: `Zero-Code Debugging: ${errSnippet}`,
          domain: 'testing',
          type: 'tool-gotcha',
          layer: 'workspace',
          description: `When troubleshooting ${errSnippet} in runtime commands or tests`,
          suggested_body: `# Zero-Code Debugging: ${errSnippet}\n\n## Symptoms & Root Cause\n- Runtime error encountered during session trajectory: \`${errSnippet}\`.\n- Root cause investigated and resolved through environment configuration or parameter alignment without application code changes.\n\n## Resolution / Workaround\n- Verify environment variables, test isolation, and required dependencies.\n- Ensure non-blocking execution and proper error handling.`,
          elicited_from: 'zero_code_debugging'
        });
      }
      if (debugSignals >= 2) break;
    }
  }

  const hasTacitSignals = userPrefSignals > 0 || debugSignals > 0;
  const hasExplicitTrigger = Boolean(resolvedOptions.force) || hasTacitSignals;
  result.elicitation_needed = (result.has_uncommitted_changes || result.suggested_candidates.length > 0) && (hasExplicitTrigger || result.recent_memory_captures === 0);

  if (result.suggested_candidates.length > 0) {
    result.session_summary = `Audited session context. Identified ${result.modified_files.length} modified file(s), ${userPrefSignals} user preference signal(s), and ${debugSignals} debugging insight(s). Proposed ${result.suggested_candidates.length} memory candidate(s).`;
  } else if (result.modified_files.length === 0) {
    result.session_summary = 'Clean working tree and no elicitation signals detected.';
  } else {
    result.session_summary = `Audited ${result.modified_files.length} modified file(s). Proposed 0 memory candidate(s).`;
  }

  return result;
}
