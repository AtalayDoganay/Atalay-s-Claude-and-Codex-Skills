'use strict';
const test = require('node:test');
const assert = require('node:assert');
const s = require('./stats');

test('sum and mean', () => {
  assert.strictEqual(s.sum([1, 2, 3]), 6);
  assert.strictEqual(s.mean([2, 4, 6]), 4);
});
test('median of odd and even counts, numeric order', () => {
  assert.strictEqual(s.median([3, 1, 2]), 2);
  assert.strictEqual(s.median([10, 9, 2, 1]), 5.5);
  assert.strictEqual(s.median([100, 25, 3]), 25);
});
test('mode prefers the smallest value on ties', () => {
  assert.strictEqual(s.mode([1, 2, 2, 3, 3]), 2);
  assert.strictEqual(s.mode([5, 5, 1]), 5);
});
test('sample standard deviation', () => {
  assert.strictEqual(s.round(s.stddev([2, 4, 4, 4, 5, 5, 7, 9])), 2.14);
  assert.strictEqual(s.stddev([42]), 0);
});
test('nearest-rank percentile', () => {
  const v = [15, 20, 35, 40, 50];
  assert.strictEqual(s.percentile(v, 0), 15);
  assert.strictEqual(s.percentile(v, 30), 20);
  assert.strictEqual(s.percentile(v, 40), 20);
  assert.strictEqual(s.percentile(v, 50), 35);
  assert.strictEqual(s.percentile(v, 100), 50);
});
test('input validation', () => {
  assert.throws(() => s.mean([]), TypeError);
  assert.throws(() => s.median([1, 'x']), TypeError);
  assert.throws(() => s.percentile([1], 101), RangeError);
});
test('summary', () => {
  assert.deepStrictEqual(s.summary([1, 2, 2, 3, 10]), { count: 5, mean: 3.6, median: 2, mode: 2, stddev: 3.65, p90: 10 });
});
