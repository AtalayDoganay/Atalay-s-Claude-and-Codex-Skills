# Atalay's Claude and Codex Skills

Plugins for [Claude Code](https://claude.com/claude-code) and [OpenAI Codex CLI](https://github.com/openai/codex).

## Foreman

Running a top model on high effort burns your usage on everything, including the boring parts: adding a button, renaming a heading, running the tests. **Foreman** turns that expensive model into a foreman. It talks with you, decides, writes a short brief and inspects the result. Cheaper workers do the labour: subagents on a smaller model or a lower effort, and, from Claude Code, Codex running on your Codex plan.

- **Enforced, not suggested.** Hooks block the main model from editing files and from running shell commands that write, install, build or test. Read-only commands (`git status/log/diff`, `ls`, `cat`, `grep`, `rg`, `find`) stay allowed. Instruction-only routers get ignored: in [model-router](https://github.com/xsobhi/model-router)'s own test, the main agent picked a cheaper model on 2 of 5 spawns.
- **Every spawn names its tier.** A spawn without a model and effort would inherit your expensive model, so the hook refuses it. The same goes for forks, which copy the whole conversation.
- **Same plugin, both tools.** One hooks file, one skill and one worker definition serve Claude Code and Codex.

| Tier | For | Claude Code | Codex |
|------|-----|-------------|-------|
| quick | one-file edits, a button, a rename, running tests | Haiku, low effort | `gpt-6-luna`, low |
| standard | a feature across a few files, a known bug | Sonnet, medium | your model, low |
| deep | unknown bugs, security, migrations | Opus, high | your model, high |
| foreman (you) | talk, decide, brief, inspect | your model | your model |

### Install

**Claude Code**

```
/plugin marketplace add AtalayDoganay/Atalay-s-Claude-and-Codex-Skills
/plugin install foreman@atalay-skills
```

**Codex CLI** (0.173 or newer)

```
codex plugin marketplace add AtalayDoganay/Atalay-s-Claude-and-Codex-Skills
codex plugin add foreman@atalay-skills
```

Then open `/hooks` in Codex and trust foreman's hooks. Codex skips plugin hooks until you review them.

Both need [Node.js](https://nodejs.org) 18 or newer on your PATH: the hooks are a small dependency-free Node script.

### Use

Nothing to call. It is on in every new session. Ask for what you want as usual; the main model delegates and reports back.

- `foreman off`: pause it for this session (the main model edits directly).
- `foreman on`: resume.
- `foreman status`: show whether it is on.

Only you can toggle it: the switch is read from your own message, never from the model.

### Claude and Codex together

If the [Codex CLI](https://github.com/openai/codex) is installed and logged in, foreman in Claude Code also puts Codex to work. Claude stays the foreman: it plans, writes the brief and inspects the result. The job itself runs with `codex exec` on your Codex plan, so Claude pays only for the brief and a four-line report. Your Claude usage goes to judgement and your Codex usage goes to labour.

- **Nothing to set up** beyond `codex login`. The hook finds `codex` on your PATH and tells the foreman the exact command.
- **Codex first, Claude beside it.** Every job goes to Codex by default. Claude workers (Haiku, Sonnet, Opus) take a job when Codex is off or fails, and run beside a Codex job when there are several independent jobs.
- **Same tiers.** quick = `gpt-6-luna` on low effort, standard = your Codex default model on low, deep = your default on high. Codex runs in its `workspace-write` sandbox.
- **Short reports.** Only Codex's final report and one usage line come back to Claude, not the event log.
- **Still enforced.** The hook lets the foreman run exactly one command shape, `node "<plugin>/scripts/codex-worker.js" --tier quick <<'BRIEF' ... BRIEF`, plus read-only commands such as the `git diff` that inspects the result in the same call.
- `foreman codex off` / `foreman codex on` switch it for this session. `FOREMAN_CODEX=off` in your environment turns it off everywhere.
- If foreman is also installed in Codex, the Codex run knows it is the worker and edits directly.

OpenAI's official [codex plugin for Claude Code](https://github.com/openai/codex-plugin-cc) works differently. You call it yourself with `/codex:rescue`, it routes each job through a Sonnet subagent, and it leaves model and effort to your Codex config. Here, Codex is the default worker for every code job, the call comes straight from the foreman's shell, and each job gets a tier.

### Results

See [`docs/REPORT.md`](docs/REPORT.md) for the research (how others solved this), every problem found and how each is handled, and the measured before/after runs. Re-run the benchmark yourself with [`bench/run.js`](bench/run.js).

Measured on 2026-12-11, one run per task, fixture tests passing after every run:

- **Claude + Codex** (Opus 5.5 as the foreman, gpt-6-luna as the worker): Claude usage fell on every task, by 5-28%. The three-job run went from $0.44 to $0.35, and the bug hunt from $0.39 to $0.28. Opus's own work fell by more than half, usually to one tool call per task. Each job cost Codex one gpt-6-luna run of 8-30k new tokens.
- **Claude with Claude workers only**: Claude usage fell 7-14% on real tasks, and the tiny task broke even.
- **Codex on its own** (gpt-6.2-sol on xhigh): the top model wrote 30-46% less. Total tokens still rose on every task, because each worker thread starts fresh. For quick jobs in a Codex session, `foreman off` is cheaper.
- **Enforcement held in real runs on both tools.** A main agent told to edit directly was blocked, and so was a shell write. A Codex run started by Claude edits freely even with foreman installed in Codex, while a normal Codex session is blocked.

### Limits

- A hook is a guardrail, not a sandbox. The shell check is a deny-by-default allowlist with 100+ tests, but a model set on writing a file can still find a path the check does not know, such as an MCP tool that writes files.
- Not covered: commands you run yourself with `!`, `claude --bare` (skips plugins), and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` (forces one model on every subagent).
- On tiny tasks, delegating costs about the same as doing it, because every turn of the main model re-reads its context. The savings come from the work the main model no longer does: reading, test runs, fix loops.
- A cheap worker is less precise. gpt-6-luna at low effort sometimes adds code it was not asked for, and the foreman's inspection then sends it back, at about $0.05-0.10 of Claude usage per follow-up.
- On Windows, Codex's sandbox stops test runners from starting child processes, so the Codex worker runs tests in one process (`node --test --test-isolation=none`).

### Tests

```
node --test tests/*.test.js
```

## License

MIT
