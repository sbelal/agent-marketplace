import {
  dump,
  parseEvents,
  constructFromEvents,
  FAILSAFE_SCHEMA,
  EVENT_SCALAR,
  SCALAR_STYLE_LITERAL_BLOCK,
  SCALAR_STYLE_FOLDED_BLOCK,
  CHOMPING_CLIP,
  CHOMPING_STRIP
} from '../vendor/js-yaml.mjs';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function parseBooleanFlag(val) {
  if (val === true) return true;
  if (typeof val === 'string') {
    const norm = val.trim().toLowerCase();
    return norm === 'true' || norm === 'yes' || norm === '1';
  }
  return false;
}

function isSingleDoubleQuotedString(s) {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return false;
  for (let i = 1; i < s.length - 1; i++) {
    if (s[i] === '\\') {
      i++;
      if (i >= s.length - 1) return false;
    } else if (s[i] === '"') {
      return false;
    }
  }
  return true;
}

function isSingleSingleQuotedString(s) {
  if (!s.startsWith("'") || !s.endsWith("'") || s.length < 2) return false;
  for (let i = 1; i < s.length - 1; i++) {
    if (s[i] === "'") {
      if (s[i + 1] === "'") {
        i++;
      } else {
        return false;
      }
    }
  }
  return true;
}

function stripInlineYamlComment(val) {
  if (!val || typeof val !== 'string') return '';
  let inQuote = null;
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (inQuote) {
      if (ch === '\\' && inQuote === '"' && i + 1 < val.length) {
        i++;
      } else if (ch === inQuote) {
        if (inQuote === "'" && val[i + 1] === "'") {
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(val[i - 1]))) {
      return val.slice(0, i).trimEnd();
    }
  }
  return val;
}

export function stripQuotes(str) {
  const s = String(str || '').trim();
  if (isSingleDoubleQuotedString(s)) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === 'string') {
        return parsed;
      }
    } catch {}
    return s.slice(1, -1).trim();
  }
  if (isSingleSingleQuotedString(s)) {
    return s.slice(1, -1).replace(/''/g, "'").trim();
  }
  return s;
}

export function parseInlineArrayOrList(rawVal, options = {}) {
  const { stripMd = true } = options;
  const normalizeItem = (item) => {
    const clean = stripQuotes(item);
    return stripMd ? clean.replace(/\.md$/i, '') : clean;
  };

  if (Array.isArray(rawVal)) {
    return rawVal
      .map(normalizeItem)
      .filter(Boolean);
  }
  if (!rawVal || typeof rawVal !== 'string') {
    return [];
  }
  let inner = rawVal.trim();
  if (inner.startsWith('[') && inner.endsWith(']')) {
    inner = inner.slice(1, -1).trim();
  }
  if (!inner) {
    return [];
  }
  const items = [];
  let current = '';
  let inQuote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inQuote) {
      if (ch === '\\' && inQuote === '"' && i + 1 < inner.length) {
        current += ch + inner[++i];
      } else if (ch === inQuote) {
        if (inQuote === "'" && inner[i + 1] === "'") {
          current += "''";
          i++;
        } else {
          inQuote = null;
          current += ch;
        }
      } else {
        current += ch;
      }
    } else if ((ch === '"' || ch === "'") && current.trim() === '') {
      inQuote = ch;
      current += ch;
    } else if (ch === ',') {
      items.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  items.push(current);
  return items
    .map(normalizeItem)
    .filter(Boolean);
}

function loadYamlStrict(rawYaml) {
  const events = parseEvents(rawYaml);
  // Normalize default YAML clip chomping (| / >) to strip trailing single newline
  // while preserving explicit keep (|+ / >+) and quoted escapes verbatim.
  for (const ev of events) {
    if (
      ev.type === EVENT_SCALAR &&
      (ev.style === SCALAR_STYLE_LITERAL_BLOCK || ev.style === SCALAR_STYLE_FOLDED_BLOCK) &&
      ev.chomping === CHOMPING_CLIP
    ) {
      ev.chomping = CHOMPING_STRIP;
    }
  }
  const docs = constructFromEvents(events, { source: rawYaml, schema: FAILSAFE_SCHEMA });
  return docs.length > 0 ? docs[0] : {};
}

