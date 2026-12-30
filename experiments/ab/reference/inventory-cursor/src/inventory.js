function encodeCursor(item) {
  return Buffer.from(JSON.stringify({ createdAt: item.createdAt, id: item.id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0) throw new Error('invalid cursor');
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string' || !Number.isFinite(parsed.createdAt)) {
      throw new Error('invalid cursor');
    }
    return parsed;
  } catch {
    throw new Error('invalid cursor');
  }
}

export function listItems(items, options = {}) {
  const { limit = 2, cursor = null, category = null } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5) {
    throw new RangeError('limit must be an integer between 1 and 5');
  }
  const filtered = items
    .filter((item) => category === null || category === undefined || item.category === category)
    .slice()
    .sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let start = 0;
  if (cursor !== null) {
    const key = decodeCursor(cursor);
    const index = filtered.findIndex((item) => item.id === key.id && item.createdAt === key.createdAt);
    if (index < 0) throw new Error('invalid cursor');
    start = index + 1;
  }
  const page = filtered.slice(start, start + limit);
  const hasMore = start + limit < filtered.length;
  return {
    items: page,
    nextCursor: hasMore && page.length > 0 ? encodeCursor(page[page.length - 1]) : null,
  };
}
