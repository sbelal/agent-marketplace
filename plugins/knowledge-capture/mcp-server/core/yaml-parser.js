const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function stripInlineYamlComment(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let inQuote = null;
  let bracketDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuote) {
      if (ch === '\\' && inQuote === '"' && i + 1 < raw.length) {
        i++;
      } else if (ch === inQuote) {
        if (inQuote === "'" && raw[i + 1] === "'") {
          i++;
        } else {
          inQuote = null;
        }
      }
    } else {
      if (ch === '"' || ch === "'") {
        const prev = i === 0 ? ' ' : raw[i - 1];
        if (/[\s[:{,]/.test(prev)) {
          inQuote = ch;
        }
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']' && bracketDepth > 0) {
        bracketDepth--;
      } else if (ch === '#' && bracketDepth === 0 && (i === 0 || /\s/.test(raw[i - 1]))) {
        return raw.slice(0, i).trim();
      }
    }
  }
  return raw.trim();
}

export function stripQuotes(str) {
  const s = String(str || '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === 'string') {
        return parsed;
      }
    } catch {}
    return s.slice(1, -1).trim();
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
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

function findMappingColonIndex(line) {
  const idx = line.indexOf(':');
  if (idx <= 0) return -1;
  if (idx === line.length - 1 || /\s/.test(line[idx + 1])) {
    return idx;
  }
  return -1;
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
    rawYaml = afterOpen.slice(0, closeMatch.index).trim();
    body = afterOpen.slice(closeMatch.index + closeMatch[0].length).trimStart();
  }

  const frontmatter = {};

  const lines = rawYaml ? rawYaml.split(/\r?\n/) : [];
  let currentKey = null;
  let currentSubKey = null;
  let isSubMap = false;
  let blockStyle = null;
  let subBlockStyle = null;
  let subKeyIndent = null;
  let pendingBlankLines = 0;
  let openFlowBuf = null;
  let openFlowTarget = null; // { key, subKey }
  let openQuoteChar = null;
  let openQuoteBuf = null;
  let openQuoteTarget = null; // { key, subKey }

  const appendBlockSegment = (existing, segment, style) => {
    if (!existing) {
      pendingBlankLines = 0;
      return segment;
    }
    const blankCount = pendingBlankLines;
    pendingBlankLines = 0;
    if (style === 'literal') {
      return existing + '\n'.repeat(1 + blankCount) + segment;
    }
    // Folded ('>') scalar: single newline folds to space; blank lines become newlines
    const sep = blankCount > 0 ? '\n'.repeat(blankCount) : ' ';
    return existing + sep + segment;
  };

  const isBlockHeader = (val) =>
    /^[|>](?:[+-]?\d*|\d*[+-]?)$/.test(val);

  const isUnclosedQuote = (val) => {
    if (!val || val.length < 1) return null;
    const ch = val[0];
    if (ch !== '"' && ch !== "'") return null;
    if (val.length === 1) return ch;
    let closed = false;
    for (let idx = 1; idx < val.length; idx++) {
      if (ch === '"' && val[idx] === '\\') {
        idx++;
        continue;
      }
      if (val[idx] === ch) {
        if (ch === "'" && val[idx + 1] === "'") {
          idx++;
          continue;
        }
        closed = (idx === val.length - 1);
      }
    }
    return closed ? null : ch;
  };

  const assignTarget = (target, val) => {
    if (target.subKey) {
      frontmatter[target.key][target.subKey] = val;
    } else {
      frontmatter[target.key] = val;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmedLine = rawLine.trim();
    const indent = rawLine.search(/\S/);
    const activeBlock = (isSubMap && currentSubKey) ? subBlockStyle : blockStyle;

    // Continue accumulating an open multiline flow array ([ ... ])
    if (openFlowBuf !== null && openFlowTarget) {
      if (!trimmedLine || trimmedLine.startsWith('#')) continue;
      const piece = stripInlineYamlComment(trimmedLine);
      openFlowBuf += ' ' + piece;
      if (piece.endsWith(']')) {
        assignTarget(openFlowTarget, parseInlineArrayOrList(openFlowBuf, { stripMd: false }));
        openFlowBuf = null;
        openFlowTarget = null;
      }
      continue;
    }

    // Continue accumulating an open multiline quoted scalar ("..." or '...')
    if (openQuoteChar !== null && openQuoteTarget) {
      if (!trimmedLine) {
        openQuoteBuf += '\n';
        continue;
      }
      const piece = stripInlineYamlComment(trimmedLine);
      openQuoteBuf += ' ' + piece;
      if (!isUnclosedQuote(openQuoteBuf)) {
        assignTarget(openQuoteTarget, stripQuotes(openQuoteBuf));
        openQuoteChar = null;
        openQuoteBuf = null;
        openQuoteTarget = null;
      }
      continue;
    }

    if (!trimmedLine) {
      if (activeBlock && currentKey) {
        const curVal = (isSubMap && currentSubKey) ? frontmatter[currentKey][currentSubKey] : frontmatter[currentKey];
        if (typeof curVal === 'string' && curVal.length > 0) {
          pendingBlankLines++;
        }
      }
      continue;
    }

    if (trimmedLine.startsWith('#') && !(activeBlock && indent > 0)) {
      continue;
    }

    if (indent === 0) {
      // Handle zero-indent YAML sequence items under an active mapping key (e.g., related:\n- rule-a)
      if (
        currentKey &&
        blockStyle === null &&
        !isSubMap &&
        /^-(?:\s|$)/.test(trimmedLine) &&
        (frontmatter[currentKey] === null || Array.isArray(frontmatter[currentKey]))
      ) {
        const item = stripQuotes(stripInlineYamlComment(trimmedLine.replace(/^-\s*/, '').trim()));
        if (!Array.isArray(frontmatter[currentKey])) {
          frontmatter[currentKey] = [];
        }
        if (item) frontmatter[currentKey].push(item);
        continue;
      }

      currentKey = null;
      currentSubKey = null;
      isSubMap = false;
      blockStyle = null;
      subBlockStyle = null;
      subKeyIndent = null;
      pendingBlankLines = 0;
      const colonIndex = findMappingColonIndex(rawLine);
      if (colonIndex > 0) {
        const key = rawLine.slice(0, colonIndex).trim();
        if (FORBIDDEN_KEYS.has(key)) {
          continue;
        }
        const value = stripInlineYamlComment(rawLine.slice(colonIndex + 1));

        if (value === '' || isBlockHeader(value)) {
          const isBlock = isBlockHeader(value);
          frontmatter[key] = isBlock ? '' : null;
          blockStyle = value.startsWith('|') ? 'literal' : (value.startsWith('>') ? 'folded' : null);
          currentKey = key;
        } else if (value === '{}') {
          frontmatter[key] = {};
          currentKey = key;
        } else if (value.startsWith('[') && value.endsWith(']')) {
          frontmatter[key] = parseInlineArrayOrList(value, { stripMd: false });
          currentKey = key;
        } else if (value.startsWith('[') && !value.endsWith(']')) {
          frontmatter[key] = [];
          openFlowBuf = value;
          openFlowTarget = { key, subKey: null };
          currentKey = key;
        } else {
          const unclosed = isUnclosedQuote(value);
          if (unclosed) {
            frontmatter[key] = '';
            openQuoteChar = unclosed;
            openQuoteBuf = value;
            openQuoteTarget = { key, subKey: null };
            currentKey = key;
          } else {
            frontmatter[key] = stripQuotes(value);
            currentKey = key;
          }
        }
      }
    } else if (currentKey) {
      const colonIndex = findMappingColonIndex(trimmedLine);
      if (isSubMap && subBlockStyle !== null && subKeyIndent !== null && indent <= subKeyIndent && colonIndex > 0 && !/^-(?:\s|$)/.test(trimmedLine)) {
        subBlockStyle = null;
        pendingBlankLines = 0;
      }
      const canBeSubMap = frontmatter[currentKey] === null || (typeof frontmatter[currentKey] === 'object' && !Array.isArray(frontmatter[currentKey]));
      const isListLine = /^-(?:\s|$)/.test(trimmedLine);
      if (blockStyle === null && subBlockStyle === null && colonIndex > 0 && !isListLine && canBeSubMap) {
        const subKey = trimmedLine.slice(0, colonIndex).trim();
        if (FORBIDDEN_KEYS.has(subKey)) {
          isSubMap = true;
          currentSubKey = null;
          continue;
        }
        const subVal = stripInlineYamlComment(trimmedLine.slice(colonIndex + 1));

        if (frontmatter[currentKey] === null || typeof frontmatter[currentKey] !== 'object' || Array.isArray(frontmatter[currentKey])) {
          frontmatter[currentKey] = {};
        }
        isSubMap = true;
        currentSubKey = subKey;
        subKeyIndent = indent;
        subBlockStyle = null;
        pendingBlankLines = 0;

        if (subVal === '{}') {
          frontmatter[currentKey][subKey] = {};
        } else if (subVal.startsWith('[') && subVal.endsWith(']')) {
          frontmatter[currentKey][subKey] = parseInlineArrayOrList(subVal, { stripMd: false });
        } else if (subVal.startsWith('[') && !subVal.endsWith(']')) {
          frontmatter[currentKey][subKey] = [];
          openFlowBuf = subVal;
          openFlowTarget = { key: currentKey, subKey };
        } else if (subVal === '' || isBlockHeader(subVal)) {
          const isBlock = isBlockHeader(subVal);
          frontmatter[currentKey][subKey] = isBlock ? '' : null;
          subBlockStyle = subVal.startsWith('|') ? 'literal' : (subVal.startsWith('>') ? 'folded' : null);
        } else {
          const unclosed = isUnclosedQuote(subVal);
          if (unclosed) {
            frontmatter[currentKey][subKey] = '';
            openQuoteChar = unclosed;
            openQuoteBuf = subVal;
            openQuoteTarget = { key: currentKey, subKey };
          } else {
            frontmatter[currentKey][subKey] = stripQuotes(subVal);
          }
        }
      } else if (
        blockStyle === null &&
        subBlockStyle === null &&
        isListLine &&
        (isSubMap && currentSubKey
          ? (frontmatter[currentKey][currentSubKey] === null || Array.isArray(frontmatter[currentKey][currentSubKey]))
          : (frontmatter[currentKey] === null || Array.isArray(frontmatter[currentKey])))
      ) {
        const item = stripQuotes(stripInlineYamlComment(trimmedLine.replace(/^-\s*/, '').trim()));
        if (isSubMap && currentSubKey) {
          if (!Array.isArray(frontmatter[currentKey][currentSubKey])) {
            frontmatter[currentKey][currentSubKey] = [];
          }
          if (item) frontmatter[currentKey][currentSubKey].push(item);
        } else {
          if (!Array.isArray(frontmatter[currentKey])) {
            frontmatter[currentKey] = [];
          }
          if (item) frontmatter[currentKey].push(item);
        }
      } else {
        if (isSubMap && currentSubKey) {
          if (typeof frontmatter[currentKey][currentSubKey] === 'string') {
            frontmatter[currentKey][currentSubKey] = appendBlockSegment(
              frontmatter[currentKey][currentSubKey],
              trimmedLine,
              subBlockStyle || 'folded'
            );
          } else if (frontmatter[currentKey][currentSubKey] === null) {
            pendingBlankLines = 0;
            frontmatter[currentKey][currentSubKey] = stripQuotes(trimmedLine);
          }
        } else if (!isSubMap) {
          if (typeof frontmatter[currentKey] === 'string') {
            frontmatter[currentKey] = appendBlockSegment(
              frontmatter[currentKey],
              trimmedLine,
              blockStyle || 'folded'
            );
          } else if (frontmatter[currentKey] === null) {
            pendingBlankLines = 0;
            frontmatter[currentKey] = stripQuotes(trimmedLine);
          }
        }
      }
    }
  }

  // Finalize any unclosed multiline flow array or quoted scalar gracefully
  if (openFlowBuf !== null && openFlowTarget) {
    assignTarget(openFlowTarget, parseInlineArrayOrList(openFlowBuf.replace(/^\[/, '').replace(/\]$/, ''), { stripMd: false }));
  }
  if (openQuoteBuf !== null && openQuoteTarget) {
    assignTarget(openQuoteTarget, stripQuotes(openQuoteBuf));
  }

  for (const [k, v] of Object.entries(frontmatter)) {
    if (v === null) {
      frontmatter[k] = '';
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      for (const [sk, sv] of Object.entries(v)) {
        if (sv === null) v[sk] = '';
      }
    }
  }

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

  return { frontmatter, body };
}