function repairLegacyYaml(rawYaml) {
  const lines = rawYaml.split(/\r?\n/);
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    if (inBlock) {
      if (line.length > 0 && !/^\s/.test(line)) {
        inBlock = false;
      } else {
        out.push(line);
        continue;
      }
    }
    // Stray 4+ dash horizontal-rule line at column 0 (e.g. "----") is not a valid YAML mapping entry
    if (/^-{4,}[ \t]*$/.test(line)) {
      continue;
    }
    // Hand-written multiline flow array/map closing bracket at column 0 needs indentation in strict YAML 1.2
    if (/^[\]}][ \t]*$/.test(line)) {
      out.push(`  ${line}`);
      continue;
    }
    if (!line || /^\s*(?:#|-)/.test(line)) {
      out.push(line);
      continue;
    }
    const m = line.match(/^([ \t]*[A-Za-z0-9_.-]+[ \t]*):[ \t]+(.+)$/);
    if (!m) {
      out.push(line);
      continue;
    }
    const val = m[2].trim();
    if (/^[|>](?:[+-]?\d*|\d*[+-]?)$/.test(val)) {
      inBlock = true;
      out.push(line);
      continue;
    }
    if (!val || val.startsWith('[') || val.startsWith('{')) {
      out.push(line);
      continue;
    }
    if (val.startsWith('"') || val.startsWith("'")) {
      const uncommented = stripInlineYamlComment(val);
      if (isSingleDoubleQuotedString(uncommented) || isSingleSingleQuotedString(uncommented)) {
        out.push(line);
      } else {
        out.push(`${m[1]}: ${JSON.stringify(uncommented)}`);
      }
      continue;
    }
    if (/:\s|:$/.test(val) || /^[@`*&!%,?]/.test(val)) {
      const uncommented = stripInlineYamlComment(val);
      out.push(`${m[1]}: ${JSON.stringify(uncommented)}`);
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

function parseLenientFallback(rawYaml) {
  const result = {};
  const lines = rawYaml.split(/\r?\n/);
  let currentKey = null;
  let blockMode = null; // null | '|' | '>'
  let blockLines = [];
  let flowKey = null;
  let flowBuffer = '';

  const flushBlock = () => {
    if (!blockMode || !currentKey) return;
    let minIndent = Infinity;
    for (const l of blockLines) {
      if (l.trim().length === 0) continue;
      const m = l.match(/^(\s*)/);
      if (m && m[1].length < minIndent) minIndent = m[1].length;
    }
    if (!Number.isFinite(minIndent)) minIndent = 0;
    const dedented = blockLines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : l.trimStart()));
    while (dedented.length > 0 && dedented[dedented.length - 1] === '') {
      dedented.pop();
    }
    result[currentKey] = blockMode === '>' ? dedented.join(' ').trim() : dedented.join('\n');
    blockMode = null;
    blockLines = [];
  };

  for (const line of lines) {
    if (flowKey) {
      if (!/^\s/.test(line) && !line.trimStart().startsWith(']') && /^[A-Za-z0-9_.-]+[ \t]*:/.test(line)) {
        // Unclosed flow array terminated by a new top-level key: flush and parse this line normally
        result[flowKey] = parseInlineArrayOrList(flowBuffer.trim(), { stripMd: false });
        flowKey = null;
        flowBuffer = '';
      } else {
        flowBuffer += ' ' + stripInlineYamlComment(line).trim();
        if (flowBuffer.trimEnd().endsWith(']')) {
          result[flowKey] = parseInlineArrayOrList(flowBuffer.trim(), { stripMd: false });
          flowKey = null;
          flowBuffer = '';
        }
        continue;
      }
    }

    if (blockMode) {
      if (line.length === 0 || /^\s/.test(line)) {
        blockLines.push(line);
        continue;
      }
      flushBlock();
    }

    if (!line || /^\s*#/.test(line)) continue;
    const listMatch = line.match(/^\s*-\s+(.+)$/);
    if (listMatch && currentKey && (result[currentKey] === '' || Array.isArray(result[currentKey]))) {
      if (!Array.isArray(result[currentKey])) result[currentKey] = [];
      result[currentKey].push(stripQuotes(stripInlineYamlComment(listMatch[1])));
      continue;
    }
    if (/^\s/.test(line)) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim();
    if (!key || FORBIDDEN_KEYS.has(key)) {
      currentKey = null;
      continue;
    }
    currentKey = key;
    const rawVal = stripInlineYamlComment(line.slice(colonIdx + 1).trim()).trim();
    if (/^[|>](?:[+-]?\d*|\d*[+-]?)$/.test(rawVal)) {
      blockMode = rawVal[0];
      blockLines = [];
      result[key] = '';
    } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      result[key] = parseInlineArrayOrList(rawVal, { stripMd: false });
    } else if (rawVal.startsWith('[') && !rawVal.endsWith(']')) {
      flowKey = key;
      flowBuffer = rawVal;
    } else {
      result[key] = stripQuotes(rawVal);
    }
  }

  flushBlock();
  if (flowKey) {
    result[flowKey] = parseInlineArrayOrList(flowBuffer.trim(), { stripMd: false });
  }
  return result;
}

function sanitizeParsedValue(val) {
  if (val === null || val === undefined) return '';
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeParsedValue(item));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = sanitizeParsedValue(v);
    }
    return out;
  }
  return typeof val === 'string' ? val : String(val);
}

export function parseYamlFrontmatter(fileContent, options = {}) {
  const { applyDefaults = true } = options;
  const makeEmpty = (bodyStr) => ({
    frontmatter: applyDefaults
      ? { type: 'general', domain: 'general', related: [] }
      : {},
    body: bodyStr
  });

  if (!fileContent || typeof fileContent !== 'string') {
    return makeEmpty('');
  }

  const trimmed = fileContent.trimStart();
  const openMatch = trimmed.match(/^---[ \t]*\r?\n/);
  if (!openMatch) {
    return makeEmpty(fileContent);
  }

  const afterOpen = trimmed.slice(openMatch[0].length);
  let rawYaml = '';
  let body = '';
  const emptyCloseMatch = afterOpen.match(/^---[ \t]*(?:\r?\n|$)/);
  if (emptyCloseMatch) {
    rawYaml = '';
    body = afterOpen.slice(emptyCloseMatch[0].length).trimStart();
  } else {
    const closeMatch = afterOpen.match(/\r?\n---[ \t]*(?:\r?\n|$)/);
    if (!closeMatch) {
      return makeEmpty(fileContent);
    }
    rawYaml = afterOpen.slice(0, closeMatch.index) + '\n';
    body = afterOpen.slice(closeMatch.index + closeMatch[0].length).trimStart();
  }

  let parsedRaw = {};
  if (rawYaml.trim()) {
    try {
      parsedRaw = loadYamlStrict(rawYaml);
    } catch {
      try {
        parsedRaw = loadYamlStrict(repairLegacyYaml(rawYaml));
      } catch {
        parsedRaw = parseLenientFallback(rawYaml);
      }
    }
  }

  const frontmatter = (parsedRaw && typeof parsedRaw === 'object' && !Array.isArray(parsedRaw))
    ? sanitizeParsedValue(parsedRaw)
    : {};

  if (!frontmatter.slug && frontmatter.name) {
    Object.defineProperty(frontmatter, 'slug', {
      value: frontmatter.name,
      enumerable: false,
      writable: true,
      configurable: true
    });
  }
  if (!frontmatter.name && frontmatter.slug) {
    frontmatter.name = frontmatter.slug;
  }
  if (!frontmatter.trigger && frontmatter.description) {
    Object.defineProperty(frontmatter, 'trigger', {
      value: frontmatter.description,
      enumerable: false,
      writable: true,
      configurable: true
    });
  }
  if (!frontmatter.description && frontmatter.trigger) {
    frontmatter.description = frontmatter.trigger;
  }

  if (applyDefaults) {
    if (!frontmatter.type) {
      frontmatter.type = 'general';
    }
    if (typeof frontmatter.domain === 'string' && frontmatter.domain.trim()) {
      frontmatter.domain = frontmatter.domain.trim().toLowerCase();
    } else {
      frontmatter.domain = 'general';
    }
    if (frontmatter.related) {
      frontmatter.related = parseInlineArrayOrList(frontmatter.related, { stripMd: true });
    } else {
      frontmatter.related = [];
    }
  } else {
    if (typeof frontmatter.domain === 'string' && frontmatter.domain.trim()) {
      frontmatter.domain = frontmatter.domain.trim().toLowerCase();
    }
    if (frontmatter.related !== undefined) {
      frontmatter.related = parseInlineArrayOrList(frontmatter.related, { stripMd: true });
    }
  }

  if (frontmatter.always_load !== undefined) {
    frontmatter.always_load = parseBooleanFlag(frontmatter.always_load);
  }

  return { frontmatter, body };
}

function isSafeYamlKey(key) {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_KEYS.has(key) && !/[\r\n:]/.test(key) && key === key.trim();
}

function formatDateScalar(val) {
  return Number.isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
}

function sanitizeForDump(val) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return formatDateScalar(val);
  if (Array.isArray(val)) {
    return val
      .filter((item) => item !== undefined && item !== null)
      .map((item) => sanitizeForDump(item));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (!isSafeYamlKey(k) || v === undefined) continue;
      out[k] = sanitizeForDump(v);
    }
    return out;
  }
  return typeof val === 'string' ? val : String(val);
}

export function serializeYamlFrontmatter(frontmatter, body) {
  const safeFm = (frontmatter && typeof frontmatter === 'object' && !Array.isArray(frontmatter)) ? frontmatter : {};
  const ordered = {};
  const keys = ['name', 'type', 'domain', 'always_load', 'description', 'verified', 'overrides', 'related'];

  for (const k of keys) {
    const val = safeFm[k];
    if (k === 'always_load') {
      if (parseBooleanFlag(val)) {
        ordered[k] = 'true';
      }
      continue;
    }
    if (val !== undefined && val !== null && val !== '') {
      const clean = sanitizeForDump(val);
      if (val instanceof Date && !clean) continue;
      ordered[k] = clean;
    }
  }

  for (const [k, v] of Object.entries(safeFm)) {
    if (!isSafeYamlKey(k)) continue;
    if (k === 'slug' && safeFm.name && v === safeFm.name) continue;
    if (k === 'trigger' && safeFm.description && v === safeFm.description) continue;
    if (!keys.includes(k) && v !== undefined && v !== null) {
      ordered[k] = sanitizeForDump(v);
    }
  }

  const lines = ['---'];
  if (Object.keys(ordered).length > 0) {
    const dumped = dump(ordered, {
      schema: FAILSAFE_SCHEMA,
      lineWidth: -1,
      noRefs: true,
      quotingType: '"'
    }).replace(/\n$/, '');
    if (dumped) {
      lines.push(dumped);
    }
  }
  lines.push('---');
  lines.push('');

  const cleanBody = body ? String(body).trimStart().replace(/(?:\r?\n)+$/, '') : '';
  if (cleanBody) {
    lines.push(cleanBody);
  }
  return lines.join('\n') + '\n';
}
