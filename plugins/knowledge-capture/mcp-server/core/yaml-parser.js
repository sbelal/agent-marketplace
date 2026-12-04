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
    } else if (ch === '"' || ch === "'") {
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
    val === '>' || val === '|' || val === '|-' || val === '>-' || val === '|+' || val === '>+';

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmedLine = rawLine.trim();
    const indent = rawLine.search(/\S/);
    const activeBlock = (isSubMap && currentSubKey) ? subBlockStyle : blockStyle;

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
      currentSubKey = null;
      isSubMap = false;
      blockStyle = null;
      subBlockStyle = null;
      subKeyIndent = null;
      pendingBlankLines = 0;
      const colonIndex = findMappingColonIndex(rawLine);
      if (colonIndex > 0) {
        const key = rawLine.slice(0, colonIndex).trim();
        const value = rawLine.slice(colonIndex + 1).trim();

        if (value === '' || isBlockHeader(value)) {
          const isBlock = isBlockHeader(value);
          frontmatter[key] = isBlock ? '' : null;
          blockStyle = value.startsWith('|') ? 'literal' : (value.startsWith('>') ? 'folded' : null);
          currentKey = key;
        } else if (value.startsWith('[') && value.endsWith(']')) {
          frontmatter[key] = parseInlineArrayOrList(value, { stripMd: false });
          currentKey = key;
        } else {
          frontmatter[key] = stripQuotes(value);
          currentKey = key;
        }
      }
    } else if (currentKey) {
      const colonIndex = findMappingColonIndex(trimmedLine);
      if (isSubMap && subBlockStyle !== null && subKeyIndent !== null && indent <= subKeyIndent && colonIndex > 0 && !trimmedLine.startsWith('-')) {
        subBlockStyle = null;
        pendingBlankLines = 0;
      }
      if (blockStyle === null && subBlockStyle === null && colonIndex > 0 && !trimmedLine.startsWith('-')) {
        const subKey = trimmedLine.slice(0, colonIndex).trim();
        const subVal = trimmedLine.slice(colonIndex + 1).trim();

        if (frontmatter[currentKey] === null || typeof frontmatter[currentKey] !== 'object' || Array.isArray(frontmatter[currentKey])) {
          frontmatter[currentKey] = {};
        }
        isSubMap = true;
        currentSubKey = subKey;
        subKeyIndent = indent;
        subBlockStyle = null;
        pendingBlankLines = 0;

        if (subVal.startsWith('[') && subVal.endsWith(']')) {
          frontmatter[currentKey][subKey] = parseInlineArrayOrList(subVal, { stripMd: false });
        } else if (subVal === '' || isBlockHeader(subVal)) {
          const isBlock = isBlockHeader(subVal);
          frontmatter[currentKey][subKey] = isBlock ? '' : [];
          subBlockStyle = subVal.startsWith('|') ? 'literal' : (subVal.startsWith('>') ? 'folded' : null);
        } else {
          frontmatter[currentKey][subKey] = stripQuotes(subVal);
        }
      } else if (blockStyle === null && subBlockStyle === null && trimmedLine.startsWith('-')) {
        const item = stripQuotes(trimmedLine.replace(/^-\s*/, '').trim());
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
          }
        } else {
          if (typeof frontmatter[currentKey] === 'string') {
            frontmatter[currentKey] = appendBlockSegment(
              frontmatter[currentKey],
              trimmedLine,
              blockStyle || 'folded'
            );
          } else if (frontmatter[currentKey] === null) {
            pendingBlankLines = 0;
            frontmatter[currentKey] = trimmedLine;
          }
        }
      }
    }
  }

  for (const [k, v] of Object.entries(frontmatter)) {
    if (v === null) frontmatter[k] = '';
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

function formatYamlScalar(val) {
  const str = String(val);
  if (!str) return '""';
  const needsQuoting =
    /[\r\n]/.test(str) ||
    str !== str.trim() ||
    /[:#]/.test(str) && (str.includes(': ') || str.endsWith(':') || str.includes(' #') || str.startsWith('#')) ||
    /^[\[{}\-*&!>|'"@`%,?]/.test(str) ||
    /["']/.test(str);
  return needsQuoting ? JSON.stringify(str) : str;
}

function formatYamlArrayItem(val) {
  const str = String(val).trim();
  if (!str) return '""';
  if (/[,[\]{}:#"']/.test(str) || /\s/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

function serializeObjectField(lines, key, val) {
  lines.push(`${key}:`);
  for (const [subk, subv] of Object.entries(val)) {
    if (subv === undefined) continue;
    if (Array.isArray(subv)) {
      if (subv.length === 0) {
        lines.push(`  ${subk}: []`);
      } else {
        lines.push(`  ${subk}: [${subv.map(v => formatYamlArrayItem(v)).filter(Boolean).join(', ')}]`);
      }
    } else if (typeof subv === 'object' && subv !== null) {
      lines.push(`  ${subk}: ${JSON.stringify(subv)}`);
    } else {
      lines.push(`  ${subk}: ${formatYamlScalar(subv === null ? '' : subv)}`);
    }
  }
}

export function serializeYamlFrontmatter(frontmatter, body) {
  const lines = ['---'];
  const keys = ['name', 'type', 'domain', 'description', 'verified', 'overrides', 'related'];

  for (const k of keys) {
    if (frontmatter[k] !== undefined && frontmatter[k] !== null && frontmatter[k] !== '') {
      const val = frontmatter[k];
      if (Array.isArray(val)) {
        if (val.length === 0) {
          lines.push(`${k}: []`);
        } else {
          lines.push(`${k}: [${val.map(v => formatYamlArrayItem(v)).filter(Boolean).join(', ')}]`);
        }
      } else if (typeof val === 'object') {
        serializeObjectField(lines, k, val);
      } else {
        lines.push(`${k}: ${formatYamlScalar(val)}`);
      }
    }
  }

  for (const [k, v] of Object.entries(frontmatter)) {
    if (k === 'slug' && frontmatter.name && v === frontmatter.name) continue;
    if (k === 'trigger' && frontmatter.description && v === frontmatter.description) continue;
    if (!keys.includes(k) && v !== undefined && v !== null) {
      if (Array.isArray(v)) {
        lines.push(`${k}: [${v.map(item => formatYamlArrayItem(item)).filter(Boolean).join(', ')}]`);
      } else if (typeof v === 'object') {
        serializeObjectField(lines, k, v);
      } else {
        lines.push(`${k}: ${formatYamlScalar(v)}`);
      }
    }
  }

  lines.push('---');
  lines.push('');
  lines.push(body ? body.trimStart() : '');
  return lines.join('\n') + '\n';
}
