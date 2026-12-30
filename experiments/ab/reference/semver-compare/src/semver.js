/**
 * SemVer 2.0.0 precedence and range matching (reference implementation).
 */

const VERSION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const IDENTIFIER_PATTERN = /^[0-9A-Za-z-]+$/;
const DIGITS_PATTERN = /^[0-9]+$/;

function parseVersion(input) {
  if (typeof input !== 'string') {
    throw new Error('version must be a string');
  }
  if (input.length === 0 || /\s/.test(input)) {
    throw new Error(`invalid version: ${JSON.stringify(input)}`);
  }
  const match = VERSION_PATTERN.exec(input);
  if (!match || match[0] !== input) {
    throw new Error(`invalid version: ${JSON.stringify(input)}`);
  }
  const prerelease = [];
  if (match[4] !== undefined) {
    for (const identifier of match[4].split('.')) {
      if (!IDENTIFIER_PATTERN.test(identifier)) {
        throw new Error(`invalid prerelease identifier: ${identifier}`);
      }
      if (DIGITS_PATTERN.test(identifier)) {
        if (identifier.length > 1 && identifier[0] === '0') {
          throw new Error(`invalid numeric prerelease identifier: ${identifier}`);
        }
        prerelease.push({ numeric: true, value: BigInt(identifier) });
      } else {
        prerelease.push({ numeric: false, value: identifier });
      }
    }
  }
  if (match[5] !== undefined) {
    for (const identifier of match[5].split('.')) {
      if (!IDENTIFIER_PATTERN.test(identifier)) {
        throw new Error(`invalid build identifier: ${identifier}`);
      }
    }
  }
  return {
    major: BigInt(match[1]),
    minor: BigInt(match[2]),
    patch: BigInt(match[3]),
    prerelease,
  };
}

function compareParsed(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    if (index >= a.prerelease.length) return -1;
    if (index >= b.prerelease.length) return 1;
    const left = a.prerelease[index];
    const right = b.prerelease[index];
    let order;
    if (left.numeric && right.numeric) {
      order = left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
    } else if (left.numeric) {
      order = -1;
    } else if (right.numeric) {
      order = 1;
    } else {
      order = left.value < right.value ? -1 : left.value > right.value ? 1 : 0;
    }
    if (order !== 0) return order;
  }
  return 0;
}

export function compareSemver(a, b) {
  return compareParsed(parseVersion(a), parseVersion(b));
}

function isWhitespace(character) {
  return character === ' ' || character === '\t';
}

function parseBranch(text) {
  const branch = text.replace(/^[ \t]+|[ \t]+$/g, '');
  if (branch.length === 0) {
    throw new Error('invalid range: empty branch');
  }
  const comparators = [];
  let index = 0;
  while (index < branch.length) {
    while (index < branch.length && isWhitespace(branch[index])) index += 1;
    if (index >= branch.length) break;

    let operator = null;
    const operatorMatch = /^(>=|<=|>|<|=|\^|~)/.exec(branch.slice(index));
    if (operatorMatch) {
      operator = operatorMatch[1];
      index += operator.length;
    }
    while (index < branch.length && isWhitespace(branch[index])) index += 1;

    let end = index;
    while (end < branch.length && !isWhitespace(branch[end])) end += 1;
    const token = branch.slice(index, end);
    if (token.length === 0) {
      throw new Error('invalid range: missing version');
    }
    index = end;

    if (token === '*' || token === 'x' || token === 'X') {
      if (operator !== null) {
        throw new Error('invalid range: wildcard cannot have an operator');
      }
      comparators.push({ type: 'any' });
      continue;
    }

    const version = parseVersion(token);
    if (operator === '^') {
      comparators.push({ type: 'caret', version });
    } else if (operator === '~') {
      comparators.push({ type: 'tilde', version });
    } else {
      comparators.push({ type: 'compare', operator: operator ?? '=', version });
    }
  }
  if (comparators.length === 0) {
    throw new Error('invalid range: no comparators');
  }
  return comparators;
}

function parseRange(range) {
  if (typeof range !== 'string') {
    throw new Error('range must be a string');
  }
  return range.split('||').map((branch) => parseBranch(branch));
}

function upperBound(major, minor, patch) {
  return { major, minor, patch, prerelease: [] };
}

function comparatorHolds(comparator, candidate) {
  if (comparator.type === 'any') return true;

  const target = comparator.version;
  const order = compareParsed(candidate, target);

  if (comparator.type === 'compare') {
    switch (comparator.operator) {
      case '=':
        return order === 0;
      case '>':
        return order > 0;
      case '>=':
        return order >= 0;
      case '<':
        return order < 0;
      case '<=':
        return order <= 0;
      default:
        return false;
    }
  }

  if (comparator.type === 'caret') {
    if (order < 0) return false;
    let upper;
    if (target.major > 0n) {
      upper = upperBound(target.major + 1n, 0n, 0n);
    } else if (target.minor > 0n) {
      upper = upperBound(0n, target.minor + 1n, 0n);
    } else {
      upper = upperBound(0n, 0n, target.patch + 1n);
    }
    return compareParsed(candidate, upper) < 0;
  }

  if (comparator.type === 'tilde') {
    if (order < 0) return false;
    const upper = upperBound(target.major, target.minor + 1n, 0n);
    return compareParsed(candidate, upper) < 0;
  }

  return false;
}

function sameCore(a, b) {
  return a.major === b.major && a.minor === b.minor && a.patch === b.patch;
}

function branchMatches(branch, candidate) {
  for (const comparator of branch) {
    if (!comparatorHolds(comparator, candidate)) return false;
  }
  if (candidate.prerelease.length > 0) {
    const hasPrereleaseAnchor = branch.some((comparator) => (
      comparator.type !== 'any'
      && comparator.version.prerelease.length > 0
      && sameCore(comparator.version, candidate)
    ));
    if (!hasPrereleaseAnchor) return false;
  }
  return true;
}

export function satisfies(version, range) {
  const candidate = parseVersion(version);
  const branches = parseRange(range);
  return branches.some((branch) => branchMatches(branch, candidate));
}
