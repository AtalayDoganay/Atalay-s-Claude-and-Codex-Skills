'use strict';

function createCounter(start = 0) {
  let value = start;
  return {
    get value() { return value; },
    increment() { value += 1; return value; },
    decrement() { value -= 1; return value; },
  };
}

if (typeof document !== 'undefined') {
  const counter = createCounter();
  const show = () => { document.getElementById('count').textContent = counter.value; };
  document.getElementById('inc').addEventListener('click', () => { counter.increment(); show(); });
  document.getElementById('dec').addEventListener('click', () => { counter.decrement(); show(); });
  show();
}

if (typeof module !== 'undefined') module.exports = { createCounter };
