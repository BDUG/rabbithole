'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parsePart, partition } = require('./verify-suite-partition.cjs');

test('factory policy part parser accepts one-based N/TOTAL values', () => {
  assert.deepEqual(parsePart('1/3'), { part: 1, total: 3 });
  assert.deepEqual(parsePart('3/3'), { part: 3, total: 3 });
});

test('factory policy part parser rejects malformed, unsafe and out-of-range values', () => {
  for (const value of ['', '0/3', '4/3', '1/0', '1.5/3', '9007199254740992/3', '1/9007199254740992']) {
    assert.throws(() => parsePart(value));
  }
  assert.throws(() => parsePart(null));
});

test('suite partitions cover every check once in order with balanced contiguous groups', () => {
  const checks = Array.from({ length: 17 }, (_, index) => `check-${index + 1}`);
  const groups = [1, 2, 3].map(part => partition(checks, part, 3));

  assert.deepEqual(groups.map(group => group.length), [6, 6, 5]);
  assert.deepEqual(groups.flat(), checks);
  assert.deepEqual(partition(checks, 2, 3), checks.slice(6, 12));
});

test('suite partition rejects empty lists and impossible or invalid groups', () => {
  assert.throws(() => partition([], 1, 1));
  assert.throws(() => partition(['one'], 0, 1));
  assert.throws(() => partition(['one'], 2, 1));
  assert.throws(() => partition(['one'], 1, 2));
});
