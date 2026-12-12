#!/usr/bin/env node
'use strict';
// Foreman hook: one entry for every event, on Claude Code and Codex.
// The main agent (no agent_id in the hook input) plans and inspects; workers
// (subagents, which carry agent_id) do the edits, builds and tests. On Claude
// Code a worker can also be a Codex run (scripts/codex-worker.js), which spends
// the user's Codex plan instead of Claude's.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { check, lex, base, segmentIsRead } = require('./shell-check');
const { findCodex } = require('../scripts/find-codex');

const ROOT = path.resolve(__dirname, '..');
const CODEX_WORKER = path.join(ROOT, 'scripts', 'codex-worker.js');
// Forward slashes: bash keeps them inside double quotes, and node accepts them on Windows.
const CODEX_CMD = `node "${CODEX_WORKER.split(path.sep).join('/')}" --tier quick|standard|deep <<'BRIEF'`;
// The codex-worker.js run sets this, so a foreman hook installed in Codex knows it is the worker.
const WORKER_ENV = process.env.FOREMAN_WORKER === '1';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'shell', 'exec_command', 'local_shell', 'unified_exec']);
const SPAWN_TOOLS = new Set(['Agent', 'Task', 'spawn_agent']);
const CODEX_TOOLS = new Set(['apply_patch', 'shell', 'exec_command', 'local_shell', 'unified_exec', 'spawn_agent']);

// Codex tells the hook which model the session runs, so the tiers can name it.
const REMINDER = {
  claude: (model, codex) => codex
    ? 'Foreman mode: you plan, brief and inspect; workers write. Code changes, builds and tests go to a worker ' +
      'with a tier (quick, standard, deep) and a Goal / Where / Rules / Done-when brief. First choice, the Codex ' +
      `worker (it spends the Codex plan, not Claude's): Bash, timeout 600000, \`${CODEX_CMD}\`, the brief, BRIEF. ` +
      'For a job beside it, or when Codex fails: Agent(subagent_type "foreman:worker"), quick = haiku/low, ' +
      'standard = sonnet/medium, deep = opus/high. Wait for the report, then inspect with one git diff before you report done.'
    : 'Foreman mode: you plan, brief and inspect; workers write. Code changes, builds and tests go to ' +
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
  claude: (model, codex) => (codex ? `the Codex worker (Bash, timeout 600000: ${CODEX_CMD} <brief> BRIEF) or ` : '') + 'Agent(subagent_type: "foreman:worker", model: "haiku"|"sonnet"|"opus", effort: "low"|"medium"|"high", run_in_background: false, prompt: <brief>)',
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

// ---------- per-session switches, set only from a user prompt ----------
// kind "paused": foreman mode off. kinds "codex-on" / "codex-off": the user's Codex worker choice.
function flagFile(host, sessionId, kind) {
  const dir = host === 'codex'
    ? process.env.PLUGIN_DATA || path.join(os.homedir(), '.codex', 'foreman')
    : process.env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), '.claude', 'foreman');
  const safe = String(sessionId || 'no-session').replace(/[^\w.-]/g, '_');
  return path.join(dir, kind, safe);
}

function isPaused(host, sessionId, kind = 'paused') {
  return fs.existsSync(flagFile(host, sessionId, kind));
}

function setPaused(host, sessionId, paused, kind = 'paused') {
  const file = flagFile(host, sessionId, kind);
  if (paused) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, new Date().toISOString());
  } else {
    fs.rmSync(file, { force: true });
  }
}

// ---------- the Codex worker (Claude Code only) ----------
// Off unless the user asks: a Claude session spends only Claude usage until
// they type `foreman codex on`, ask for Claude and Codex together, or set
// FOREMAN_CODEX=on for every session.
const DEFAULT_OFF = 'off by default';
const TOGETHER = /\b(claude\s*(and|&|\+)\s*codex|codex\s*(and|&|\+)\s*claude)\s+together\b/i;

function setCodex(host, sessionId, on) {
  setPaused(host, sessionId, on, 'codex-on');
  setPaused(host, sessionId, !on, 'codex-off');
}

