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
| [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) (official, Claude Code) | Claude hands a job to Codex: `/codex:rescue`, through a Sonnet subagent that makes one Bash call to a companion script | no: on demand, model and effort left to the Codex config | none |
| [Orchestrator gist](https://gist.github.com/christophermark/50e0487fce92d7de176bdc8bb5c8ea5e) (Claude Code) | A premium main model routes to Sonnet subagents and to a `codex exec` wrapper with explicit sandbox, model and effort | no: a CLAUDE.md policy | none; cites "50-80%" from others |

No project combined a **blocking** gate on the main agent with per-task routing, and none published a controlled before/after measurement. Foreman does both. On Claude Code it also makes Codex the default worker, so a job can spend the Codex plan instead of Claude's.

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
| 21 | A Claude session can only spend Claude usage | Each plan has its own limit | The Codex worker: on Claude Code, once the user turns it on, the foreman sends jobs to `scripts/codex-worker.js`, which runs `codex exec` on the user's Codex plan. Claude pays for the brief and a four-line report. |
| 22 | Letting the foreman run one command could open the shell gate | Any allowed command is a way to run code | The hook allows exactly one shape: `node "<this plugin>/scripts/codex-worker.js" --tier T` with a quoted heredoc, plus read-only commands (a `git diff` after the job inspects it in the same call). No writing command, redirect, second job, other script path or unknown flag. Tested with escape attempts. |
| 23 | An unquoted heredoc runs `$(...)` inside the brief | bash expands unquoted heredoc bodies | Only a quoted delimiter (`<<'BRIEF'`) passes. |
| 24 | Bash's default 2-minute timeout kills a Codex job | Claude Code Bash default timeout | The hook requires `timeout` of 5 minutes or more, or `run_in_background`. The script stops Codex itself after 9 minutes and says so. |
| 25 | Foreman installed in Codex would block the Codex worker | The worker is the Codex main thread | The script sets `FOREMAN_WORKER=1`; the hook then lets that run write and only refuses spawns. Verified live: with the variable the edit went through, without it the hook blocked it. |
| 26 | Codex's Windows sandbox stops test runners from starting child processes | Live: `npm test` failed with `spawn EPERM` inside Codex, so the foreman paid a Claude worker to re-run it | The worker is told to run the tests in one process (`node --test --test-isolation=none`) and say so; the skill accepts that as the check. |
| 27 | A foreground job blocks the next tool call | Claude Code runs a writing Bash call before the next one | Parallel jobs: the Codex job with `run_in_background: true`, Claude workers in the same message. Verified that headless Claude wakes on the job's completion. |
| 28 | `codex exec` prints a long event log | Every command and its output | The script parses `--json` events and returns only the final message plus one usage line. |
| 29 | A Claude worker passing its job on to Codex | Two layers of start-up cost | Refused by the hook. |
| 30 | Codex missing, logged out, or the model not on the plan | Not every user has Codex | The hook checks PATH and turns the Codex worker off with a reason; other failures come back as a short report and the job goes to a Claude worker. |
| 31 | Spending a second plan the user did not ask for | Codex usage has its own limits | Off by default: Claude uses only Claude workers until the user types `foreman codex on`, writes "Claude and Codex together" in a message, or sets `FOREMAN_CODEX=on`. Like `foreman off`, the switch is read only from the user's own prompt, never from the model. |

## Measured results

One run per cell, on 2026-12-11, so read the numbers as indicative, not exact. Every run starts from a fresh copy of the fixture, and the fixture's tests pass after every run listed. On Claude Code the foreman is Opus 5.5 at high effort: Fable was the target, but its weekly limit was reached during testing, which is the problem this plugin exists for.

### Does the enforcement hold? (real runs, not mocks)

| Check | Claude Code | Codex |
|---|---|---|
| Main agent told to edit directly | Edit **blocked**; it stopped instead of working around the block | with foreman's instructions it refused upfront and told the user to type `foreman off`; with only the gate installed, `apply_patch` was **blocked** |
| Main agent writing through the shell | Bash gate fires (it caught a read-only `git check-ignore`, a false positive since fixed) | `New-Item` **blocked** (Codex reports its shell to hooks as `Bash`) |
| Read-only commands stay allowed | `git diff`, `ls`, `cat`, `grep` in every run | `Get-Content`, `rg`, `git status/diff` in every run |
| Every spawn names a cheaper tier | haiku/low, sonnet/medium | gpt-6-luna/low, gpt-6.2-sol/low and /high |
| Delegates without being told | every foreman run | every foreman run. Without the reminder hook, Codex refuses to spawn at all |
| `foreman off` / `foreman on` | works across a four-prompt session: direct edit while off, delegated to Haiku once on | unit-tested (same code path) |
| The foreman hands a job to Codex | allowed in its one shape; in all 14 Claude + Codex runs the job ran on gpt-6-luna at low effort | not applicable |
| Anything chained to a Codex job | a `git diff` after the job passes; the gate refused one malformed call, which the foreman then corrected | not applicable |
| A Codex run started by the Codex worker, with foreman installed in Codex | not applicable | with `FOREMAN_WORKER=1` the edit went through; the same prompt without it was **blocked** by the hook |

### Claude Code with the Codex worker (the best setup measured)

Claude cost per task, all at Opus 5.5 high effort. The Codex column is Codex plan usage, which is separate from Claude's.

| Task | Claude cost: no foreman | foreman, Claude workers | **foreman + Codex worker** | Opus work after its opening cache write | Opus tool calls | Codex job (tokens new / cached / output) | Tests after |
|---|---|---|---|---|---|---|---|
| tiny | $0.26 | $0.28 (+6%) | **$0.25 (-5%)** | $0.049 → $0.024 (-52%) | 4 → 1 | gpt-6-luna/low: 8k / 86k / 0.4k | 1/1 |
| small | $0.33 | $0.31 (-7%) | **$0.26 (-20%)** | $0.094 → $0.031 (-67%) | 11 → 1 | gpt-6-luna/low: 18k / 100k / 1.1k | 2/2 |
| medium | $0.34 | $0.42 (+23%) | **$0.29 (-15%)** | $0.104 → $0.047 (-55%) | 10 → 1 | gpt-6-luna/low: 30k / 133k / 1.5k | 4/4 |
| debug | $0.39 | $0.34 (-14%) | **$0.28 (-28%)** | $0.103 → $0.039 (-62%) | 9 → 1 | gpt-6-luna/low: 12k / 113k / 0.7k | 7/7 |
| combo (all three jobs) | $0.44 | $0.38 (-14%) | **$0.35 (-21%)** | $0.161 → $0.071 (-56%) | 14 → 3 | gpt-6-luna/low: 11k / 72k / 1.4k | 12/12 |

What the numbers say:

- **Claude usage fell on every task, by 5-28%.** Opus's own work after the opening cache write fell by 52-67%. On four of five tasks it made one tool call: the Codex job with `git diff` after it. Then it wrote its answer.
- **The labour moved to Codex, at a low price there too.** Each task took one gpt-6-luna job at low effort: 8-30k new tokens and under 1.5k output. Codex's top model doing the same tasks on its own (below) used 11-40k new tokens and 1.1-3.6k output on gpt-6.2-sol at xhigh.
- **Three fixes came from earlier runs of this arm.** Those runs cost $0.27-0.46, and their logs are kept:
  1. Codex's Windows sandbox stopped `npm test` from starting child processes, so Opus paid a Claude worker to run it again. The worker now runs the tests in one process, and the skill counts that result as the check.
  2. gpt-6-luna at low effort added code nobody asked for, mostly input validation, in 5 of 5 debug-type runs. Opus sent it back for removal in 4 of them and let one harmless one-line check stand. One of those runs cost more than no foreman: $0.46 against $0.44. The scope rule is now repeated after the brief, where a small model reads it last. After that change:
     - In two direct tests, one run made exactly the four fixes. The other added a one-line check and reported it under `Risk:` instead of hiding it.
     - Both final Opus runs (debug, combo) had no extra lines.
  3. The gate refused a `git diff` chained after the job. Read-only commands are now allowed there, so the report and the diff come back in one call.
- **Expect some follow-up jobs.** A cheap worker is less precise, and the foreman's inspection catches it. Each follow-up adds about $0.05-0.10 of Claude usage, so the final row is what a clean run costs, not an average. Cheap workers also wrote fewer tests than Opus did on its own (medium: 4 tests against 5), and all of them pass.

### Claude Code with Claude workers only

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

### Codex on its own: main model gpt-6.2-sol at xhigh effort

`codex exec` reports only the main thread, so these numbers come from every thread's session log (`bench/codex-usage.js`). "New" is uncached input.

| Task | No foreman: gpt-6.2-sol (new / cached / output) | Foreman: gpt-6.2-sol main thread | Foreman: workers | gpt-6.2-sol output | New tokens, all threads | Tests after |
|---|---|---|---|---|---|---|
| tiny | 33k / 307k / 1.1k | 18k / 249k / 692 | gpt-6-luna/low: 20k / 73k / 354 | 1.1k → 692 (-37%) | 33k → 38k (+16%) | 1/1 |
| small | 11k / 144k / 1.4k | 35k / 156k / 919 | gpt-6-luna/low: 44k / 140k / 1.2k | 1.4k → 919 (-36%) | 11k → 79k (+643%) | 2/2 |
| medium | 40k / 121k / 3.2k | 13k / 210k / 1.7k | gpt-6-luna/low: 21k / 57k / 932; gpt-6.2-sol/low: 22k / 64k / 792 | 3.2k → 2.5k (-21%) | 40k → 57k (+41%) | 3/3 |
| debug | 36k / 129k / 1.8k | 27k / 221k / 1.3k | gpt-6-luna/low: 23k / 162k / 1.1k | 1.8k → 1.3k (-30%) | 36k → 50k (+38%) | 7/7 |
| combo | 29k / 177k / 3.6k | 31k / 276k / 2.0k | gpt-6-luna/low: 32k / 290k / 1.6k; gpt-6-luna/low: 30k / 202k / 2.5k | 3.6k → 2.0k (-45%) | 29k → 93k (+221%) | 11/11 |

What the numbers say:

- **The top model works less.** gpt-6.2-sol's main thread wrote 30-46% fewer output tokens on every task. Counting the one gpt-6.2-sol worker in the medium run, the drop is 21-45%.
- **Total tokens went up on every task**, from 16% to about 7x. Each worker thread starts fresh, with 20-44k uncached tokens, and these tasks are small.
- **Whether that is a net saving depends on how your plan weighs gpt-6-luna against gpt-6.2-sol**, and OpenAI does not publish that weighting for plan usage. The rate-limit counter in the logs moves in whole percents, which is too coarse to settle it. On tasks this size, treat foreman on Codex as no saving, and `foreman off` as the cheaper choice for quick jobs. With Claude as the foreman, Codex runs one gpt-6-luna thread per job and no gpt-6.2-sol thread at all.
- In the medium run the worker wrote one history test, where Codex on its own wrote three. Both pass.

### Bottom line

The best setup measured is Claude as the foreman with Codex as the worker:
- Claude usage fell 5-28% on every task.
- Opus's own work fell by more than half.
- The labour ran on gpt-6-luna, on the Codex plan.

With Claude workers only, Claude usage fell 7-14% on real tasks and rose on the tiny one. With Codex as its own foreman, its top model wrote about a third less, but total tokens rose on every task. On small tasks, that is not a saving.

## Reproduce

```
node bench/run.js --host claude --arm baseline --task debug --model opus --effort high --out runs/a
node bench/run.js --host claude --arm foreman  --task debug --model opus --effort high --out runs/b
CODEX_HOME=<any Codex home> node bench/run.js --host claude --arm foreman-codex --task debug --model opus --effort high --out runs/d
CODEX_HOME=<home with foreman installed> node bench/run.js --host codex --arm foreman --task debug --model gpt-6.2-sol --effort xhigh --out runs/c
node bench/codex-usage.js <CODEX_HOME> runs/c
```

`run.js` copies a fixture into a fresh git repo, runs one task, and writes `summary.json`. It records cost per model (Claude), the main agent's tool calls, hook denials, spawns with their tier, Codex jobs with their tokens, and whether the fixture's tests pass afterwards.
