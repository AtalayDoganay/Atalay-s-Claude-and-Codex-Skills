#!/usr/bin/env node
'use strict';
// Runs one foreman job on the Codex CLI, so the work spends the user's Codex
// plan instead of Claude's. The brief comes in on stdin; only Codex's final
// report and one usage line go out, so the foreman reads a few lines, not a log.
//
//   node codex-worker.js --tier quick|standard|deep [--model M] [--effort E] [--minutes N] <<'BRIEF'
//   Goal: ...
//   BRIEF

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { findCodex } = require('./find-codex');

// The same tiers as a Codex foreman's own spawns. No model = the user's Codex default.
const TIERS = {
  quick: { model: 'gpt-6-luna', effort: 'low' },
  standard: { model: null, effort: 'low' },
  deep: { model: null, effort: 'high' },
};

function fail(msg) {
  process.stdout.write(`Codex worker failed: ${msg}\n`);
  process.exit(1);
}

const opts = {};
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i].replace(/^--/, '');
  if (!['tier', 'model', 'effort', 'minutes'].includes(key) || process.argv[i + 1] === undefined) {
    fail(`unknown or empty option ${process.argv[i]}. Use --tier quick|standard|deep [--model M] [--effort E] [--minutes N].`);
  }
  opts[key] = process.argv[i + 1];
}
const tier = TIERS[opts.tier];
if (!tier) fail('--tier must be quick, standard or deep.');
const model = opts.model || tier.model;
const effort = opts.effort || tier.effort;
const minutes = Math.min(Math.max(Number(opts.minutes) || 9, 0.05), 60);

let brief = '';
try { brief = fs.readFileSync(0, 'utf8').trim(); } catch { /* no stdin */ }
if (!brief) fail("no brief on stdin. Pass it as a heredoc: <<'BRIEF' ... BRIEF");

const rules = fs.readFileSync(path.join(__dirname, '..', 'agents', 'worker.md'), 'utf8')
  .replace(/^---[\s\S]*?\n---\s*/, '').trim();
// Seen on codex-cli 0.173: the Windows sandbox stops a test runner's child processes.
const windows = process.platform === 'win32'
  ? '\n- This is Windows: the Codex sandbox stops test runners from starting child processes (`spawn EPERM`). ' +
    'That is the sandbox, not the code. Run the same tests in one process instead (Node: `node --test --test-isolation=none`) ' +
    'and quote that result under Checked, noting that the sandbox blocked the usual runner.'
  : '';
// Repeated after the brief: small models act on what they read last.
const scope = 'Change only what this brief asks for. Anything else you notice, even a real bug, goes under Risk: and the code stays as it is.';
const prompt = `${rules}${windows}\n\n# Your brief\n\n${brief}\n\n${scope}\n`;

const args = ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check',
  '-c', `model_reasoning_effort="${effort}"`];
if (model) args.push('-m', model);
args.push('-');

// FOREMAN_WORKER tells a foreman hook installed in Codex that this run is the worker.
const env = { ...process.env, FOREMAN_WORKER: '1' };
const bin = findCodex();
if (!bin) fail('the Codex CLI is not on PATH. Install it (https://github.com/openai/codex) or use a Claude worker.');
const started = Date.now();

// npm installs codex as a .cmd shim on Windows, which only a shell can start.
const child = /\.js$/i.test(bin) ? spawn(process.execPath, [bin, ...args], { env })
  : /\.(cmd|bat)$/i.test(bin) ? spawn(`"${bin}"`, args.map(a => `"${a}"`), { env, shell: true })
  : spawn(bin, args, { env });

let stdout = '';
let stderr = '';
let timedOut = false;
child.stdout.on('data', d => { stdout += d; });
child.stderr.on('data', d => { stderr += d; });
child.stdin.on('error', () => {});
child.stdin.end(prompt);
child.on('error', err => fail(`could not start \`${bin}\` (${err.code || err.message}).`));

const timer = setTimeout(() => {
  timedOut = true;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else child.kill('SIGKILL');
}, minutes * 60e3);

child.on('close', code => {
  clearTimeout(timer);
  report(stdout, stderr, code, timedOut);
});

function report(stdout, stderr, code, timedOut) {
  let text = '';
  const errors = [];
  const usage = { input: 0, cached: 0, output: 0 };
  for (const line of stdout.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const item = e.item || {};
    if (e.type === 'item.completed' && item.type === 'agent_message') text = String(item.text || '').trim();
    if (e.type === 'turn.completed' && e.usage) {
      usage.input += e.usage.input_tokens || 0;
      usage.cached += e.usage.cached_input_tokens || 0;
      usage.output += e.usage.output_tokens || 0;
    }
    if (e.type === 'error' || e.type === 'turn.failed') errors.push((e.error && e.error.message) || e.message || line);
  }
  const k = n => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const secs = Math.round((Date.now() - started) / 1000);
  const stats = `codex ${model || 'default model'}/${effort}, ${secs}s, ${k(usage.input)} in (${k(usage.cached)} cached), ${k(usage.output)} out`;

  if (timedOut) {
    process.stdout.write(`Codex worker stopped after ${minutes} min with no final report. Check \`git status\` for partial changes.\n${text}\n-- ${stats}\n`);
    process.exit(1);
  }
  if (!text) {
    const tail = (errors.join('\n') || stderr.trim().split('\n').slice(-15).join('\n') || `exit code ${code}`).slice(0, 1500);
    process.stdout.write(`Codex worker failed before reporting:\n${tail}\n-- ${stats}\n`);
    process.exit(1);
  }
  process.stdout.write(`${text}\n-- ${stats}\n`);
  process.exit(code === 0 ? 0 : 1);
}
