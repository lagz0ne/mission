# Mission: isolated

State: transferred to [mission/plugin-paseo](plugin-paseo.md) on 2026-12-17 at the human's request.
The original criteria below remain in force. Track progress on the isolation branch of
`mission road mission/plugin-paseo`. Live rollout still requires separate approval.
Accepted: 2026-12-17. All Paseo harnesses, including custom ones.

The human, 2026-12-17: "isolated: agent isolation, and misison integrity." Then: "the isolation here meant we want to run
the agent on paseo in an isolated land where the user's context will not impact onto the run".

## Words
- **Harness** means the software Paseo uses to run an agent. All harnesses are in scope, including custom ones.
- **User context** includes personal instructions, memory, skills, plugins, hooks, settings, tools, shell settings and Paseo plugin prompts.
- **Clean start** means Mission keeps user context out of the run. Each harness can need different settings.
- **Lead kit**: what a lead needs from Mission: its rules, the mission-lead skill, the mission tools, the guard hooks.

## Found (2026-12-17)
- A lead gets the user context today. This lead's own prompt holds the human's global CLAUDE.md, memory, user skills,
  the codex plugin, the excalidraw MCP and the genui prompt.
- A different host can give a lead different instructions.
- Paseo's `agent.open.before` can set `env`, `mcpServers`, `appendSystemPrompt` and a launch `wrap`
  (`@getpaseo/plugin` dist/server/lifecycle.d.ts:116-138). Mission sets tools and rules there now (server/plugin.ts:154-171).

## Mission
Run both ends on Mission-managed Paseo daemons. Mission and the project should control
how a lead works wherever it runs. Moving the same work to another
host must not silently change the lead's instructions, available tools or guard behavior.
Give every Mission lead a clean start on every Paseo harness. Keep the repo, lead kit, account and mission work.
Apply the same rule when a lead resumes or changes harnesses. Keep personal context out of the handoff too.

## Success
1. List every harness Paseo offers. Test each one with unique marker words in each personal source it reads.
   First show that a normal run sees the words. Then check that no word reaches the lead on start, resume or switch.
   Report missing tests by harness and source. A missing test cannot pass.
2. The lead still has the project instructions, its rules, the mission-lead skill, the mission tools and the guard hooks.
   A test asks for each one and gets it.
3. The lead runs a turn on each rotation account (token and sign-in), with no prompt for a login.
4. For each harness, run the same repo revision and mission input on two Mission installations with different personal
   markers. Compare the instructions, skills, tools and guard behavior the lead actually gets on start, resume
   and switch. Check both against the expected project and lead kit. Report unexpected additions, omissions
   and changes even if no marker appears. The model's wording can vary.
5. Seen by the human: one real lead, started with `mission start`, shows no user context.

## Not in
- A wall on files: a lead can still read files in the home folder with its tools. Back when the human wants an OS
  sandbox (Paseo's launch wrap).
- Helpers and chats that are not leads. Back when the human asks.
- Who may write a ledger: today any agent can write any mission's ledger (server/core/ledger-cmds.ts:85, :160).
  Back when the human puts it in.

## Must not
- Change the ledger format, a command name or a command's output.
- Copy a sign-in, a token or a key. Use a separate sign-in if a harness needs one.
- Touch `~/.local/bin`, personal settings, a live lead or a live ledger without the human's yes. The switch waits on ask-switch.
- Break a lead that runs now. Old leads keep the old way until they restart after the switch.
- Put a secret, a host name or a home path in the repo. Keep local paths in local config.

## Verify
- `bun test test/isolated.test.ts`, then `bun test`.
- Planned `bun scripts/isolated-canary.ts`: a scratch integrated daemon, a scratch HOME with canaries, the plugin from this
  worktree. It prints results by harness, account, start type, marker and kit item: pass or fail with the cause.
- `bun scripts/ops-matrix.ts` with the canary row, on home and a second Mission-managed daemon.
- Cross-model review is optional, as clarified by the human on 2026-12-17.