// Why the Codex worker is off for this session, or '' when it is on.
function codexOff(host, sessionId) {
  if (host !== 'claude') return 'it is for Claude Code sessions';
  if (isPaused(host, sessionId, 'codex-off')) return 'the user turned it off';
  if (!isPaused(host, sessionId, 'codex-on') && !/^(on|1|true)$/i.test(process.env.FOREMAN_CODEX || '')) return DEFAULT_OFF;
  if (!findCodex()) return 'the Codex CLI is not on PATH';
  return '';
}

// Nothing at all while it is simply off by default: Codex stays out of the session.
function codexNote(host, sessionId) {
  const off = codexOff(host, sessionId);
  if (host !== 'claude' || off === DEFAULT_OFF) return '';
  return off
    ? `\n\nCodex worker: off (${off}). Send every job to a Claude worker.`
    : `\n\nCodex worker: on. Run it with the Bash tool, timeout 600000:\n${CODEX_CMD}\n<the brief>\nBRIEF`;
}

function samePath(a, b) {
  const norm = p => {
    let s = String(p || '').replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/');
    if (process.platform === 'win32') s = s.toLowerCase();
    return path.posix.normalize(s);
  };
  return norm(a) === norm(b);
}

// A shell command that runs codex-worker.js: '' when it is a well-formed job,
// otherwise what to fix. The brief rides in a quoted heredoc, which runs nothing.
// Read-only commands may share the call (a `git diff` after the job saves a turn).
function codexJobProblem(command, tool) {
  const example = `${CODEX_CMD}\n<the brief>\nBRIEF`;
  if (tool !== 'Bash') return `run the Codex worker with the Bash tool: ${example}`;
  const text = Array.isArray(command) ? command.join(' ') : String(command);
  // An unquoted heredoc expands $(...) in its body: only a quoted one passes the brief as plain text.
  if (/<<-?[ \t]*[^'"\\\s<]/.test(text.replace(/<<</g, ''))) {
    return `quote the heredoc delimiter, <<'BRIEF', so nothing in the brief runs: ${example}`;
  }
  const { segments, write } = lex(text, 'bash');
  const jobs = segments.filter(w => w.some(x => /codex-worker\.js/.test(x)));
  const job = jobs.length === 1 && !write ? jobs[0] : null;
  if (!job || base(job[0]) !== 'node' || !samePath(job[1], CODEX_WORKER)) {
    return `run one Codex job per call, no redirects, with the brief as a heredoc: ${example}`;
  }
  const other = segments.find(w => w !== job && !segmentIsRead(w, 'bash'));
  if (other) return `only read-only commands may share the call with a Codex job, and \`${other[0]}\` is not one. Send it to a worker: ${example}`;
  const flags = job.slice(2);
  for (let k = 0; k < flags.length; k += 2) {
    if (!/^--(tier|model|effort|minutes)$/.test(flags[k]) || !/^[\w.-]+$/.test(flags[k + 1] || '')) {
      return `\`${flags[k]}\` is not a Codex worker option (--tier, --model, --effort, --minutes): ${example}`;
    }
  }
  if (!/--tier (quick|standard|deep)\b/.test(flags.join(' '))) return `name the tier: ${example}`;
  return '';
}

// ---------- events ----------
function onSessionStart(input, host) {
  if (isPaused(host, input.session_id)) return;
  context('SessionStart', body('skills/foreman/SKILL.md') + codexNote(host, input.session_id));
}

function onUserPromptSubmit(input, host) {
  const toggle = /^\s*\/?foreman\s+(codex\s+)?(off|on|status)\s*[.!]?\s*$/i.exec(String(input.prompt || ''));
  if (toggle && toggle[1]) {
    const cmd = toggle[2].toLowerCase();
    if (cmd !== 'status') setCodex(host, input.session_id, cmd === 'on');
    const off = codexOff(host, input.session_id);
    context('UserPromptSubmit', (off ? `The Codex worker is off for this session (${off}). Send jobs to Claude workers.`
      : `The Codex worker is on for this session. Run it with the Bash tool, timeout 600000:\n${CODEX_CMD}\n<the brief>\nBRIEF`) +
      ' Tell the user in one line.');
    return;
  }
  if (toggle) {
    const cmd = toggle[2].toLowerCase();
    if (cmd !== 'status') setPaused(host, input.session_id, cmd === 'off');
    const paused = isPaused(host, input.session_id);
    context('UserPromptSubmit', paused
      ? 'The user paused foreman mode for this session. Edit files and run commands yourself until they type `foreman on`. Confirm in one line.'
      : 'Foreman mode is on for this session. Confirm in one line.\n\n' + (cmd === 'on' ? body('skills/foreman/SKILL.md') + codexNote(host, input.session_id) : ''));
    return;
  }
  if (isPaused(host, input.session_id)) return;
  // "Use Claude and Codex together" anywhere in the user's message turns the Codex worker on.
  let asked = '';
  if (host === 'claude' && TOGETHER.test(String(input.prompt || '')) && !isPaused(host, input.session_id, 'codex-on')) {
    setCodex(host, input.session_id, true);
    const off = codexOff(host, input.session_id);
    asked = off ? `The user asked for Claude and Codex together, but the Codex worker cannot run (${off}): tell them, and use Claude workers.\n\n`
      : `The user asked for Claude and Codex together: the Codex worker is on for this session.${codexNote(host, input.session_id)}\n\n`;
  }
  context('UserPromptSubmit', asked + REMINDER[host](input.model, !codexOff(host, input.session_id)));
}

function onSubagentStart(input, host) {
  // Claude workers get their rules from agents/worker.md; Codex roles cannot ship in a plugin.
  if (host !== 'codex' || isPaused(host, input.session_id)) return;
  context('SubagentStart', body('agents/worker.md'));
}

function onPreToolUse(input, host) {
  const tool = input.tool_name || '';
  const args = input.tool_input || {};
  const inWorker = Boolean(input.agent_id) || WORKER_ENV;
  const codex = !codexOff(host, input.session_id);
  const hint = SPAWN_HINT[host](input.model, codex);
  const command = args.command ?? args.cmd ?? '';
  const runsCodexWorker = SHELL_TOOLS.has(tool) && /codex-worker\.js/.test(JSON.stringify(command));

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

  if (inWorker) {
    if (runsCodexWorker && !check(command).readOnly) return deny('Foreman mode: workers do their job themselves. When it needs splitting, stop and say so in your report; the foreman decides.');
    return;
  }
  if (isPaused(host, input.session_id)) return;

  if (EDIT_TOOLS.has(tool)) {
    return deny(`Foreman mode: you are the foreman; workers write the code. Send this change, batched with any related edits, to a worker: ${hint}. Brief: Goal / Where / Rules / Done when.${USER_SWITCH}`);
  }

  if (SHELL_TOOLS.has(tool)) {
    const shell = tool === 'PowerShell' || (host === 'codex' && process.platform === 'win32') ? 'powershell' : 'bash';
    const res = check(command, shell);
    if (!res.readOnly && runsCodexWorker && host === 'claude') {
      // Delegation, not foreman labour: allowed in one exact shape.
      if (!codex) return deny(`Foreman mode: the Codex worker is off (${codexOff(host, input.session_id)}). Send the job to a Claude worker: ${SPAWN_HINT.claude()}`);
      const problem = codexJobProblem(command, tool);
      if (problem) return deny(`Foreman mode: ${problem}`);
      if (args.run_in_background !== true && !(Number(args.timeout) >= 300000)) {
        return deny('Foreman mode: a Codex job takes minutes and the Bash default timeout is 2. Send the same command with timeout: 600000, or with run_in_background: true when Claude workers run beside it.');
      }
      return;
    }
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
  if (WORKER_ENV && event !== 'PreToolUse') { /* a Codex worker run: the brief is its context */ }
  else if (event === 'SessionStart') onSessionStart(input, host);
  else if (event === 'UserPromptSubmit') onUserPromptSubmit(input, host);
  else if (event === 'PreToolUse') onPreToolUse(input, host);
  else if (event === 'SubagentStart') onSubagentStart(input, host);
} catch (e) {
  // Fail closed only where it guards: a broken gate must not let the foreman write.
  if (event === 'PreToolUse') deny(`Foreman hook error: ${e.message}. Delegate this step to a worker.`);
}
