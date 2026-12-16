# Mission: account-auto-rotation

Lead: 9f79942. Accepted: 2026-12-16, the human: "yes to the mission page, use expiry and reset".
State: built and on main (dbbaaa9, 182a41b, 1b9212e); not live yet: waits on ask-live.

Asked by the human, 2026-12-16: "auto rotation expired account is needed, either via round robin (check for me, will
likely to have bad cache), or via expiry and reset (that would support for both subs and tokens". Then: "the account
doesn't seem to report to the smith's mission, as such, the ui doesn't pick it up from mission".

## Words
- **Account**: one Paseo provider that a lead can run on: `claude`, or a profile built on it with its own login
  (Settings > Profiles: its own CLAUDE_CONFIG_DIR for a subscription, or a long-term token).
- **Out**: an account that cannot take a turn now: a usage window at its limit (until `resetsAt`), or a login that
  failed (a token that expired: until a human signs it in again).

## What is there today (checked 2026-12-16)
- Every lead runs on one provider: `lead` in the mission config (`src/mission/lead-cmds.ts:226`, `:471`).
- The smith daemon knows each account's usage: `listProviderUsage` gives windows with `usedPct` and `resetsAt`
  (claude: five_hour 56%, weekly 54%, at 08:26Z). `bun scripts/usage-probe.ts` prints it. Paseo reads it for each
  provider env, so a profile with its own login has its own usage
  (`@getpaseo/server .../plugins/usage-sources/index.js:708`).
- Mission's app never asks for it: nothing in `app/src` reads usage. This is why the UI shows no account state.
- Paseo can move a running agent to another provider: `switchAgentProvider(agentId, { provider, text,
  activeTurnBehavior: "queue" })`. It starts a new session there, with a handoff of the timeline's tail
  (`agent-manager.js:1825`). The new account has no cache: the first turn there pays for the whole context again.

## Mission
A lead whose account is out keeps working on another account, by itself, and the human sees each account's state in
Mission's app.

## Success
1. Settings > Profiles shows each account's windows: used % and when it resets, read from the daemon.
2. `mission new` / `mission start` put a new lead on the account with the most room; an account that is out is
   skipped.
3. A running lead whose account is out moves to the next account with room, once, after its turn ends. It does not
   move back when the first account resets (that costs a cold cache again).
4. A token account whose login fails is out until a human signs it in again; the app says so.
5. All accounts out: the lead waits, and the road and the app say until when.

Config, filled in (mission config file, not the repo):
```json
"rotation": { "accounts": ["claude", "claude-second"], "switchAt": 95 }
```
No `rotation` key: one account, as today.

## Not in
- Round robin per turn or per lead. Back when the human picks it on ask-way.
- Codex or other bases as rotation targets. Back when a mission asks for it.
- Buying, adding or signing in accounts: Settings > Profiles does that today.

## Must not
- Write a token, a key, an email or a home path in the repo, the ledger or the config.
- Touch `~/.claude`, `~/.local/bin` or `~/.claude/settings.json`.
- Move a lead in the middle of a turn.
- Change the ledger format or the command output of the bash CLI.

## Verify
- `cd app && bun run check:plain`: tinker check OK, with tests for each exit of the usage read and the pick.
- `bun test test/rotation.test.ts`: the pick and the move, on a fake port with accounts in and out.
- Live, on the smith daemon, with two signed-in accounts: Settings > Profiles shows both with their usage (screenshot).
  A test lead on account A, with `switchAt` set below A's used %, moves to B after its turn; the timeline shows the
  provider switch (`evidence:` the screenshot and the timeline row).
