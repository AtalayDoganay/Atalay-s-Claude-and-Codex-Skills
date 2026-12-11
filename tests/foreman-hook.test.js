'use strict';
// Feeds the hook the JSON that Claude Code and Codex send, and checks its answer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PLUGIN = path.join(__dirname, '..', 'plugins', 'foreman');
const HOOK = path.join(PLUGIN, 'hooks', 'foreman.js');
const HOOKS_JSON = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));

function run(event, input, host = 'claude') {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-'));
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN };
  delete env.PLUGIN_DATA; delete env.CLAUDE_PLUGIN_DATA;
  // Codex sets both variables (seen live on codex-cli 0.173); Claude Code sets only its own.
  env.CLAUDE_PLUGIN_DATA = data;
  if (host === 'codex') env.PLUGIN_DATA = data;
  const transcript_path = host === 'codex'
    ? 'C:\\Users\\u\\.codex\\sessions\\2026\\12\\11\\rollout-2026-12-11T15-13-04-abc.jsonl'
    : 'C:\\Users\\u\\.claude\\projects\\p\\abc.jsonl';
  return runIn(env, event, typeof input === 'string' ? input : { transcript_path, ...input });
}

function runIn(env, event, input) {
  const r = spawnSync(process.execPath, [HOOK, event], {
    input: typeof input === 'string' ? input : JSON.stringify({ session_id: 's1', hook_event_name: event, ...input }),
    env, encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

const denied = o => o && o.permissionDecision === 'deny';

// --- Claude Code ---
test('claude: main agent Edit is denied, with the spawn recipe', () => {
  const o = run('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'a.js' } });
  assert.ok(denied(o));
  assert.match(o.permissionDecisionReason, /foreman:worker/);
});
test('claude: worker Edit passes untouched', () => {
  assert.strictEqual(run('PreToolUse', { tool_name: 'Edit', agent_id: 'w1', agent_type: 'foreman:worker', tool_input: {} }), null);
});
test('claude: --agent main session (agent_type, no agent_id) is still the foreman', () => {
  assert.ok(denied(run('PreToolUse', { tool_name: 'Write', agent_type: 'my-agent', tool_input: {} })));
});
test('claude: read-only Bash passes, writing Bash is denied', () => {
  assert.strictEqual(run('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git status && git diff | head' } }), null);
  assert.ok(denied(run('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } })));
  assert.ok(denied(run('PreToolUse', { tool_name: 'PowerShell', tool_input: { command: 'Set-Content x 1' } })));
});
test('claude: spawn needs model and effort; forks are refused', () => {
  assert.ok(denied(run('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'Explore', prompt: 'x' } })));
  assert.ok(denied(run('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'foreman:worker', model: 'haiku', prompt: 'x' } })));
  assert.ok(denied(run('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'fork', model: 'haiku', effort: 'low', prompt: 'x' } })));
  assert.strictEqual(run('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'foreman:worker', model: 'haiku', effort: 'low', prompt: 'x' } }), null);
});
test('claude: a worker cannot spawn more workers', () => {
  assert.ok(denied(run('PreToolUse', { tool_name: 'Agent', agent_id: 'w1', tool_input: { model: 'haiku', effort: 'low' } })));
});
test('claude: other tools are ignored', () => {
  assert.strictEqual(run('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'a' } }), null);
});
test('claude: SessionStart injects the skill body without frontmatter', () => {
  const o = run('SessionStart', { source: 'startup' });
  assert.match(o.additionalContext, /^# Foreman/);
  assert.doesNotMatch(o.additionalContext, /^name: foreman/m);
});
test('claude: every prompt gets the short reminder', () => {
  const o = run('UserPromptSubmit', { prompt: 'add a button' });
  assert.match(o.additionalContext, /haiku\/low/);
  assert.ok(o.additionalContext.length < 600, 'reminder stays short: it is paid on every message');
});
test('claude: SubagentStart adds nothing (worker.md carries the rules)', () => {
  assert.strictEqual(run('SubagentStart', { agent_id: 'w1', agent_type: 'foreman:worker' }), null);
});

// --- pause / resume, only from the user's own prompt ---
test('foreman off / on toggles the gate for this session only', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-'));
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN, CLAUDE_PLUGIN_DATA: data };
  delete env.PLUGIN_DATA;
  const edit = { tool_name: 'Edit', tool_input: {} };
  assert.match(runIn(env, 'UserPromptSubmit', { prompt: 'foreman off' }).additionalContext, /paused/);
  assert.strictEqual(runIn(env, 'PreToolUse', edit), null);
  assert.strictEqual(runIn(env, 'UserPromptSubmit', { prompt: 'fix it' }), null, 'no reminder while paused');
  assert.ok(denied(runIn(env, 'PreToolUse', { ...edit, session_id: 'other' })), 'other sessions stay gated');
  assert.match(runIn(env, 'UserPromptSubmit', { prompt: '/foreman on' }).additionalContext, /on for this session/);
  assert.ok(denied(runIn(env, 'PreToolUse', edit)));
  assert.match(runIn(env, 'UserPromptSubmit', { prompt: 'Foreman status' }).additionalContext, /on for this session/);
});
test('a prompt that merely mentions foreman off does not toggle', () => {
  const o = run('UserPromptSubmit', { prompt: 'please turn foreman off and edit app.js' });
  assert.match(o.additionalContext, /Foreman mode:/);
});

// --- Codex ---
test('codex: main apply_patch is denied with the spawn_agent recipe', () => {
  const o = run('PreToolUse', { tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch' } }, 'codex');
  assert.ok(denied(o));
  assert.match(o.permissionDecisionReason, /spawn_agent/);
});
test('codex: shell in argv form is checked', () => {
  assert.strictEqual(run('PreToolUse', { tool_name: 'shell', tool_input: { command: ['bash', '-lc', 'git log -5'] } }, 'codex'), null);
  assert.ok(denied(run('PreToolUse', { tool_name: 'exec_command', tool_input: { cmd: 'apply_patch <<EOF\nx\nEOF' } }, 'codex')));
});
test('codex: spawn_agent needs model and reasoning_effort, no forked context', () => {
  const base = { agent_type: 'worker', message: 'x' };
  assert.ok(denied(run('PreToolUse', { tool_name: 'spawn_agent', tool_input: base }, 'codex')));
  assert.ok(denied(run('PreToolUse', { tool_name: 'spawn_agent', tool_input: { ...base, model: 'gpt-6-luna', reasoning_effort: 'low', fork_context: true } }, 'codex')));
  assert.ok(denied(run('PreToolUse', { tool_name: 'spawn_agent', tool_input: { ...base, model: 'gpt-6-luna', reasoning_effort: 'low', fork_turns: 'all' } }, 'codex')));
  assert.strictEqual(run('PreToolUse', { tool_name: 'spawn_agent', tool_input: { ...base, model: 'gpt-6-luna', reasoning_effort: 'low' } }, 'codex'), null);
});
test('codex: SubagentStart hands the worker its rules', () => {
  assert.match(run('SubagentStart', { agent_id: 'w1', agent_type: 'worker' }, 'codex').additionalContext, /Changed/);
});
test('codex: reminder authorizes delegation and names the session model', () => {
  const o = run('UserPromptSubmit', { prompt: 'x', turn_id: 't1', model: 'gpt-6.2-sol' }, 'codex');
  assert.match(o.additionalContext, /asks you to delegate/);
  assert.match(o.additionalContext, /standard = gpt-6\.2-sol\/low/);
});
test('host detection: Codex env with a Claude transcript stays Claude, and the reverse', () => {
  assert.match(run('UserPromptSubmit', { prompt: 'x' }, 'claude').additionalContext, /foreman:worker/);
  assert.match(run('UserPromptSubmit', { prompt: 'x' }, 'codex').additionalContext, /spawn_agent/);
});
test('codex v2 spawn: no fork_turns means a full fork, so it is refused', () => {
  const base = { task_name: 'reset', message: 'x', model: 'gpt-6-luna', reasoning_effort: 'low' };
  assert.ok(denied(run('PreToolUse', { tool_name: 'spawn_agent', tool_input: base }, 'codex')));
  assert.ok(denied(run('PreToolUse', { tool_name: 'spawn_agent', tool_input: { ...base, fork_turns: 'all' } }, 'codex')));
  assert.strictEqual(run('PreToolUse', { tool_name: 'spawn_agent', tool_input: { ...base, fork_turns: 'none' } }, 'codex'), null);
});

// --- failure modes ---
test('garbled input on PreToolUse fails closed', () => {
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN };
  assert.ok(denied(runIn(env, 'PreToolUse', 'not json')));
});
test('garbled input elsewhere stays silent', () => {
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN };
  assert.strictEqual(runIn(env, 'UserPromptSubmit', 'not json'), null);
});
test('a UTF-8 BOM in the input is tolerated (Windows)', () => {
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN };
  const o = runIn(env, 'PreToolUse', '﻿' + JSON.stringify({ session_id: 's', tool_name: 'Edit', tool_input: {} }));
  assert.ok(denied(o));
});

// --- the real command line from hooks.json, run through a shell ---
test('hooks.json command runs through the shell with a Windows-style plugin root', () => {
  const cmd = HOOKS_JSON.hooks.PreToolUse[0].hooks[0].command;
  const r = spawnSync(cmd, {
    shell: true, encoding: 'utf8',
    input: JSON.stringify({ session_id: 's', tool_name: 'Write', tool_input: {} }),
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN, CLAUDE_PLUGIN_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'foreman-')) },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(denied(JSON.parse(r.stdout).hookSpecificOutput));
});
test('hooks.json PreToolUse matcher covers every tool the gate handles', () => {
  const re = new RegExp(HOOKS_JSON.hooks.PreToolUse[0].matcher);
  for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'Bash', 'PowerShell', 'shell', 'exec_command', 'Agent', 'Task', 'spawn_agent']) assert.ok(re.test(t), t);
  for (const t of ['Read', 'Grep', 'mcp__x__shell_run']) assert.ok(!re.test(t), t);
});
