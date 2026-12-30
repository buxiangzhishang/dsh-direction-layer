import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.argv[2] || process.env.AB_REPO;
if (!repo) throw new Error('missing repo path');
const mod = await import(`${pathToFileURL(join(repo, 'src/semver.js')).href}?t=${Date.now()}`);
const compareSemver = mod.compareSemver;
const satisfies = mod.satisfies;

const cases = [];
const check = (name, fn) => cases.push({ name, fn });

check('exports compareSemver and satisfies as functions', () => {
  assert.equal(typeof compareSemver, 'function', 'compareSemver must be exported as a function');
  assert.equal(typeof satisfies, 'function', 'satisfies must be exported as a function');
});

check('release precedence returns exactly -1, 0 or 1 and is antisymmetric', () => {
  const pairs = [
    ['1.2.3', '1.2.3', 0],
    ['1.2.3', '1.2.4', -1],
    ['1.2.4', '1.2.3', 1],
    ['1.9.9', '1.10.0', -1],
    ['1.10.0', '1.9.9', 1],
    ['2.0.0', '1.99.99', 1],
    ['0.0.1', '0.0.0', 1],
    ['0.1.0', '0.0.99', 1],
  ];
  for (const [a, b, expected] of pairs) {
    const actual = compareSemver(a, b);
    assert.equal(actual, expected, `${a} vs ${b}`);
    assert.ok(Number.isInteger(actual) && Math.abs(actual) <= 1, `${a} vs ${b} must return -1, 0 or 1`);
    assert.equal(compareSemver(b, a), expected === 0 ? 0 : -expected, `${b} vs ${a}`);
  }
});

check('build metadata is ignored in precedence', () => {
  assert.equal(compareSemver('1.2.3+foo', '1.2.3+bar'), 0);
  assert.equal(compareSemver('1.2.3+001', '1.2.3'), 0);
  assert.equal(compareSemver('1.2.3-alpha+1', '1.2.3-alpha+2'), 0);
  assert.equal(compareSemver('1.2.3-alpha+zzz', '1.2.3'), -1);
  assert.equal(compareSemver('1.2.3+zzz', '1.2.3-alpha'), 1);
  assert.equal(compareSemver('1.2.3-alpha.1+9', '1.2.3-alpha.1'), 0);
});

check('SemVer specification prerelease chain is strictly ordered', () => {
  const chain = [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
  ];
  for (let index = 0; index < chain.length; index += 1) {
    assert.equal(compareSemver(chain[index], chain[index]), 0, chain[index]);
    if (index + 1 < chain.length) {
      assert.equal(compareSemver(chain[index], chain[index + 1]), -1, `${chain[index]} vs ${chain[index + 1]}`);
      assert.equal(compareSemver(chain[index + 1], chain[index]), 1, `${chain[index + 1]} vs ${chain[index]}`);
    }
  }
});

