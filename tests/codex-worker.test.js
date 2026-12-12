'use strict';
// The Codex worker script, run against a fake Codex CLI.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'plugins', 'foreman', 'scripts', 'codex-worker.js');
const FAKE = path.join(__dirname, 'fixtures', 'fake-codex.js');
const BRIEF = 'Goal: add reset()\nWhere: counter.js\nRules: keep the API\nDone when: npm test passes';

function work(args, { brief = BRIEF, mode = 'ok', bin = FAKE } = {}) {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-worker-')), 'call.json');
  const env = { ...process.env, FOREMAN_CODEX_BIN: bin, FAKE_CODEX_LOG: log, FAKE_CODEX_MODE: mode };
  delete env.FOREMAN_WORKER;
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { input: brief, env, encoding: 'utf8', timeout: 30e3 });
  const call = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null;
  return { status: r.status, out: r.stdout, call };
}

test('quick tier: cheapest model, low effort, sandboxed, brief and worker rules on stdin', () => {
  const { status, out, call } = work(['--tier', 'quick']);
  assert.strictEqual(status, 0, out);
  const args = call.args.join(' ');
  assert.match(args, /^exec --json --sandbox workspace-write /);
  assert.match(args, /-m gpt-6-luna/);
  assert.match(args, /model_reasoning_effort="low"/);
  assert.strictEqual(call.args[call.args.length - 1], '-', 'prompt read from stdin');
  assert.match(call.stdin, /Done when: npm test passes/);
  assert.match(call.stdin, /Changed:/, 'worker report format included');
  assert.strictEqual(call.worker, '1', 'a foreman hook inside Codex knows it is the worker');
});

test('report: only the final message and one usage line come back', () => {
  const { out } = work(['--tier', 'quick']);
  assert.match(out, /^Changed: counter\.js\nChecked: npm test, 7 pass\nSkipped: nothing\nRisk: none\n-- codex gpt-6-luna\/low, \d+s, 21\.0k in \(15\.0k cached\), 640 out\n$/);
  assert.doesNotMatch(out, /command_execution|thread\.started/);
});

test('standard and deep use the Codex default model; flags override the tier', () => {
  assert.doesNotMatch(work(['--tier', 'standard']).call.args.join(' '), / -m /);
  assert.match(work(['--tier', 'deep']).call.args.join(' '), /model_reasoning_effort="high"/);
  const o = work(['--tier', 'quick', '--model', 'gpt-6.2-sol', '--effort', 'medium']).call.args.join(' ');
  assert.match(o, /-m gpt-6\.2-sol/);
  assert.match(o, /model_reasoning_effort="medium"/);
});

test('bad input fails fast with a fix, before Codex starts', () => {
  for (const [args, opts, re] of [
    [['--tier', 'huge'], {}, /--tier must be quick, standard or deep/],
    [['--tier', 'quick', '--sandbox', 'danger-full-access'], {}, /unknown or empty option --sandbox/],
    [['--tier', 'quick'], { brief: '' }, /no brief on stdin/],
  ]) {
    const r = work(args, opts);
    assert.strictEqual(r.status, 1);
    assert.match(r.out, re);
    assert.strictEqual(r.call, null, 'codex never ran');
  }
});

test('a Codex error comes back as a short failure report', () => {
  const r = work(['--tier', 'quick'], { mode: 'fail' });
  assert.strictEqual(r.status, 1);
  assert.match(r.out, /^Codex worker failed before reporting:\nmodel gpt-6-luna is not available/);
});

test('a missing Codex CLI is reported, not thrown', () => {
  const r = work(['--tier', 'quick'], { bin: path.join(os.tmpdir(), 'no-such-codex.exe') });
  assert.strictEqual(r.status, 1);
  assert.match(r.out, /Codex worker failed: could not start/);
});

test('a hung Codex run is stopped at the deadline', () => {
  const started = Date.now();
  const r = work(['--tier', 'quick', '--minutes', '0.05'], { mode: 'hang' });
  assert.strictEqual(r.status, 1);
  assert.match(r.out, /stopped after 0\.05 min/);
  assert.ok(Date.now() - started < 20e3);
});
