'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createCounter } = require('./counter');

test('increments and decrements', () => {
  const c = createCounter(5);
  assert.strictEqual(c.increment(), 6);
  assert.strictEqual(c.decrement(), 5);
});