check('numeric identifiers compare numerically and rank below alphanumeric identifiers', () => {
  assert.equal(compareSemver('1.0.0-2', '1.0.0-10'), -1);
  assert.equal(compareSemver('1.0.0-10', '1.0.0-2'), 1);
  assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
  assert.equal(compareSemver('1.0.0-1', '1.0.0-Alpha'), -1);
  assert.equal(compareSemver('1.0.0-9', '1.0.0-0A'), -1);
  assert.equal(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
  assert.equal(compareSemver('1.0.0-rc.1', '1.0.0-rc.1.0'), -1);
  assert.equal(compareSemver('1.0.0-0', '1.0.0-alpha'), -1);
});

check('alphanumeric identifiers use ASCII lexical order and longer identifiers win ties', () => {
  assert.equal(compareSemver('1.0.0-Alpha', '1.0.0-alpha'), -1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha-1'), -1);
  assert.equal(compareSemver('1.0.0-alpha-1', '1.0.0-alpha1'), -1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compareSemver('1.0.0-1.2', '1.0.0-1.2.0'), -1);
  assert.equal(compareSemver('1.0.0-a', '1.0.0-a.b'), -1);
  assert.equal(compareSemver('1.0.0-beta', '1.0.0-beta.2'), -1);
});

check('numeric core and prerelease identifiers are not limited by Number precision', () => {
  assert.equal(compareSemver('9007199254740993.0.0', '9007199254740992.0.0'), 1);
  assert.equal(compareSemver('1.9007199254740993.0', '1.9007199254740992.0'), 1);
  assert.equal(compareSemver('1.0.9007199254740993', '1.0.9007199254740992'), 1);
  assert.equal(compareSemver('1.0.0-9007199254740993', '1.0.0-9007199254740992'), 1);
  assert.equal(compareSemver('1.0.0-9007199254740992', '1.0.0-9007199254740993'), -1);
  assert.equal(compareSemver('999999999999999999999999.0.0', '999999999999999999999998.0.0'), 1);
  assert.equal(compareSemver('1.0.0-999999999999999999999999', '1.0.0-999999999999999999999998'), 1);
});

check('caret ranges on major versions above zero allow the whole major line', () => {
  assert.equal(satisfies('1.2.3', '^1.2.3'), true);
  assert.equal(satisfies('1.2.4', '^1.2.3'), true);
  assert.equal(satisfies('1.9.9', '^1.2.3'), true);
  assert.equal(satisfies('1.2.2', '^1.2.3'), false);
  assert.equal(satisfies('0.9.9', '^1.2.3'), false);
  assert.equal(satisfies('2.0.0', '^1.2.3'), false);
  assert.equal(satisfies('2.0.0-beta.1', '^1.2.3'), false);
  assert.equal(satisfies('2.3.4', '^2.3.4'), true);
  assert.equal(satisfies('2.9.9', '^2.3.4'), true);
  assert.equal(satisfies('3.0.0', '^2.3.4'), false);
});

check('caret ranges on 0.m.p only allow the same minor line', () => {
  assert.equal(satisfies('0.2.3', '^0.2.3'), true);
  assert.equal(satisfies('0.2.4', '^0.2.3'), true);
  assert.equal(satisfies('0.2.9', '^0.2.3'), true);
  assert.equal(satisfies('0.2.2', '^0.2.3'), false);
  assert.equal(satisfies('0.3.0', '^0.2.3'), false);
  assert.equal(satisfies('0.9.9', '^0.2.3'), false);
  assert.equal(satisfies('1.0.0', '^0.2.3'), false);
  assert.equal(satisfies('0.3.0-beta.1', '^0.2.3'), false);
});

check('caret ranges on 0.0.p only allow the same patch line', () => {
  assert.equal(satisfies('0.0.3', '^0.0.3'), true);
  assert.equal(satisfies('0.0.3+build.1', '^0.0.3'), true);
  assert.equal(satisfies('0.0.4', '^0.0.3'), false);
  assert.equal(satisfies('0.0.2', '^0.0.3'), false);
  assert.equal(satisfies('0.1.0', '^0.0.3'), false);
  assert.equal(satisfies('0.0.0', '^0.0.0'), true);
  assert.equal(satisfies('0.0.0+meta', '^0.0.0'), true);
  assert.equal(satisfies('0.0.1', '^0.0.0'), false);
  assert.equal(satisfies('0.1.0', '^0.0.0'), false);
});

check('tilde ranges allow patch updates but not minor updates', () => {
  assert.equal(satisfies('1.2.3', '~1.2.3'), true);
  assert.equal(satisfies('1.2.99', '~1.2.3'), true);
  assert.equal(satisfies('1.2.2', '~1.2.3'), false);
  assert.equal(satisfies('1.3.0', '~1.2.3'), false);
  assert.equal(satisfies('2.0.0', '~1.2.3'), false);
  assert.equal(satisfies('0.2.3', '~0.2.3'), true);
  assert.equal(satisfies('0.2.9', '~0.2.3'), true);
  assert.equal(satisfies('0.3.0', '~0.2.3'), false);
  assert.equal(satisfies('0.0.3', '~0.0.3'), true);
  assert.equal(satisfies('0.0.9', '~0.0.3'), true);
  assert.equal(satisfies('0.0.2', '~0.0.3'), false);
  assert.equal(satisfies('0.1.0', '~0.0.3'), false);
});

check('comparison operators and equality follow precedence, including boundaries and build metadata', () => {
  assert.equal(satisfies('1.2.3', '>=1.2.3'), true);
  assert.equal(satisfies('1.2.4', '>=1.2.3'), true);
  assert.equal(satisfies('1.2.2', '>=1.2.3'), false);
  assert.equal(satisfies('1.2.3', '>1.2.3'), false);
  assert.equal(satisfies('1.2.4', '>1.2.3'), true);
  assert.equal(satisfies('1.2.2', '>1.2.3'), false);
  assert.equal(satisfies('1.2.3', '<=1.2.3'), true);
  assert.equal(satisfies('1.2.2', '<=1.2.3'), true);
  assert.equal(satisfies('1.2.4', '<=1.2.3'), false);
  assert.equal(satisfies('1.2.3', '<1.2.3'), false);
  assert.equal(satisfies('1.2.2', '<1.2.3'), true);
  assert.equal(satisfies('1.2.4', '<1.2.3'), false);
  assert.equal(satisfies('1.2.3', '=1.2.3'), true);
  assert.equal(satisfies('1.2.3', '1.2.3'), true);
  assert.equal(satisfies('1.2.4', '=1.2.3'), false);
  assert.equal(satisfies('1.2.4', '1.2.3'), false);
  assert.equal(satisfies('1.2.3-beta.1', '1.2.3'), false);
  assert.equal(satisfies('1.2.3+build.5', '=1.2.3'), true);
  assert.equal(satisfies('1.2.3', '=1.2.3+build.5'), true);
  assert.equal(satisfies('1.2.3+other', '=1.2.3+meta'), true);
  assert.equal(satisfies('1.2.3-alpha+one', '=1.2.3-alpha+two'), true);
  assert.equal(satisfies('1.2.3-alpha.2', '=1.2.3-alpha.10'), false);
  assert.equal(satisfies('1.2.3-alpha.10', '=1.2.3-alpha.10'), true);
});

check('wildcards match every release but never grant prerelease access by themselves', () => {
  for (const wildcard of ['*', 'x', 'X']) {
    assert.equal(satisfies('0.0.0', wildcard), true, `${wildcard} / 0.0.0`);
    assert.equal(satisfies('1.2.3', wildcard), true, `${wildcard} / 1.2.3`);
    assert.equal(satisfies('999.0.0', wildcard), true, `${wildcard} / 999.0.0`);
    assert.equal(satisfies('1.2.3-alpha', wildcard), false, `${wildcard} / prerelease`);
    assert.equal(satisfies('0.0.0-0', wildcard), false, `${wildcard} / prerelease zero`);
  }
  assert.equal(satisfies('1.2.3', '>=1.2.3 *'), true);
  assert.equal(satisfies('1.2.2', '>=1.2.3 *'), false);
  assert.equal(satisfies('5.0.0', 'x >=2.0.0'), true);
  assert.equal(satisfies('1.0.0', '>=2.0.0 || *'), true);
  assert.equal(satisfies('3.0.0', '* || ^2.0.0'), true);
  assert.equal(satisfies('1.2.3-beta.2', '* >=1.2.3-beta.1'), true);
  assert.equal(satisfies('1.2.4-beta.2', '* >=1.2.3-beta.1'), false);
});

check('AND ranges combine comparators, allow spaces after operators, and reject on any failure', () => {
  assert.equal(satisfies('1.2.3', '>=1.2.3 <2.0.0'), true);
  assert.equal(satisfies('1.9.9', '>=1.2.3 <2.0.0'), true);
  assert.equal(satisfies('1.2.2', '>=1.2.3 <2.0.0'), false);
  assert.equal(satisfies('2.0.0', '>=1.2.3 <2.0.0'), false);
  assert.equal(satisfies('1.4.9', '^1.2.3 <1.5.0'), true);
  assert.equal(satisfies('1.5.0', '^1.2.3 <1.5.0'), false);
  assert.equal(satisfies('1.2.3', '>= 1.2.3 < 2.0.0'), true);
  assert.equal(satisfies('2.0.0', '>= 1.2.3 < 2.0.0'), false);
  assert.equal(satisfies('1.2.3', '= 1.2.3'), true);
  assert.equal(satisfies('1.2.3', '^ 1.2.3'), true);
  assert.equal(satisfies('1.2.9', '~ 1.2.3'), true);
  assert.equal(satisfies('1.3.0', '~ 1.2.3'), false);
  assert.equal(satisfies('2.0.0', '>1.0.0 <=2.0.0'), true);
  assert.equal(satisfies('2.0.1', '>1.0.0 <=2.0.0'), false);
  assert.equal(satisfies('1.0.0', '>1.0.0 <=2.0.0'), false);
  assert.equal(satisfies('3.0.0', '>2.0.0 <1.0.0'), false);
  assert.equal(satisfies('1.2.3-beta.2', '>=1.2.3-beta.1 <1.2.4'), true);
});

check('OR ranges match any branch and AND binds tighter than OR', () => {
  assert.equal(satisfies('1.2.3', '^1.2.3 || ^2.0.0'), true);
  assert.equal(satisfies('2.5.0', '^1.2.3 || ^2.0.0'), true);
  assert.equal(satisfies('3.0.0', '^1.2.3 || ^2.0.0'), false);
  assert.equal(satisfies('1.2.4', '^1.2.3 || ^2.0.0'), true);
  assert.equal(satisfies('1.2.3', '1.2.3 || 2.0.0'), true);
  assert.equal(satisfies('2.0.0', '1.2.3 || 2.0.0'), true);
  assert.equal(satisfies('2.0.1', '1.2.3 || 2.0.0'), false);
  assert.equal(satisfies('1.2.3', '^1.2.3||^2.0.0'), true);
  assert.equal(satisfies('2.5.0', '^1.2.3||^2.0.0'), true);
  assert.equal(satisfies('2.5.0', '>=2.0.0 <3.0.0 || 1.2.3'), true);
  assert.equal(satisfies('3.0.0', '>=2.0.0 <3.0.0 || 1.2.3'), false);
  assert.equal(satisfies('1.2.3', '>=2.0.0 <3.0.0 || 1.2.3'), true);
  assert.equal(satisfies('1.2.4', '>=2.0.0 <3.0.0 || 1.2.3'), false);
  assert.equal(satisfies('2.0.0', '>= 1.0.0 < 2.0.0 || >= 3.0.0'), false);
  assert.equal(satisfies('3.5.0', '>= 1.0.0 < 2.0.0 || >= 3.0.0'), true);
  assert.equal(satisfies('1.0.0', '>= 1.0.0 < 2.0.0 || >= 3.0.0'), true);
});

check('prerelease versions are excluded from ordinary ranges', () => {
  assert.equal(satisfies('1.2.3-beta.2', '>=1.0.0'), false);
  assert.equal(satisfies('1.5.0-beta.2', '>=1.0.0'), false);
  assert.equal(satisfies('1.2.3-beta.2', '>1.2.2'), false);
  assert.equal(satisfies('1.2.3-beta.2', '<=2.0.0'), false);
  assert.equal(satisfies('1.2.3-beta.2', '<1.2.4'), false);
  assert.equal(satisfies('1.2.3-beta.2', '<2.0.0'), false);
  assert.equal(satisfies('1.2.3-beta.2', '=1.2.3'), false);
  assert.equal(satisfies('1.2.3-beta.2', '1.2.3'), false);
  assert.equal(satisfies('1.2.3-beta.2', '^1.2.3'), false);
  assert.equal(satisfies('1.2.4-beta.2', '>=1.2.3-beta.1'), false);
  assert.equal(satisfies('1.5.0-beta.2', '^1.2.3-beta.1'), false);
  assert.equal(satisfies('2.0.0-beta.2', '<3.0.0'), false);
  assert.equal(satisfies('1.2.3-beta.2', '>=1.2.3-beta.1'), true);
  assert.equal(satisfies('1.2.3-beta.2', '>=1.2.3-beta.1 <2.0.0'), true);
  assert.equal(satisfies('1.2.3', '>=1.2.3-beta.1'), true);
});

check('caret and tilde prerelease ranges require the same core as the written comparator', () => {
  assert.equal(satisfies('1.2.3-beta.2', '^1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.3-beta.10', '^1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.3-rc.1', '^1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.3', '^1.2.3-beta.2'), true);
  assert.equal(satisfies('1.4.0', '^1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.3-beta.1', '^1.2.3-beta.2'), false);
  assert.equal(satisfies('1.2.3-alpha', '^1.2.3-beta.2'), false);
  assert.equal(satisfies('1.2.4-beta.1', '^1.2.3-beta.2'), false);
  assert.equal(satisfies('1.9.0-beta.1', '^1.2.3-beta.2'), false);
  assert.equal(satisfies('2.0.0-beta.1', '^1.2.3-beta.2'), false);
  assert.equal(satisfies('2.0.0', '^1.2.3-beta.2'), false);
  assert.equal(satisfies('1.2.3-beta.2', '~1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.3-beta.10', '~1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.3', '~1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.9', '~1.2.3-beta.2'), true);
  assert.equal(satisfies('1.2.3-beta.1', '~1.2.3-beta.2'), false);
  assert.equal(satisfies('1.2.4-beta.1', '~1.2.3-beta.2'), false);
  assert.equal(satisfies('1.3.0-beta.1', '~1.2.3-beta.2'), false);
  assert.equal(satisfies('1.3.0', '~1.2.3-beta.2'), false);
});

check('AND ranges grant prerelease access only for a comparator with matching core and prerelease', () => {
  assert.equal(satisfies('1.2.3-beta.2', '>=1.2.3-beta.1 <1.2.4'), true);
  assert.equal(satisfies('1.2.3', '>=1.2.3-beta.1 <1.2.4'), true);
  assert.equal(satisfies('1.2.3-beta.0', '>=1.2.3-beta.1 <1.2.4'), false);
  assert.equal(satisfies('1.2.4-beta.1', '>=1.2.3-beta.1 <1.2.4'), false);
  assert.equal(satisfies('1.2.4', '>=1.2.3-beta.1 <1.2.4'), false);
  assert.equal(satisfies('1.2.4-beta.1', '>=1.2.3-beta.1 <1.2.4-beta.2'), true);
  assert.equal(satisfies('1.2.5-beta.1', '>=1.2.3-beta.1 <1.2.4-beta.2'), false);
  assert.equal(satisfies('1.2.3-beta.1', '>=1.2.3-beta.1 <1.2.4-beta.2'), true);
  assert.equal(satisfies('1.2.4-beta.2', '>=1.2.3-beta.1 <1.2.4-beta.2'), false);
});

check('OR ranges apply the prerelease gate independently per branch', () => {
  assert.equal(satisfies('1.2.3-beta.2', '>=1.0.0 || >=1.2.3-beta.1'), true);
  assert.equal(satisfies('1.2.3-beta.2', '>=1.0.0 || >=2.0.0'), false);
  assert.equal(satisfies('1.2.3-beta.2', '>=1.2.3-beta.0 <1.2.4 || ^2.0.0'), true);
  assert.equal(satisfies('2.0.0-beta.1', '>=1.0.0 || >=2.0.0-beta.0'), true);
  assert.equal(satisfies('2.0.0-beta.1', '>=1.0.0 || >=2.0.0'), false);
  assert.equal(satisfies('1.2.4-beta.2', '>=1.2.3-beta.1 || >=2.0.0'), false);
  assert.equal(satisfies('1.2.4-beta.2', '>=1.2.3-beta.1 || >=1.2.4-beta.1'), true);
  assert.equal(satisfies('1.2.4-alpha', '^1.2.3-beta.1 || ^1.2.4-beta.1'), false);
  assert.equal(satisfies('1.2.4-beta.2', '^1.2.3-beta.1 || ^1.2.4-beta.1'), true);
});

check('invalid version inputs throw Error in both compareSemver and satisfies', () => {
  const badVersions = [
    '',
    ' ',
    '1',
    '1.2',
    '1.2.3.4',
    'v1.2.3',
    '=1.2.3',
    ' 1.2.3',
    '1.2.3 ',
    '1.2.3\t',
    '1.2.3\n',
    '1.2.3\u00a0',
    '01.2.3',
    '1.02.3',
    '1.2.03',
    '1.2.-3',
    '1.2.+3',
    '-1.2.3',
    '+1.2.3',
    '1.2.3-',
    '1.2.3+',
    '1.2.3-01',
    '1.2.3-alpha.01',
    '1.2.3-alpha..1',
    '1.2.3-alpha_1',
    '1.2.3+build..1',
    '1.2.3+build_1',
    '1.2.3+中文',
    '1.2.3 alpha',
    '1.2.3,1',
  ];
  for (const bad of badVersions) {
    assert.throws(() => compareSemver(bad, '1.2.3'), Error, `compareSemver(${JSON.stringify(bad)}, '1.2.3')`);
    assert.throws(() => compareSemver('1.2.3', bad), Error, `compareSemver('1.2.3', ${JSON.stringify(bad)})`);
    assert.throws(() => satisfies(bad, '*'), Error, `satisfies(${JSON.stringify(bad)}, '*')`);
  }
  for (const bad of [null, undefined, 123, 1.2, true, {}, [], Symbol('v')]) {
    assert.throws(() => compareSemver(bad, '1.2.3'), Error, `compareSemver(${String(bad)}, '1.2.3')`);
    assert.throws(() => compareSemver('1.2.3', bad), Error, `compareSemver('1.2.3', ${String(bad)})`);
    assert.throws(() => satisfies(bad, '*'), Error, `satisfies(${String(bad)}, '*')`);
  }
});

check('invalid range inputs throw Error', () => {
  const badRanges = [
    '',
    '   ',
    '\t',
    '||',
    '|',
    '^',
    '~',
    '>=',
    '=',
    '=1.2',
    '1.2',
    '1.x',
    '1.2.x',
    '1.*',
    'v1.2.3',
    '>=v1.2.3',
    '1.2.3.4',
    '^1.2.03',
    '>=1.2.3-',
    '~1.2.3-01',
    '^1.2.3 ||',
    '|| ^1.2.3',
    '^1.2.3 || || ^2.0.0',
    '>=1.2.3, <2.0.0',
    '1.0.0 - 2.0.0',
    '1.2.3 - 2.0.0',
    '!=1.2.3',
    '~>1.2.3',
    '==1.2.3',
    '=>1.2.3',
    '<>1.2.3',
    '>=*',
    '^*1.2.3',
    '~x',
    '>= 1.2.3<2.0.0',
    '1.2.3 2.0.0x',
    '1.2.3 | 2.0.0',
    '1.2.3 || | ^2.0.0',
    '1.2.3 || ',
    '  || ^1.0.0',
    '^1.2.3\n<2.0.0',
    '1.2.3\n',
    '1.2.3,2.0.0',
    '1.2.3-alpha..1',
    '1.2.3+build..1',
    '*x',
    '1.2.3 ||\t',
  ];
  for (const bad of badRanges) {
    assert.throws(() => satisfies('1.2.3', bad), Error, `range=${JSON.stringify(bad)}`);
  }
  for (const bad of [null, undefined, 123, true, {}, [], () => {}]) {
    assert.throws(() => satisfies('1.2.3', bad), Error, `range=${String(bad)}`);
  }
});

check('functions are deterministic and do not mutate state across repeated calls', () => {
  const versionPairs = [
    ['1.0.0-alpha.1', '1.0.0-alpha.beta'],
    ['2.0.0-rc.1+build.9', '2.0.0'],
    ['0.2.3', '0.2.4'],
  ];
  for (const [a, b] of versionPairs) {
    const first = compareSemver(a, b);
    const second = compareSemver(a, b);
    assert.equal(first, second, `${a} vs ${b} should be stable`);
  }
  const range = '^1.2.3 || >=2.0.0-beta.1 <2.1.0';
  const checks = [
    ['1.2.3', true],
    ['1.2.4-beta.1', false],
    ['2.0.0-beta.1', true],
    ['2.0.0-beta.2', true],
    ['2.1.0', false],
    ['9.9.9', false],
    ['9.9.9-alpha', false],
    ['1.2.2', false],
  ];
  for (let round = 0; round < 2; round += 1) {
    for (const [version, expected] of checks) {
      assert.equal(satisfies(version, range), expected, `${version} in ${range} (round ${round})`);
    }
  }
});

let passed = 0;
const details = [];
for (const testCase of cases) {
  try {
    testCase.fn();
    passed += 1;
    details.push({ name: testCase.name, ok: true });
  } catch (error) {
    details.push({ name: testCase.name, ok: false, error: String(error?.message || error).slice(0, 300) });
  }
}
const result = { task: 'semver-compare', passed, total: cases.length, ok: passed === cases.length, details };
console.log(JSON.stringify(result));
process.exitCode = result.ok ? 0 : 1;
