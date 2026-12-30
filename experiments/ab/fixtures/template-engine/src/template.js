/**
 * Small template renderer.
 *
 * Replaces top-level `{{ key }}` placeholders with string values from the
 * supplied data object.
 */
function stringify(value) {
  return value === null || value === undefined ? '' : String(value);
}

export function renderTemplate(template, data, options = {}) {
  if (typeof template !== 'string') {
    return String(template);
  }
  const context = data !== null && typeof data === 'object' ? data : {};
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, key) => {
    return stringify(context[key.trim()]);
  });
}
