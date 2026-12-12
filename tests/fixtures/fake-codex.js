#!/usr/bin/env node
'use strict';
// Stands in for the Codex CLI: records how it was called, then answers like
// `codex exec --json`. FAKE_CODEX_MODE picks the answer: ok, fail, hang.
const fs = require('fs');

const stdin = fs.readFileSync(0, 'utf8');
if (process.env.FAKE_CODEX_LOG) {
  fs.writeFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({
    args: process.argv.slice(2), stdin, worker: process.env.FOREMAN_WORKER || null,
  }));
}
const emit = e => process.stdout.write(JSON.stringify(e) + '\n');
const mode = process.env.FAKE_CODEX_MODE || 'ok';
emit({ type: 'thread.started', thread_id: 't1' });
emit({ type: 'turn.started' });
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'fail') {
  emit({ type: 'error', message: 'model gpt-6-luna is not available on your plan' });
  emit({ type: 'turn.failed', error: { message: 'model gpt-6-luna is not available on your plan' } });
  process.exit(1);
} else {
  emit({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'npm test' } });
  emit({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'Changed: counter.js\nChecked: npm test, 7 pass\nSkipped: nothing\nRisk: none' } });
  emit({ type: 'turn.completed', usage: { input_tokens: 21000, cached_input_tokens: 15000, output_tokens: 640 } });
}
