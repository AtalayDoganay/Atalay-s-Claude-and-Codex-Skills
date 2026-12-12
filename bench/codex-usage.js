#!/usr/bin/env node
'use strict';
// `codex exec --json` reports only the main thread's tokens. Every thread
// (main and each spawned worker) writes its own rollout file under
// $CODEX_HOME/sessions, so this sums them per run folder, per model and effort.
//
//   node bench/codex-usage.js <CODEX_HOME> [<run work dir substring>]

const fs = require('fs');
const path = require('path');

function codexUsage(home, filter = '') {
const files = [];
(function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/^rollout-.*\.jsonl$/.test(e.name)) files.push(p);
  }
})(path.join(home, 'sessions'));

const runs = {};
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } });
  const meta = (lines.find(l => l.type === 'session_meta') || {}).payload || {};
  if (!String(meta.cwd || '').includes(filter)) continue;
  const turn = (lines.find(l => l.type === 'turn_context') || {}).payload || {};
  const tc = lines.filter(l => (l.payload || {}).type === 'token_count').pop();
  const u = (tc && tc.payload.info && tc.payload.info.total_token_usage) || {};
  const run = path.basename(path.dirname(meta.cwd || ''));
  (runs[run] = runs[run] || []).push({
    thread: meta.source === 'exec' || meta.thread_source === 'user' ? 'main' : 'worker',
    model: turn.model, effort: turn.effort || turn.reasoning_effort,
    input: u.input_tokens || 0, cached: u.cached_input_tokens || 0,
    output: u.output_tokens || 0, reasoning: u.reasoning_output_tokens || 0,
  });
}
return runs;
}

module.exports = { codexUsage };
if (require.main === module) {
  const [home, filter] = process.argv.slice(2);
  console.log(JSON.stringify(codexUsage(home, filter), null, 2));
}
