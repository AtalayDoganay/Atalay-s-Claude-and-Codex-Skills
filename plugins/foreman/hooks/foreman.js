#!/usr/bin/env node
'use strict';
// Foreman hook: one entry for every event, on Claude Code and Codex.
// The main agent (no agent_id in the hook input) plans and inspects; workers
// (subagents, which carry agent_id) do the edits, builds and tests.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { check } = require('./shell-check');

const ROOT = path.resolve(__dirname, '..');

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'shell', 'exec_command', 'local_shell', 'unified_exec']);
const SPAWN_TOOLS = new Set(['Agent', 'Task', 'spawn_agent']);
const CODEX_TOOLS = new Set(['apply_patch', 'shell', 'exec_command', 'local_shell', 'unified_exec', 'spawn_agent']);

// Codex tells the hook which model the session runs, so the tiers can name it.
const REMINDER = {
  claude: () => 'Foreman mode: you plan, brief and inspect; workers write. Code changes, builds and tests go to ' +
    'Agent(subagent_type "foreman:worker") with a tier: quick = haiku/low, standard = sonnet/medium, ' +
    'deep = opus/high, and a Goal / Where / Rules / Done-when brief. Spawn in the foreground, wait for the report, ' +
    'then inspect with one git diff before you report done.',
  codex: (model = 'your model') => 'Foreman mode: the user asks you to delegate. You plan, brief and inspect; ' +
    `workers write. Code changes, builds and tests go to spawn_agent with a tier: quick = gpt-6-luna/low, ` +
    `standard = ${model}/low, deep = ${model}/high, fork_turns "none", and a Goal / Where / Rules / Done-when ` +
    'brief. Wait for the report, then inspect with one git diff before you report done.',
};

const USER_SWITCH = ' Only the user can pause foreman mode, by typing `foreman off`.';

const SPAWN_HINT = {
  claude: () => 'Agent(subagent_type: "foreman:worker", model: "haiku"|"sonnet"|"opus", effort: "low"|"medium"|"high", run_in_background: false, prompt: <brief>)',
  codex: (model = '<your model>') => `spawn_agent(model: "gpt-6-luna"|"${model}", reasoning_effort: "low"|"high", fork_turns: "none", message: <brief>)`,
};

// ---------- io ----------
function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8').replace(/^﻿/, '') || '{}');
  } catch (e) {
    return null;
  }
}

function out(obj) {
  fs.writeSync(1, JSON.stringify(obj)); // sync: the process exits right after
}

function context(event, text) {
  out({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
}

function deny(reason) {
  out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
}

function body(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/^---[\s\S]*?\n---\s*/, '').trim();
}

// ---------- per-session pause, set only from a user prompt ----------
function stateDir(host) {
  const dir = host === 'codex'
    ? process.env.PLUGIN_DATA || path.join(os.homedir(), '.codex', 'foreman')
    : process.env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), '.claude', 'foreman');
  return path.join(dir, 'paused');
}

function pauseFile(host, sessionId) {
  const safe = String(sessionId || 'no-session').replace(/[^\w.-]/g, '_');
  return path.join(stateDir(host), safe);
}

function isPaused(host, sessionId) {
  return fs.existsSync(pauseFile(host, sessionId));
}

function setPaused(host, sessionId, paused) {
  const file = pauseFile(host, sessionId);
  if (paused) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, new Date().toISOString());
  } else {
    fs.rmSync(file, { force: true });
  }
}

// ---------- events ----------
function onSessionStart(input, host) {
  if (isPaused(host, input.session_id)) return;
  context('SessionStart', body('skills/foreman/SKILL.md'));
}

function onUserPromptSubmit(input, host) {
  const toggle = /^\s*\/?foreman\s+(off|on|status)\s*[.!]?\s*$/i.exec(String(input.prompt || ''));
  if (toggle) {
    const cmd = toggle[1].toLowerCase();
    if (cmd !== 'status') setPaused(host, input.session_id, cmd === 'off');
    const paused = isPaused(host, input.session_id);
    context('UserPromptSubmit', paused
      ? 'The user paused foreman mode for this session. Edit files and run commands yourself until they type `foreman on`. Confirm in one line.'
      : 'Foreman mode is on for this session. Confirm in one line.\n\n' + (cmd === 'on' ? body('skills/foreman/SKILL.md') : ''));
    return;
  }
  if (isPaused(host, input.session_id)) return;
  context('UserPromptSubmit', REMINDER[host](input.model));
}

