'use strict';
// Small statistics helpers used by the report page.

function assertNumbers(values) {
  if (!Array.isArray(values) || values.length === 0) throw new TypeError('expected a non-empty array');
  for (const v of values) if (typeof v !== 'number' || Number.isNaN(v)) throw new TypeError(`not a number: ${v}`);
}

function sum(values) {
  assertNumbers(values);
  return values.reduce((a, b) => a + b, 0);
}

function mean(values) {
  return sum(values) / values.length;
}

function median(values) {
  assertNumbers(values);
  const sorted = values.slice().sort();
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Most frequent value; ties go to the smallest value.
function mode(values) {
  assertNumbers(values);
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  let best = null;
  let bestCount = 0;
  for (const [v, c] of counts) {
    if (c >= bestCount) { best = v; bestCount = c; }
  }
  return best;
}

// Sample standard deviation (n - 1).
function stddev(values) {
  assertNumbers(values);
  if (values.length < 2) return 0;
  const m = mean(values);
  const squares = values.map(v => (v - m) ** 2);
  return Math.sqrt(sum(squares) / values.length);
}

// Nearest-rank percentile, p in [0, 100].
function percentile(values, p) {
  assertNumbers(values);
  if (p < 0 || p > 100) throw new RangeError('p must be between 0 and 100');
  const sorted = values.slice().sort((a, b) => a - b);
  if (p === 0) return sorted[0];
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[rank];
}

function round(value, digits = 2) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function summary(values) {
  return {
    count: values.length,
    mean: round(mean(values)),
    median: median(values),
    mode: mode(values),
    stddev: round(stddev(values)),
    p90: percentile(values, 90),
  };
}

module.exports = { sum, mean, median, mode, stddev, percentile, round, summary };
