/**
 * CSV parser.
 *
 * Current implementation is intentionally naive: it splits on commas and
 * newlines, so quoted fields are broken.
 */
export function parseCsv(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  return text
    .replace(/\r?\n$/u, '')
    .split(/\r?\n/u)
    .map((line) => line.split(','));
}