function isSafeYamlKey(key) {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_KEYS.has(key) && !/[\r\n:]/.test(key) && key === key.trim();
}

function formatDateScalar(val) {
  return Number.isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
}

function formatYamlScalar(val) {
  const str = val instanceof Date ? formatDateScalar(val) : String(val);
  if (!str) return '""';
  const needsQuoting =
    /[\r\n]/.test(str) ||
    str !== str.trim() ||
    ((/[:#]/.test(str)) && (/:\s/.test(str) || str.endsWith(':') || /\s#/.test(str) || str.startsWith('#'))) ||
    /^[\[{}\-*&!>|'"@`%,?]/.test(str) ||
    /["']/.test(str);
  return needsQuoting ? JSON.stringify(str) : str;
}

function formatYamlArrayItem(val) {
  const str = (val instanceof Date ? formatDateScalar(val) : String(val)).trim();
  if (!str) return '""';
  if (/[,[\]{}:#"']/.test(str) || /\s/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

function serializeObjectField(lines, key, val) {
  const entries = Object.entries(val).filter(([subk, subv]) => isSafeYamlKey(subk) && subv !== undefined);
  if (entries.length === 0) {
    lines.push(`${key}: {}`);
    return;
  }
  lines.push(`${key}:`);
  for (const [subk, subv] of entries) {
    if (Array.isArray(subv)) {
      if (subv.length === 0) {
        lines.push(`  ${subk}: []`);
      } else {
        lines.push(`  ${subk}: [${subv.map(v => formatYamlArrayItem(v)).filter(Boolean).join(', ')}]`);
      }
    } else if (subv instanceof Date) {
      lines.push(`  ${subk}: ${formatYamlScalar(subv)}`);
    } else if (typeof subv === 'object' && subv !== null) {
      lines.push(`  ${subk}: ${JSON.stringify(subv)}`);
    } else {
      lines.push(`  ${subk}: ${formatYamlScalar(subv === null ? '' : subv)}`);
    }
  }
}

export function serializeYamlFrontmatter(frontmatter, body) {
  const safeFm = (frontmatter && typeof frontmatter === 'object' && !Array.isArray(frontmatter)) ? frontmatter : {};
  const lines = ['---'];
  const keys = ['name', 'type', 'domain', 'description', 'verified', 'overrides', 'related'];

  for (const k of keys) {
    if (safeFm[k] !== undefined && safeFm[k] !== null && safeFm[k] !== '') {
      const val = safeFm[k];
      if (Array.isArray(val)) {
        if (val.length === 0) {
          lines.push(`${k}: []`);
        } else {
          lines.push(`${k}: [${val.map(v => formatYamlArrayItem(v)).filter(Boolean).join(', ')}]`);
        }
      } else if (val instanceof Date) {
        const formatted = formatDateScalar(val);
        if (formatted) lines.push(`${k}: ${formatYamlScalar(formatted)}`);
      } else if (typeof val === 'object') {
        serializeObjectField(lines, k, val);
      } else {
        lines.push(`${k}: ${formatYamlScalar(val)}`);
      }
    }
  }

  for (const [k, v] of Object.entries(safeFm)) {
    if (!isSafeYamlKey(k)) continue;
    if (k === 'slug' && safeFm.name && v === safeFm.name) continue;
    if (k === 'trigger' && safeFm.description && v === safeFm.description) continue;
    if (!keys.includes(k) && v !== undefined && v !== null) {
      if (Array.isArray(v)) {
        lines.push(`${k}: [${v.map(item => formatYamlArrayItem(item)).filter(Boolean).join(', ')}]`);
      } else if (v instanceof Date) {
        lines.push(`${k}: ${formatYamlScalar(v)}`);
      } else if (typeof v === 'object') {
        serializeObjectField(lines, k, v);
      } else {
        lines.push(`${k}: ${formatYamlScalar(v)}`);
      }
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
