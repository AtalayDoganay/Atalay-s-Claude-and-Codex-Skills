# Atalay's Claude and Codex Skills

Plugins for [Claude Code](https://claude.com/claude-code) and [OpenAI Codex CLI](https://github.com/openai/codex).

## Foreman

Running a top model on high effort burns your usage on everything, including the boring parts: adding a button, renaming a heading, running the tests. **Foreman** turns that expensive model into a foreman. It talks with you, decides, writes a short brief and inspects the result. Cheaper workers do the labour: subagents on a smaller model or a lower effort.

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

### Results

See [`docs/REPORT.md`](docs/REPORT.md) for the research (how others solved this), every problem found and how each is handled, and the measured before/after runs. Re-run the benchmark yourself with [`bench/run.js`](bench/run.js).

Measured on 2026-12-11, one run per task, fixture tests passing after every run:

- **Claude Code** (Opus 5.5 as the foreman): Opus did 22-42% less work on real tasks, with tool calls down from 9-14 to 3-5. The total cost fell 7-14% when Haiku workers did the job: $0.44 → $0.38 on the three-job run.
- **Codex** (gpt-6.2-sol on xhigh): the main thread wrote 37-68% fewer output tokens. Each new worker thread costs 10-27k tokens to start, though, so on small tasks the total went up. The saving on Codex comes from work moving to the cheaper model.
- **Enforcement held in real runs on both tools**: a main agent told to edit directly was blocked, and so was a shell write. The `foreman off` / `on` switch works across a session.

### Limits

- A hook is a guardrail, not a sandbox. The shell check is a deny-by-default allowlist with 100+ tests, but a model set on writing a file can still find a path the check does not know, such as an MCP tool that writes files.
- Not covered: commands you run yourself with `!`, `claude --bare` (skips plugins), and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` (forces one model on every subagent).
- On tiny tasks, delegating costs about the same as doing it, because every turn of the main model re-reads its context. The savings come from the work the main model no longer does: reading, test runs, fix loops.

### Tests

```
node --test tests/*.test.js
```

## License

MIT
