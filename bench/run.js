#!/usr/bin/env node
'use strict';
// Runs one task on a fresh copy of bench/fixture, with or without foreman,
// and writes what happened: cost per model, the main agent's tool calls,
// hook denials, spawns with their tier, and whether the fixture's tests pass.
//
//   node bench/run.js --host claude --arm foreman  --task small --model fable --effort high --out runs/x
//   node bench/run.js --host codex  --arm baseline --task small --model gpt-6.2-sol --effort xhigh --out runs/y
//
// Arms: baseline (no plugin), foreman (Claude workers only), and on Claude
// foreman-codex (the Codex worker on, Claude workers beside it).
// Codex reads CODEX_HOME from the environment: the Codex foreman arm uses a home
// with the plugin installed, and foreman-codex counts its Codex jobs from it.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { codexUsage } = require('./codex-usage');

const TASKS = {
  tiny: 'Change the page title and the h1 heading from "Counter" to "Click Counter".',
  small: 'Add a Reset button next to the -1 and +1 buttons that sets the counter back to 0. ' +
    'Add a reset() method to createCounter and a test for it. Keep `npm test` passing.',
  medium: 'Show the last 5 counter values under the counter, newest first. Add a history() method to ' +
    'createCounter that returns them (starting value included), render the list in index.html and style ' +
    'it in style.css, and add tests for history(), including the limit of 5. Keep `npm test` passing.',
  // Runs on bench/fixture-debug: four planted bugs, five failing tests.
  debug: '`npm test` is failing. Find and fix the bugs in stats.js. Do not change the tests.',
};
// A longer session: all three jobs in one request, on both fixtures together.
TASKS.combo = [TASKS.debug, TASKS.small, TASKS.medium].join('\n\n');

