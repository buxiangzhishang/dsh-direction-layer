/**
 * SemVer helpers for the release badge widget.
 *
 * Versions are compared by core numbers and then by prerelease identifiers.
 * Ranges support the common caret, tilde, comparison and wildcard forms.
 */

function parseVersion(input) {
  if (typeof input !== 'string') {
    throw new Error('version must be a string');
  }
  const withoutBuild = input.split('+')[0];
  const dash = withoutBuild.indexOf('-');
  const coreText = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
  const prereleaseText = dash === -1 ? '' : withoutBuild.slice(dash + 1);
  const core = coreText.split('.').map((part) => Number(part));
  if (core.length !== 3 || core.some((part) => !Number.isFinite(part))) {
    throw new Error(`invalid version: ${input}`);
  }
  return {
    major: core[0],
    minor: core[1],
    patch: core[2],
    prerelease: prereleaseText === '' ? [] : prereleaseText.split('.'),
  };
}

function comparePrerelease(left, right) {
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1;
  if (right.length === 0) return -1;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (index >= left.length) return -1;
    if (index >= right.length) return 1;
    const a = left[index];
    const b = right[index];
    const aNumeric = /^[0-9]+$/.test(a);
    const bNumeric = /^[0-9]+$/.test(b);
    if (aNumeric && bNumeric) {
      const difference = Number(a) - Number(b);
      if (difference !== 0) return difference < 0 ? -1 : 1;
    } else if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

function compareParsed(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

export function compareSemver(a, b) {
  return compareParsed(parseVersion(a), parseVersion(b));
}

function parseTerm(term) {
  if (term === '*' || term === 'x' || term === 'X') return { wildcard: true };
  const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(term);
  if (!match) throw new Error(`invalid range term: ${term}`);
  return {
    operator: match[1] || '=',
    version: parseVersion(match[2]),
  };
}

function parseRange(range) {
  if (typeof range !== 'string') throw new Error('range must be a string');
  return range
    .split('||')
    .map((branch) => branch.trim().split(/\s+/).filter(Boolean).map(parseTerm));
}

function termMatches(term, candidate) {
  if (term.wildcard) return true;
  const target = term.version;
  const difference = compareParsed(candidate, target);
  switch (term.operator) {
    case '=':
      return difference === 0;
    case '>':
      return difference > 0;
    case '>=':
      return difference >= 0;
    case '<':
      return difference < 0;
    case '<=':
      return difference <= 0;
    case '~': {
      const upper = {
        major: target.major,
        minor: target.minor + 1,
        patch: 0,
        prerelease: [],
      };
      return difference >= 0 && compareParsed(candidate, upper) < 0;
    }
    case '^': {
      const upper = target.major > 0
        ? { major: target.major + 1, minor: 0, patch: 0, prerelease: [] }
        : { major: 1, minor: 0, patch: 0, prerelease: [] };
      return difference >= 0 && compareParsed(candidate, upper) < 0;
    }
    default:
      return false;
  }
}

export function satisfies(version, range) {
  const candidate = parseVersion(version);
  const branches = parseRange(range);
  return branches.some((branch) => branch.every((term) => termMatches(term, candidate)));
}