function onSubagentStart(input, host) {
  // Claude workers get their rules from agents/worker.md; Codex roles cannot ship in a plugin.
  if (host !== 'codex' || isPaused(host, input.session_id)) return;
  context('SubagentStart', body('agents/worker.md'));
}

function onPreToolUse(input, host) {
  const tool = input.tool_name || '';
  const args = input.tool_input || {};
  const inWorker = Boolean(input.agent_id);
  const hint = SPAWN_HINT[host](input.model);

  if (SPAWN_TOOLS.has(tool)) {
    if (inWorker) return deny('Foreman mode: workers do their job themselves. When it needs splitting, stop and say so in your report; the foreman decides.');
    if (isPaused(host, input.session_id)) return;
    // Codex v2 spawns (task_name / fork_turns) copy the whole history unless fork_turns is "none".
    const v2 = args.task_name !== undefined || args.fork_turns !== undefined;
    const fork = args.subagent_type === 'fork' || args.fork_context === true ||
      (host === 'codex' && v2 && args.fork_turns !== 'none');
    if (fork) return deny(`Foreman mode: a fork copies this whole conversation onto your own model. Spawn a fresh worker with a brief: ${hint}`);
    const effort = host === 'codex' ? args.reasoning_effort : args.effort;
    if (!args.model || !effort) {
      return deny(`Foreman mode: this spawn has no ${!args.model ? 'model' : 'effort'}, so it would run on your own expensive model. Name the tier: ${hint}`);
    }
    return;
  }

  if (inWorker || isPaused(host, input.session_id)) return;

  if (EDIT_TOOLS.has(tool)) {
    return deny(`Foreman mode: you are the foreman; workers write the code. Send this change, batched with any related edits, to a worker: ${hint}. Brief: Goal / Where / Rules / Done when.${USER_SWITCH}`);
  }

  if (SHELL_TOOLS.has(tool)) {
    const command = args.command ?? args.cmd ?? '';
    const shell = tool === 'PowerShell' || (host === 'codex' && process.platform === 'win32') ? 'powershell' : 'bash';
    const res = check(command, shell);
    if (!res.readOnly) {
      const shown = (Array.isArray(command) ? command.join(' ') : String(command)).slice(0, 120);
      return deny(`Foreman mode: \`${shown}\` is not read-only (${res.reason}). Writes, installs, builds and tests go to a worker; a quick worker can run a command and report its result: ${hint}.${USER_SWITCH}`);
    }
  }
}

// Codex sets both PLUGIN_DATA and CLAUDE_PLUGIN_DATA for plugin hooks, so the
// environment cannot tell the hosts apart. The input can: Codex transcripts are
// rollout-*.jsonl files, Codex sends turn_id, and its tools have their own names.
function detectHost(input) {
  if (/rollout-[^\\/]*\.jsonl$/.test(input.transcript_path || '') || input.turn_id !== undefined ||
    CODEX_TOOLS.has(input.tool_name)) return 'codex';
  if (input.transcript_path) return 'claude';
  return process.env.PLUGIN_DATA ? 'codex' : 'claude';
}

// ---------- main ----------
// hooks.json passes the event as an argument, so a garbled input still fails safe.
const input = readStdin();
const event = process.argv[2] || (input && input.hook_event_name);
const host = detectHost(input || {});

try {
  if (!input) throw new Error('unreadable hook input');
  if (event === 'SessionStart') onSessionStart(input, host);
  else if (event === 'UserPromptSubmit') onUserPromptSubmit(input, host);
  else if (event === 'PreToolUse') onPreToolUse(input, host);
  else if (event === 'SubagentStart') onSubagentStart(input, host);
} catch (e) {
  // Fail closed only where it guards: a broken gate must not let the foreman write.
  if (event === 'PreToolUse') deny(`Foreman hook error: ${e.message}. Delegate this step to a worker.`);
}