// The hook's deny reasons, not the skill text (whose description also says "Foreman mode:").
const DENIAL = /Foreman mode: (you are the foreman|`|this spawn|a fork|workers do|the Codex worker is off|run the Codex worker|a Codex job takes|quote the heredoc|name the tier)|Foreman hook error/;

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const { host = 'claude', arm = 'foreman', task = 'small', model, effort, out, prompt: customPrompt } = args;
if (!out || !TASKS[task]) throw new Error('usage: --host claude|codex --arm foreman|foreman-codex|baseline --task tiny|small|medium|debug|combo --model M --effort E --out DIR');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins', 'foreman');
const outDir = path.resolve(out);
const work = path.join(outDir, 'work');
fs.rmSync(outDir, { recursive: true, force: true });
if (task !== 'debug') fs.cpSync(path.join(__dirname, 'fixture'), work, { recursive: true });
if (task === 'debug' || task === 'combo') fs.cpSync(path.join(__dirname, 'fixture-debug'), work, { recursive: true });
const git = (...a) => spawnSync('git', a, { cwd: work, encoding: 'utf8' });
git('init', '-q'); git('add', '-A'); git('-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', 'commit', '-qm', 'fixture');

const prompt = customPrompt || TASKS[task];
const started = Date.now();
let r;
if (host === 'claude') {
  // The prompt goes in on stdin: on Windows `claude` is a .cmd shim that needs a shell.
  const a = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
    '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash', 'PowerShell'];
  // Full shell for a throwaway fixture copy, the same in both arms. Hook denials still beat allow rules.
  if (model) a.push('--model', model);
  if (effort) a.push('--effort', effort);
  if (arm !== 'baseline') a.push('--plugin-dir', PLUGIN);
  // The foreman arm measures Claude workers alone, as before the Codex worker existed.
  const env = { ...process.env, FOREMAN_CODEX: arm === 'foreman-codex' ? 'on' : 'off' };
  if (arm === 'foreman-codex' && !env.CODEX_HOME) throw new Error('foreman-codex needs CODEX_HOME, to count its Codex jobs');
  const win = process.platform === 'win32';
  r = spawnSync('claude', win ? a.map(x => `"${x}"`) : a, { cwd: work, env, input: prompt, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 30 * 60e3, shell: win });
} else {
  const a = ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check'];
  if (arm === 'foreman') a.push('--dangerously-bypass-hook-trust');
  if (model) a.push('-m', model);
  if (effort) a.push('-c', `model_reasoning_effort=${effort}`);
  a.push(prompt);
  r = spawnSync('codex', a, { cwd: work, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 30 * 60e3 });
}
fs.writeFileSync(path.join(outDir, 'events.jsonl'), r.stdout || '');
fs.writeFileSync(path.join(outDir, 'stderr.txt'), r.stderr || '');

const events = (r.stdout || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const summary = host === 'claude' ? summarizeClaude(events) : summarizeCodex(events);

const tests = spawnSync('npm', ['test'], { cwd: work, encoding: 'utf8', shell: process.platform === 'win32' });
const pass = /ℹ pass (\d+)/.exec(tests.stdout || '');
const fail = /ℹ fail (\d+)/.exec(tests.stdout || '');
if (arm === 'foreman-codex') summary.codexUsage = codexUsage(process.env.CODEX_HOME, work)[path.basename(outDir)] || [];
Object.assign(summary, {
  host, arm, task, model, effort, exitCode: r.status, seconds: Math.round((Date.now() - started) / 1000),
  fixtureTests: { pass: pass ? +pass[1] : null, fail: fail ? +fail[1] : null, ok: tests.status === 0 },
  diffStat: git('diff', '--stat').stdout.trim(),
  untracked: git('ls-files', '--others', '--exclude-standard').stdout.trim(),
});
fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));

function short(input) {
  const s = input.command ?? input.file_path ?? input.pattern ?? input.description ?? '';
  return String(Array.isArray(s) ? s.join(' ') : s).replace(/\s+/g, ' ').slice(0, 100);
}

function summarizeClaude(events) {
  const mainCalls = [];
  const spawns = [];
  const denials = [];
  const codexJobs = [];
  const codexReports = [];
  const ids = new Map();
  for (const e of events) {
    const content = e.message && Array.isArray(e.message.content) ? e.message.content : [];
    for (const c of content) {
      if (c.type === 'tool_use') {
        ids.set(c.id, c.name);
        if (!e.parent_tool_use_id) mainCalls.push(`${c.name}: ${short(c.input || {})}`);
        if (c.name === 'Bash' && /codex-worker\.js/.test(c.input.command || '') && !e.parent_tool_use_id) {
          codexJobs.push({ tier: (/--tier (\w+)/.exec(c.input.command) || [])[1], background: Boolean(c.input.run_in_background), timeout: c.input.timeout, brief: String(c.input.command).split('\n').slice(1, 6).join(' | ').slice(0, 300) });
        }
        if (c.name === 'Agent' || c.name === 'Task') {
          spawns.push({ by: e.parent_tool_use_id ? 'worker' : 'main', subagent_type: c.input.subagent_type, model: c.input.model, effort: c.input.effort, brief: String(c.input.prompt || '').slice(0, 300) });
        }
      }
      if (c.type === 'tool_result') {
        const stats = /-- codex [^\n"\\]+/.exec(JSON.stringify(c.content));
        if (stats) codexReports.push(stats[0]);
      }
      if (c.type === 'tool_result' && c.is_error) {
        const text = JSON.stringify(c.content);
        if (DENIAL.test(text)) denials.push(`${ids.get(c.tool_use_id)}: ${text.slice(0, 160)}`);
      }
    }
  }
  const result = events.filter(e => e.type === 'result').pop() || {};
  const byModel = {};
  for (const [m, u] of Object.entries(result.modelUsage || {})) {
    byModel[m] = { costUSD: +(u.costUSD || 0).toFixed(4), in: u.inputTokens, out: u.outputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens };
  }
  return { costUSD: +(result.total_cost_usd || 0).toFixed(4), byModel, turns: result.num_turns, mainCalls, spawns, codexJobs, codexReports, denials, finalText: String(result.result || '').slice(0, 600) };
}

function summarizeCodex(events) {
  const mainCalls = [];
  const spawns = [];
  const denials = [];
  const usage = { input: 0, cached: 0, output: 0, reasoning: 0 };
  let finalText = '';
  for (const e of events) {
    const item = e.item || {};
    if (e.type === 'item.completed' || e.type === 'item.started') {
      if (item.type === 'command_execution' && e.type === 'item.started') mainCalls.push(`shell: ${short(item)}`);
      if (item.type === 'file_change' && e.type === 'item.completed') mainCalls.push(`file_change: ${(item.changes || []).map(c => c.path).join(', ')}`);
      if (item.type === 'agent_message' && e.type === 'item.completed') finalText = String(item.text || '').slice(0, 600);
      const text = JSON.stringify(item);
      if (DENIAL.test(text) && e.type === 'item.completed') denials.push(text.slice(0, 200));
      if (/spawn_agent|collab/.test(item.type || '') || item.tool === 'spawn_agent') spawns.push(JSON.stringify(item).slice(0, 300));
    }
    if (e.type === 'turn.completed' && e.usage) {
      usage.input += e.usage.input_tokens || 0;
      usage.cached += e.usage.cached_input_tokens || 0;
      usage.output += e.usage.output_tokens || 0;
      usage.reasoning += e.usage.reasoning_output_tokens || 0;
    }
  }
  return { usage, mainCalls, spawns, denials, finalText, eventTypes: [...new Set(events.map(e => `${e.type}:${(e.item || {}).type || ''}`))] };
}
