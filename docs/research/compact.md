# Research: compact before the prompt cache expires

The human's ask (12-15): Mission controls its Paseo, so it should control auto compact too, for all harnesses, and
"set an auto compact close to cache expiry per provider", to keep the cache live while the cold restart stays cheap.
Written 2026-12-15. Sources are package paths of `@getpaseo/*@0.21.0` as npm installs them (written
`<package> <path>`), the official docs of each provider (fetched 12-15) and Mission's own files. Prices are list
prices on 12-15; they move.

## 1. How long each provider keeps the prompt cache

### Anthropic (Claude Code, the `claude` provider)
- The cache lives 5 minutes by default. "The cache is refreshed for no additional cost each time the cached content is
  used." The lifetime counts "from the start of the request that writes or reads the cache entry, not from the end of
  its response." A 1-hour lifetime is the option `"ttl": "1h"`
  (https://platform.claude.com/docs/en/build-with-claude/prompt-caching#how-prompt-caching-works).
- Prices, as multiples of base input: 5-minute write 1.25x, 1-hour write 2x, read 0.1x; Opus 5.5 and Sonnet 5.5 read
  at 0.05x (same page, #pricing). Opus 5.5, Mission's default lead (`lead: "claude/claude-opus-5-5"`,
  `server/core/config.ts`): base $4, 5m write $5, 1h write $8, read $0.20, output $20 per MTok
  (https://platform.claude.com/docs/en/about-claude/pricing).
- The TTL Claude Code asks for is set per request, in two buckets: the main conversation ("your interactive turns,
  non-interactive `-p` runs, and Agent SDK turns") and everything else (subagents, compaction, titles). On a Claude
  subscription within plan usage the main conversation gets 1 hour; on usage credits, an API key or a cloud provider
  it gets 5 minutes (https://code.claude.com/docs/en/prompt-caching#which-ttl-each-request-gets).
- So the plan sets it, and only within plan usage: on usage credits the main conversation drops to 5 minutes, and
  forcing 1 hour there bills 2x writes. Env or settings override it, in this order: `FORCE_PROMPT_CACHING_5M`, then the
  bucket's env (`CLAUDE_CODE_PROMPT_CACHE_TTL` for the main conversation, `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL` for the
  rest), then the bucket's setting (`promptCacheTtl`, `subagentPromptCacheTtl`), then a subagent's frontmatter, then
  `ENABLE_PROMPT_CACHING_1H` (1 hour on every request), then the default
  (https://code.claude.com/docs/en/agent-sdk/cost-tracking#extend-the-prompt-cache-ttl-to-one-hour,
  https://code.claude.com/docs/en/settings-reference#subagentpromptcachettl).
- Paseo drives Claude Code through the Agent SDK (`@getpaseo/server dist/server/server/agent/providers/claude/query.js`
  imports `query` from `@anthropic-ai/claude-agent-sdk`, 0.3.326 in the CLI's install), so a lead's turns are in the
  main-conversation bucket: 1 hour within plan usage, 5 minutes on usage credits or an API key.

### OpenAI (Codex)
- Caching is on by default. Before GPT-5.6, entries "typically remain active for around 5 to 10 minutes of inactivity,
  up to one hour" (in memory), or up to 24 hours with extended retention on listed models (gpt-5.5, gpt-5.1-codex, ...).
  No extra charge for a write on those models
  (https://developers.openai.com/api/docs/guides/prompt-caching).
- GPT-5.6 and later: `prompt_cache_options.ttl` is `"30m"` (default, at least 30 minutes, write 1.25x) or `"12h"`
  (write 2.5x); "A 30-minute read refreshes coverage to at least 30 minutes after that read"; reads 0.1x (0.05x on some
  models) (same page, "Cache lifetime").
- Which TTL Codex itself requests is not in Codex's config reference
  (https://learn.chatgpt.com/docs/config-file/config-reference). Not checked further: measure it (see Open).

### Google Gemini
- Implicit caching is on by default on Gemini 2.5 and newer, from 4,096 input tokens (2,048 on 2.5), 90-95% off, with
  "a best-effort time to live (TTL) of up to 24 hours in memory": no window is guaranteed. No write premium and no
  storage fee today; from 2027-01-12 Gemini 4 writes cost 1.25x, with a default minimum TTL of 5 minutes
  (https://aistudio.google.com/docs/caching).
- Paseo has no Gemini provider of its own; Gemini comes in through OpenCode, Pi or an ACP agent. With a TTL of hours
  and no write premium today, a timer gains little there; recheck after 2027-01-12.

### What Paseo can drive
`@getpaseo/server dist/server/server/agent/providers/`: `claude`, `codex` (app-server), `opencode`, `pi`, `omp`, and
ACP agents (`copilot`, `cursor`, `kimi`, `kiro`, `trae`, `generic`). The cache of an OpenCode, Pi or ACP agent is the
cache of whatever model it calls.

## 2. Compaction in each harness, and who can start it

| Harness | Automatic | Settings | Start it from outside |
|---|---|---|---|
| Claude Code | at the auto-compact window (near 400K on 1M models) | `autoCompactEnabled`, `DISABLE_AUTO_COMPACT`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (tokens, >= 100000), `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` | yes: the prompt `/compact [instructions]` through the SDK; takes instructions |
| Codex | at `model_auto_compact_token_limit`; after a turn at `model_post_turn_compact_threshold_percent` | those two, `model_context_window`, `compact_prompt` | yes: app-server `thread/compact/start` (only a `threadId`; no instructions) |
| OpenCode | `compaction.auto`, `keep.tokens`, `buffer` | also `settings.compaction.type: "native"` | yes: `POST /api/session/{id}/compact`; Paseo v1 calls `session.summarize`, v2 `session.compact`; no instructions |
| Pi, OMP | yes, `/autocompact` toggles it | in the harness | yes: RPC `compact`; takes instructions |
| ACP agents | the agent's own | the agent's own | none in Paseo |

Sources: https://code.claude.com/docs/en/model-config#default-auto-compact-thresholds,
https://code.claude.com/docs/en/settings-reference#autocompactenabled, https://code.claude.com/docs/en/env-vars,
https://code.claude.com/docs/en/agent-sdk/skills#compact-history-with-/compact (the SDK sends `prompt: "/compact"` and
gets a `compact_boundary` message with `trigger: "manual"`), https://learn.chatgpt.com/docs/config-file/config-reference,
https://learn.chatgpt.com/docs/app-server ("`thread/compact/start` triggers compaction and returns `{}` immediately"),
https://opencode.ai/docs/config/, https://opencode.ai/docs/server/; Pi and OMP from
`@getpaseo/server dist/server/server/agent/providers/pi/agent.js` and `.../omp/commands.js`.

Two more facts change the picture:
- **Claude Code already compacts on cache expiry, but not under the SDK.** `idleCompaction` (default on, v2.1.290+)
  compacts a conversation that is on the 1-hour TTL, has at least 200,000 tokens (`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`,
  floor 100,000) and has been idle "about an hour", with the notice "Compacted while idle, before the prompt cache
  expired". It runs only in an interactive terminal, the VS Code panel or the desktop app
  (https://code.claude.com/docs/en/settings-reference#idlecompaction). A Paseo lead is an SDK session: it does not get it.
- **Hooks cannot start a compaction.** `PreCompact` can block one (exit 2) and its stdout becomes instructions for the
  summary; `SessionStart` with matcher `compact` runs after one (https://code.claude.com/docs/en/hooks).

## 3. What Paseo gives

- **No compaction setting or timer.** The "compact" hits in `session.js` (`compactProviderSnapshots`) and
  `daemon-config-store.js` (`compactOwnedPaths`) read as other things; a grep, not a full read. Compaction lives only in the providers, and in the protocol as a timeline item
  `{type: "compaction", status: "loading" | "completed", trigger}` (`@getpaseo/protocol dist/agent-types.d.ts`). In the web
  UI's bundle I found only that item; a compact button I did not find (unverified: the bundle is minified).
- **"/compact" is a command for every provider that has one.** Claude: `compact` is in `CLAUDE_ROOT_ONLY_COMMANDS` and
  goes to Claude Code as a slash command; Paseo reads the `compact_boundary` back
  (`.../providers/claude/agent.js`). Codex: `tryHandleOutOfBand` turns "/compact" into `thread/compact/start`
  (`.../codex-app-server-agent.js`). OpenCode: "/compact" or "/summarize" calls `session.summarize` in v1
  (`.../opencode-agent.js`, line 2876) and `session.compact` in v2 (`.../opencode/v2/turns.js`, line 419); neither passes
  instructions, nor does Codex (`thread/compact/start` takes only the `threadId`). Pi and OMP:
  `runtimeSession.compact(args)`, with instructions. So a client
  (`sendAgentMessage`, `@getpaseo/client dist/daemon-client-core.d.ts`) or a plugin (`paseo.agents.ref(id).send`, as
  Mission's road nudge does in `server/plugin.ts`) can compact one agent. That plugin `send` and its
  `activeTurnBehavior` option are not in `@getpaseo/plugin`'s `.d.ts` files; `server/plugin.ts` line 130 passes
  `"steer"` and it works there, but the option is unverified against the types. The code path is there; I did not run it
  against a daemon in this research.
- **Claude and OpenCode: never send it into a running turn.** There "/compact" is a real turn. A slash command cannot
  steer a Claude turn (`steerActiveTurn` returns "unavailable" for one), and a non-agent sender defaults to `interrupt`
  ("Non-agent sources default to interrupt", `SendMessageOptions`). Send only to an idle agent, with
  `activeTurnBehavior: "queue"`.
- **Codex, Pi and OMP take "/compact" out of band**, without a foreground turn and without canceling one
  (`tryRunOutOfBand`, `.../agent/agent-manager.js` lines 3208-3222); a queued command may run beside the turn ("A
  provider may run a command beside the turn", `.../agent/agent-messages/delivery.js` line 488). So "queue" is no guard
  there: the watcher's own idle check is.
- **Hooks differ by path.** An out-of-band compaction (Codex, Pi, OMP) fires no `agent.turn.*` hook. A Claude or OpenCode
  compaction is a real turn and fires `agent.turn.after`, which would start the timer again.
- **The clock and the size are there.** A plugin gets `agent.turn.before` and `agent.turn.after` with `agent.provider`,
  labels via the agent ref, and the outcome (`@getpaseo/plugin dist/server/lifecycle.d.ts`). An agent snapshot has
  `updatedAt`/`lastActivityAt` and `lastUserMessageAt` (`.../agent/agent-projections.js`), the model, and usage with
  `contextWindowUsedTokens` and `cachedInputTokens` (`AgentUsage`, `@getpaseo/protocol dist/agent-types.d.ts`).
- **Paseo stops idle runtimes after 60 minutes.** `IDLE_PERIOD_MS = 60 * 60000`, swept each minute, only when the
  provider says it is safe (`.../agent/idle-runtime-cleanup/index.js`); config `idleRuntimeCleanup: false` turns it off
  (`persisted-config.js`). The next message resumes the session, and after a resume Claude Code may rebuild the system
  prompt's cache once (https://code.claude.com/docs/en/prompt-caching, "Compacting the conversation"). A compaction at
  50-55 minutes lands before that sweep; pings would keep runtimes alive forever.

## 4. The cost, plainly

One idle lead. Words: C = tokens in context; S = summary tokens (output); P = system prompt, tools and project context
that come back after a compaction; S' = S + P, the context after it. w = write price (1.25x for 5m, 2x for 1h),
r = read price (0.1x; 0.05x on Opus 5.5), k = output price (5x on Claude). All in units of base input.

- **(a) Do nothing.** If the lead speaks again after the TTL, its next turn writes all of C again: C x w. Had the cache
  been warm it would read C x r. The loss of one idle gap is C x (w - r).
- **(b) Compact just before expiry.** The summary request reads C from the warm cache (C x r) and writes S (k x S)
  (https://code.claude.com/docs/en/prompt-caching: "While the cache is warm, that request reads your prefix from the
  cache"). After any idle, the next turn writes only S': S' x w. Every later turn also reads S' instead of C.
  Compaction wins when **C x (w - r) > k x S + w x S'**.
- **(c) Keep-alive pings.** A tiny turn before each expiry reads C (C x r each) and the return is warm. n pings win
  over (a) while **n < (w - r) / r**, and over (b) while **n x C x r < k x S + w x S'**.

Worked example, Opus 5.5 list prices, C = 300k, S = 10k, P = 30k (computed, not measured):

| | 5m TTL | 1h TTL |
|---|---|---|
| (a) cold next turn | $1.50 | $2.40 |
| warm next turn, for reference | $0.06 | $0.06 |
| (b) compact + cold next turn | $0.46 | $0.58 |
| (b) saves per idle gap | $1.04 | $1.82 |
| compaction pays from C of about | 83k | 67k |
| (c) one ping | $0.06 | $0.06 |
| pings beat (a) up to | 24 pings, ~1.8 h | 39 pings, ~36 h |
| pings beat (b) up to | 6 pings, ~27 min | 8 pings, ~7.3 h |

With a 0.1x read (Sonnet 4.6, Opus 4.x) the ping counts halve. On a plan the bill is plan usage, not dollars; Anthropic
does not publish how plan limits weigh cache reads and writes, so the table shows the shape, not the plan cost.

Two cases cost (b) money: a lead that returns just after the compaction (it pays k x S + w x S' it would not have paid),
and a lead that never returns (it pays C x r + k x S for nothing). A 5-minute TTL makes the first case common: a lead
waiting on a 10-minute job would compact on every wait. So time-based compaction fits the 1-hour TTL, not the 5-minute one.

Pings are the ski-rental problem (https://en.wikipedia.org/wiki/Ski_rental_problem): paying a little each period
(renting) against paying once (buying). Pinging until the pings cost as much as one cold restart, then stopping, is never
worse than twice the best choice made in hindsight.

**What compaction loses.** The detail of the conversation: exact tool output, why a choice was made, what was tried.
Anthropic warns that "overly aggressive compaction can result in the loss of subtle but critical context"
(https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents). Claude Code keeps the system
prompt, reloads CLAUDE.md and memory, and gives back up to five recent files
(https://code.claude.com/docs/en/context-window#what-survives-compaction). Mission covers the rest: a lead's rules are
in its system prompt (`appendSystemPrompt`, `server/lead-hooks.ts`), the ledger and road are the source of truth, and the
`SessionStart` hook with matcher `compact` gives a Claude lead its road, open streams and rules again
(`bin/setup-lib.ts`, `bin/mission-hook.ts`). Other providers get no hook after a compaction (Paseo has none). Pi and OMP can take the road in the compact
instructions; Codex and OpenCode take none, so there the next message carries the road.

## 5. Prior art

| Who | What it does | Trade-off |
|---|---|---|
| Claude Code `idleCompaction` (https://code.claude.com/docs/en/settings-reference#idlecompaction) | compacts at about an hour idle, 1h TTL only, >= 200k tokens | the exact pattern asked for; off under the SDK, so not for Paseo leads |
| Aider `--cache-keepalive-pings N` (https://aider.chat/docs/usage/caching.html) | pings every 5 minutes, at most N times after each message | simple, keeps all detail; costs C x r per ping, no cap by size |
| OpenCode `warming` (https://opencode.ai/docs/config/) | "periodic transient requests" just before each model's cache expires, for up to 30 minutes; off by default | transient, so no turn in history; a fixed cap, not a cost rule |
| Cline auto-compact (https://docs.cline.bot/features/auto-compact) | summarizes near the context limit, "leverages your existing prompt cache" | cheap because warm; not timed to expiry |
| Roo Code condensing (https://roocodeinc.github.io/Roo-Code/features/intelligent-context-condensing) | threshold slider, manual button | no word on the cache |
| Anthropic API compaction (https://platform.claude.com/docs/en/build-with-claude/compaction) | server-side summary, on demand or at a token threshold, can run in the background | for apps on the raw API; the harnesses own their own history |
| Anthropic context engineering (same article as above) | compaction, notes outside the window, subagents | notes are what make a compaction safe: Mission's ledger is that note file |
| Letta (https://docs.letta.com/v1-sdk/concepts/stateful-agents) | pinned memory blocks; evicted messages stay retrievable | memory outside the window, as Mission's ledger; no cache timing |

Nobody times compaction to the cache except Claude Code's own idle compaction, and nobody does it across harnesses.

## 6. Options for Mission

| Option | Good | Bad |
|---|---|---|
| A. A watcher in Mission's plugin (`server/plugin.ts`, inside the unmodified Paseo daemon): `agent.turn.after` starts a timer, `agent.turn.before` stops it, the timer sends "/compact" | every provider Paseo compacts; the hooks, labels and `send` are already used there; runs where the agents are | timers live in the daemon process: a restart must rebuild them from `lastActivityAt` |
| B. A watcher in `cmds/daemon.ts` beside the supervisor, as a client (`subscribe`, `fetchAgents`, `sendAgentMessage`) | apart from Paseo's process | a second connection and event parse for what the plugin hooks give; the supervisor side is not meant to read agents |
| C. Harness settings only: set the 1h TTL for leads; rely on each harness's own auto-compact | no code | Claude's idle compaction is off under the SDK; Codex and OpenCode have no idle rule; the cold restart stays expensive |
| D. Keep-alive pings (Aider-like) | keeps every detail | each ping is a real turn in a Claude lead's history and Mission's feed, wakes the road nudge, keeps runtimes alive; linear cost |
| E. Ask Paseo upstream for an idle-compaction setting | right home in the long run | not ours; slow |

## Pick

**A, with C for the TTL: a watcher in Mission's plugin, on the 1-hour TTL.**
- On `agent.open.before` of a lead, set `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` in its env (a plan already gets 1h; an API
  key then pays 2x for writes but stops paying cold rereads on every wait of 5-60 minutes).
- On `agent.turn.after` of a lead, start a timer at turn end + TTL - margin; `agent.turn.before` clears it. When it
  fires: the agent is idle (no turn, no queued message, no permission open), `contextWindowUsedTokens` >= `minTokens`,
  the provider has a compact; then send "/compact" (with Mission's instructions where the provider takes them: Claude,
  Pi, OMP) and `activeTurnBehavior: "queue"`. The idle check is the guard, not "queue": Codex, Pi and OMP run it out of
  band.
- Once per idle gap, by an explicit flag on the agent: set when the watcher sends "/compact", cleared only by a turn
  that is not the compaction. A Claude or OpenCode compaction is a turn and fires `agent.turn.after`; without the flag it
  would start the timer again.
- A config word, per provider, with these defaults: `claude` ttl 1h, at 50 minutes (10 minutes of margin: the TTL counts
  from the start of the last request, and the sweep that stops runtimes comes at 60), `minTokens` 200000 (Claude Code's
  own default, `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`). `codex` and `opencode` off by default (no instructions, TTL not
  measured); `pi`, `omp` off until measured. ACP: none.
- Why 200k and not 100k (Opus 5.5, 1h, S = 10k, P = 30k; computed, not measured):

  | minTokens | gain per gap when the lead comes back cold | loss if it never comes back | loss if it comes back between minute 50 and 60 |
  |---|---|---|---|
  | 100k | ~$0.26 | ~$0.22 | ~$0.52 |
  | 200k | ~$1.04 | ~$0.24 | ~$0.52 |

  At 100k one bad gap wipes out two good ones; at 200k the gain is four times the loss.
- Only leads (by Mission's labels), never the human's own chats; a label turns it off for one lead. Skip a lead whose
  mission is done or parked: it may never come back, and then the compaction is pure loss.
- Log each compaction (tokens before and after) so the saving can be checked, not assumed.
- Before trusting the path: one live "/compact" against an idle Claude lead on a scratch daemon (see Open).

Why: it is Claude Code's own idle compaction, which Paseo's SDK sessions do not get, done for every provider that has a
compact and with Mission's ledger as the safety net. Pings lose because a ping is a visible turn in a Claude history and
wins only for short gaps; a 5-minute timer loses because a lead waiting on a job would compact on every wait.

## Open
- A live check on a scratch daemon, not the live one, before the watcher is trusted: "/compact" sent to an idle Claude lead gives a `compaction` item with
  `trigger: "manual"`, and the next turn's `cachedInputTokens` shows the warm read. Not run here.
- Measure Codex's real TTL: read `cachedInputTokens` on the first turn after gaps of 5, 15, 30 and 60 minutes.
- For OpenCode, its own `warming` may be the better tool than a compact; worth a test before turning `opencode` on.
- Paseo's `idleRuntimeCleanup`: keep it on (it frees memory and a compacted lead resumes cheaply).
