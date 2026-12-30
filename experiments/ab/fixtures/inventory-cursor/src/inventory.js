/**
 * Inventory listing with cursor pagination.
 *
 * Current implementation ignores sorting, category and cursor.
 */
export function listItems(items, options = {}) {
  const limit = options.limit ?? 2;
  return {
    items: items.slice(0, limit),
    nextCursor: null,
  };
}
