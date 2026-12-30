const PATH_PATTERN = /^(?:[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+)(?:\.(?:[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+))*$/u;
const ARRAY_INDEX_PATTERN = /^[0-9]+$/u;
const SIMPLE_FILTERS = new Set(['upper', 'lower', 'trim']);
const KNOWN_FILTERS = new Set(['upper', 'lower', 'trim', 'default']);
const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text) {
  return text.replace(/[&<>"']/gu, (character) => HTML_ESCAPES[character]);
}

function readPath(data, path) {
  let current = data;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_PATTERN.test(segment)) return undefined;
      const index = Number(segment);
      if (
        !Number.isSafeInteger(index) ||
        index >= current.length ||
        !Object.prototype.hasOwnProperty.call(current, index)
      ) {
        return undefined;
      }
      current = current[index];
    } else {
      if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined;
      current = current[segment];
    }
  }
  return current;
}

function splitTopLevel(expression) {
  const parts = [];
  let start = 0;
  let inString = false;
  for (let i = 0; i < expression.length; i += 1) {
    const character = expression[i];
    if (inString) {
      if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (character === '|') {
      parts.push(expression.slice(start, i));
      start = i + 1;
    }
  }
  if (inString) throw new Error('invalid template expression: unterminated filter argument');
  parts.push(expression.slice(start));
  return parts;
}

function parseFilter(raw) {
  const text = raw.trim();
  if (text.length === 0) throw new Error('invalid filter: empty filter');
  if (SIMPLE_FILTERS.has(text)) return { name: text };
  const defaultMatch = /^default\("([^"\\]*)"\)$/u.exec(text);
  if (defaultMatch) return { name: 'default', value: defaultMatch[1] };
  const nameMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)/u.exec(text);
  if (nameMatch && !KNOWN_FILTERS.has(nameMatch[1])) {
    throw new Error(`unknown filter: ${nameMatch[1]}`);
  }
  throw new Error(`invalid filter: ${text}`);
}

function parseExpression(expression) {
  const parts = splitTopLevel(expression);
  const path = parts[0].trim();
  if (!PATH_PATTERN.test(path)) throw new Error(`invalid template expression: ${expression.trim()}`);
  return { path, filters: parts.slice(1).map(parseFilter) };
}

function applyFilters(value, missing, filters) {
  let current = value;
  let isMissing = missing;
  for (const filter of filters) {
    if (filter.name === 'upper') {
      current = String(isMissing ? '' : current).toUpperCase();
    } else if (filter.name === 'lower') {
      current = String(isMissing ? '' : current).toLowerCase();
    } else if (filter.name === 'trim') {
      current = String(isMissing ? '' : current).trim();
    } else if (isMissing) {
      current = filter.value;
      isMissing = false;
    }
  }
  return { value: current, missing: isMissing };
}

export function renderTemplate(template, data, options = {}) {
  if (typeof template !== 'string') throw new TypeError('template must be a string');
  const strict = options?.strict === true;
  let output = '';
  let cursor = 0;
  while (cursor < template.length) {
    const open = template.indexOf('{{', cursor);
    if (open === -1) {
      output += template.slice(cursor);
      break;
    }
    output += template.slice(cursor, open);
    const triple = template.startsWith('{{{', open);
    const closeToken = triple ? '}}}' : '}}';
    const expressionStart = open + (triple ? 3 : 2);
    const close = template.indexOf(closeToken, expressionStart);
    if (close === -1) throw new Error('unclosed template tag');
    const { path, filters } = parseExpression(template.slice(expressionStart, close));
    const raw = readPath(data, path);
    const result = applyFilters(raw, raw === undefined || raw === null, filters);
    let text;
    if (result.missing) {
      if (strict) throw new Error(`missing path: ${path}`);
      text = '';
    } else {
      text = String(result.value);
    }
    output += triple ? text : escapeHtml(text);
    cursor = close + closeToken.length;
  }
  return output;
}
