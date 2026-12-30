import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSemver, satisfies } from '../src/semver.js';

test('compares release precedence and ignores build metadata', () => {
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('1.2.3', '1.2.4'), -1);
  assert.equal(compareSemver('1.10.0', '1.9.9'), 1);
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1);
  assert.equal(compareSemver('1.2.3+001', '1.2.3+build.9'), 0);
});

test('orders prerelease identifiers by SemVer rules', () => {
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.11'), -1);
  assert.equal(compareSemver('1.0.0-9', '1.0.0-0A'), -1);
  assert.equal(compareSemver('1.0.0-Alpha', '1.0.0-alpha'), -1);
});

test('caret allows compatible updates within 1.x', () => {
  for (const version of ['1.2.3', '1.2.4', '1.9.9']) {
    assert.equal(satisfies(version, '^1.2.3'), true, version);
  }
  for (const version of ['1.2.2', '0.9.9', '2.0.0']) {
    assert.equal(satisfies(version, '^1.2.3'), false, version);
  }
});

test('caret on 0.x follows minor and patch compatibility', () => {
  assert.equal(satisfies('0.2.3', '^0.2.3'), true);
  assert.equal(satisfies('0.2.9', '^0.2.3'), true);
  assert.equal(satisfies('0.3.0', '^0.2.3'), false);
  assert.equal(satisfies('0.0.3', '^0.0.3'), true);
  assert.equal(satisfies('0.0.4', '^0.0.3'), false);
});

test('supports tilde, comparison operators, AND and OR', () => {
  assert.equal(satisfies('1.2.9', '~1.2.3'), true);
  assert.equal(satisfies('1.3.0', '~1.2.3'), false);
  assert.equal(satisfies('1.5.0', '>=1.2.3 <2.0.0'), true);
  assert.equal(satisfies('2.0.0', '>=1.2.3 <2.0.0'), false);
  assert.equal(satisfies('2.4.0', '^1.2.3 || ^2.0.0'), true);
  assert.equal(satisfies('3.0.0', '^1.2.3 || ^2.0.0'), false);
  assert.equal(satisfies('1.2.3+build.5', '=1.2.3'), true);
  assert.equal(satisfies('1.2.3', '1.2.3'), true);
});

test('prerelease versions require a prerelease comparator with the same core', () => {
  assert.equal(satisfies('1.2.3-beta.2', '>=1.2.3-beta.1'), true);
  assert.equal(satisfies('1.2.4-beta.2', '>=1.2.3-beta.1'), false);
  assert.equal(satisfies('1.2.3-beta.2', '>=1.2.3-beta.1 <2.0.0'), true);
  assert.equal(satisfies('1.2.3-beta.2', '*'), false);
  assert.equal(satisfies('1.2.3-beta.2', '>=1.0.0'), false);
});
