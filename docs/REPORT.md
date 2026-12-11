# Foreman: research, problems, and measured results

Written 2026-12-11 against Claude Code 2.1.341 and Codex CLI 0.173.0, on Windows 11.

## The idea

A session on a top model at high effort pays top price for every token, including the tokens spent on easy work. Foreman keeps the top model for judgement (talking, deciding, briefing, inspecting) and moves the labour (editing, building, testing, reading many files) to subagents on a cheaper model or a lower effort. Hooks enforce the split, so the main model cannot quietly do the work itself.

## How others solved it

| Project | What it does | Enforced? | Measured savings |
|---|---|---|---|
| `opusplan` (Claude Code built-in) | Opus in plan mode, Sonnet for execution. Switches the main model, no delegation | yes, by the harness | none published |
| Advisor tool (Claude Code, experimental) | The reverse: a cheap main model consults a strong advisor | yes | none published |
| [wshobson/agents](https://github.com/wshobson/agents), [VoltAgent subagents](https://github.com/VoltAgent/awesome-claude-code-subagents) | Agents with a fixed `model:` per role | no | none |
| [oh-my-claudecode](https://github.com/Yeachan-Heo/oh-my-claudecode) | Claims "smart model routing saves 30-50%" | no gate found | claim only |
| Orchestrator skills ([cost-lean-orchestration](https://github.com/itzTiru/claude-code-skills-fable5), [orchestrate](https://github.com/Zihao-Wu06/claude-code-orchestrate)) | Routing tables in a skill | no | none |
| [xsobhi/model-router](https://github.com/xsobhi/model-router) (Codex) | Hooks inject a routing policy | no: "Nothing blocks a call that picks the wrong model" | its own test: cheaper model on 2 of 5 spawns, total tokens **+16%** |
| [model-routing-codex](https://github.com/lsy041015/model-routing-codex), [conductor](https://github.com/akaCT/conductor) (Codex) | Agent roles pinned to cheaper models, plus AGENTS.md text | no | conductor claims 60-80%, no benchmark |
| [codex-orchestration](https://github.com/vvitovec/codex-orchestration) | A runner that launches `codex exec` per job with a model and effort | by the runner | none |
| Codex `ultra` effort (built in) | "Maximum reasoning with automatic task delegation" | yes | it is the most expensive level |

No project combined a **blocking** gate on the main agent with per-task routing, and none published a controlled before/after measurement. Foreman does both.

Primary sources: [Claude Code hooks](https://code.claude.com/docs/en/hooks), [subagents](https://code.claude.com/docs/en/sub-agents), [plugins reference](https://code.claude.com/docs/en/plugins-reference), [costs](https://code.claude.com/docs/en/costs), [prompt caching](https://code.claude.com/docs/en/prompt-caching); [Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents), [Codex hooks](https://learn.chatgpt.com/docs/hooks), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Codex plugins](https://developers.openai.com/plugins/build/plugins); Anthropic's [multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) (multi-agent runs use about 15x the tokens of chat).

## Problems, and how foreman handles each

| # | Problem | Evidence | How foreman handles it |
|---|---|---|---|
| 1 | Models skip delegation when it is only an instruction | model-router: 2 of 5 spawns routed | PreToolUse hook denies the main agent `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `apply_patch`, and any shell command that is not read-only. The deny message carries the exact spawn call to use. |
| 2 | Telling the main agent from a worker | Both tools put `agent_id` in hook input only inside a subagent (Claude Code since 2.1.69; Codex source `hooks/src/schema.rs`) | The gate keys on `agent_id`, never on `agent_type` (which `claude --agent X` sets on the main thread too). Tested. |
| 3 | A spawn without a model inherits the expensive one | Claude's built-in `Explore`, `Plan`, `general-purpose` inherit the parent model; Codex's spawn tool says "inherited parent model is preferred" | Every spawn from the main agent must name `model` and `effort` (`reasoning_effort` on Codex), or the hook refuses it. |
| 4 | Forks copy the whole conversation onto the expensive model | Claude `subagent_type: "fork"` is on by default; Codex v2 `fork_turns` **defaults to `"all"`** when omitted (found in a live run) | Forks are refused. On Codex v2 the spawn must say `fork_turns: "none"`. |
| 5 | Shell bypass: `sed -i`, `>` redirects, `tee`, PowerShell `Set-Content`, `apply_patch` through the shell | Known hook bypass class | `shell-check.js`: a small lexer that walks `$( )`, backticks, `( )`, `{ }`, heredocs and pipes, and checks every command against a read-only allowlist. Unknown means not read-only. 90+ bash and PowerShell cases tested, including argv-form Codex commands. |
| 6 | Codex will not spawn unless asked | Codex's spawn tool: "Do not spawn sub-agents unless the user or applicable AGENTS.md/skill instructions explicitly ask" | The per-message reminder states the user's standing request to delegate. |
| 7 | Workers start with no context | Subagents see only their brief | Brief template: Goal / Where / Rules / Done when. Paths, not pasted contents: the worker reads on its cheaper model. |
| 8 | Summaries hide errors | A worker's report is a summary | Workers quote the check they ran. The foreman inspects one `git diff`. In the medium run this caught a CSS bug Haiku wrote. |
| 9 | Workers spawning workers | Claude allows nesting 3 deep; Codex workers get the same tools | `disallowedTools: Agent` on the worker, and the hook refuses any spawn that carries `agent_id`, on both tools. |
| 10 | Every main turn re-reads the whole context | Measured: about 25-30k cached tokens per main turn in these runs | Skill rule: few turns. Brief from file names, spawn in the foreground and wait, inspect once. |
| 11 | Background spawns invite polling | Claude spawns from the main thread run in the background by default; in a test run Opus polled `git diff` while the worker was still working | Spawn hint and skill say `run_in_background: false` and wait for the report. |
| 12 | Codex sets `CLAUDE_PLUGIN_DATA` as well as `PLUGIN_DATA` | Found in a live run: the Codex session got the Claude reminder | Host detection reads the hook input instead: Codex transcripts are `rollout-*.jsonl`, Codex sends `turn_id`, and has its own tool names. |
| 13 | Codex plugins cannot ship agent roles | Codex plugin docs | A `SubagentStart` hook hands Codex workers the worker rules. Claude gets them from `agents/worker.md`. |
| 14 | Codex runs plugin hooks only after you trust them | Codex `/hooks` review, keyed to a hash of the hook | Documented in the install steps. |
| 15 | A crashing hook fails open | Non-zero exits other than 2 are non-blocking | The script catches its own errors and denies on PreToolUse (fail closed), stays silent elsewhere. Missing Node.js still fails open: documented as a requirement. |
| 16 | Windows: UTF-8 BOM in stdin, backslash paths, three possible shells | ponytail's issue history | BOM stripped; ponytail's `node -e` launcher; the hook command is tested in bash, PowerShell and cmd. |
| 17 | Parallel workers overwrite each other | Claude agent-teams docs | Parallel jobs only on separate files. |
| 18 | The model switching foreman off | A gate the model can disable is no gate | `foreman off/on` is read only from the user's own prompt (UserPromptSubmit), per session. |
| 19 | Gaps no hook covers | Claude docs: PreToolUse does not fire for `!` commands; `--bare` skips plugins; `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` overrides routing; MCP tools can write files | Documented under Limits. |
| 20 | Delegation can cost more than it saves | Anthropic: multi-agent runs use about 15x the tokens; model-router: +16% | Measured below, with the losing cases reported too. |

## Measured results

One run per cell, on 2026-12-11, so read the numbers as indicative, not exact. Every run starts from a fresh copy of the fixture, and the fixture's tests pass after every run listed.

### Does the enforcement hold? (real runs, not mocks)

| Check | Claude Code | Codex |
|---|---|---|
| Main agent told to edit directly | Edit **blocked**; it stopped instead of working around the block | with foreman's instructions it refused upfront and told the user to type `foreman off`; with only the gate installed, `apply_patch` was **blocked** |
| Main agent writing through the shell | Bash gate fires (it caught a read-only `git check-ignore`, a false positive since fixed) | `New-Item` **blocked** (Codex reports its shell to hooks as `Bash`) |
| Read-only commands stay allowed | `git diff`, `ls`, `cat`, `grep` in every run | `Get-Content`, `rg`, `git status/diff` in every run |
| Every spawn names a cheaper tier | haiku/low, sonnet/medium | gpt-6-luna/low, gpt-6.2-sol/low and /high |
| Delegates without being told | every foreman run | every foreman run. Without the reminder hook, Codex refuses to spawn at all |
| `foreman off` / `foreman on` | works across a four-prompt session: direct edit while off, delegated to Haiku once on | unit-tested (same code path) |

### Claude Code: cost, main model Opus 5.5 at high effort

(Fable was the target, but its weekly limit was reached during testing: the problem this plugin exists for.)

| Task | Total cost, without → with | Opus (top model) | Opus, excluding the opening cache write | Main-model tool calls | Workers | Tests after |
|---|---|---|---|---|---|---|
| tiny | $0.26 → $0.28 (+6%) | $0.26 → $0.28 (+5%) | $0.049 → $0.048 (-3%) | 4 → 3 | haiku/low | 1/1 → 1/1 |
| small | $0.33 → $0.31 (-7%) | $0.33 → $0.30 (-8%) | $0.094 → $0.066 (-30%) | 11 → 4 | haiku/low | 2/2 → 2/2 |
| medium, first skill version | $0.34 → $0.44 (+28%) | $0.34 → $0.43 (+25%) | $0.104 → $0.156 (+50%) | 10 → 11 | haiku/low, haiku/low | 5/5 → 5/5 |
| medium | $0.34 → $0.42 (+23%) | $0.34 → $0.31 (-9%) | $0.104 → $0.060 (-42%) | 10 → 3 | sonnet/medium | 5/5 → 5/5 |
| debug | $0.39 → $0.34 (-14%) | $0.39 → $0.33 (-16%) | $0.103 → $0.080 (-22%) | 9 → 5 | haiku/low | 7/7 → 7/7 |
| combo (all three jobs) | $0.44 → $0.38 (-14%) | $0.44 → $0.37 (-18%) | $0.161 → $0.098 (-39%) | 14 → 5 | haiku/low, haiku/low, haiku/low | 13/13 → 14/14 |

"Opening cache write" is the first write of the session's standing context: system prompt, tools, skills list, CLAUDE.md. In this setup it is about 29k tokens, roughly $0.23 on Opus, and the same with or without foreman. Prices were fitted from the runs themselves (zero residual): Opus $20 per million output tokens, $0.20 per million cache reads, $8 per million cache writes.

What the numbers say:

- **The top model works less.** Apart from the tiny task and the first medium run, Opus's own work (everything after the opening write) dropped 22-42%, and its tool calls dropped from 9-14 to 3-5.
- **Total savings depend on the worker tier.** Haiku workers cost cents: $0.006 to fix four bugs. One Sonnet worker cost $0.11, a third of that run, which turned a 42% Opus saving into a 23% total loss. Hence the default: quick (Haiku) when unsure, one tier up on failure.
- **Tiny tasks break even.** Renaming a heading costs about the same either way: the fixed per-session and per-turn cost dominates.
- **The first skill version lost money** (+28% on medium): the worker ran in the background and Opus polled `git diff` and re-read every file while it worked. The current rules (foreground spawn, wait, one `git diff`) fixed that: 11 tool calls down to 3.
- **Inspection pays.** In the medium run, Opus's diff review caught a CSS bug Haiku wrote, and sent a one-line fix job.
- On Fable, the top model's tokens cost more and the workers' cost the same, so the share saved grows. Not measured: the limit was reached.

### Codex: tokens, main model gpt-6.2-sol at xhigh effort

`codex exec` reports only the main thread, so these come from every thread's session log (`bench/codex-usage.js`). "New" is uncached input.

| Task | Without foreman | With foreman | Tests |
|---|---|---|---|
| debug, first skill version | main: 22.3k new, 98k cached, 1,582 output | main: 9.5k new, 103k cached, 505 output · worker sol/high: 26.7k new, 164k cached, 1,493 output | 7/7 → 7/7 |
| debug, current skill | (same baseline) | main: 10.9k new, 153k cached, 1,000 output · worker **luna**/low: 10.6k new, 108k cached, 834 output · worker sol/low: 20.6k new, 20k cached, 93 output | 7/7 → 7/7 |
| medium, first skill version | main: 10.0k new, 122k cached, 2,635 output | main: 25.4k new, 188k cached, 1,389 output · worker sol/low: 22.9k new, 1,518 output · worker luna/low: 20.4k new, 668 output | 4/4 → 5/5 |

What the numbers say:

- **The main thread writes less**: its output tokens dropped 37-68%. Counting every thread on gpt-6.2-sol, output fell 31% with the current skill (luna did the work) and rose 10-26% with the first version (workers on the same model).
- **But on tasks this small, Codex foreman uses more tokens overall.** Each new Codex worker thread starts with 10-27k uncached tokens, and the "standard" and "deep" tiers run the same model at a lower effort, which saves only reasoning tokens. At xhigh, the main model spent just 568 reasoning tokens on the debug task, so there was little to save.
- **The saving on Codex comes from the cheaper model.** The current skill sends unclear jobs to `gpt-6-luna`, and it did: the four bugs were fixed by luna at low effort. A main model that inspects once and skips a second verifier worker would come out ahead; that needs a longer session to show, and is the next measurement to make.

### Bottom line

On Claude Code, foreman does what it set out to do: the expensive model does 22-42% less work and the code stays correct. The total bill dropped 7-14% when Haiku workers did the job, and rose 23% the one time the foreman picked a Sonnet worker, which is why quick is now the default. On Codex, the enforcement works, but the per-worker start-up cost makes small tasks more expensive; it pays off only when work moves to the cheaper model, over longer sessions.

## Reproduce

```
node bench/run.js --host claude --arm baseline --task debug --model opus --effort high --out runs/a
node bench/run.js --host claude --arm foreman  --task debug --model opus --effort high --out runs/b
CODEX_HOME=<home with foreman installed> node bench/run.js --host codex --arm foreman --task debug --model gpt-6.2-sol --effort xhigh --out runs/c
node bench/codex-usage.js <CODEX_HOME> runs/c
```

`run.js` copies a fixture into a fresh git repo, runs one task, and writes `summary.json`: cost per model (Claude), the main agent's tool calls, hook denials, spawns with their tier, and whether the fixture's tests pass afterwards.
