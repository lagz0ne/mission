# Mission: horrible-account

Mode: mediator (2026-12-21, the human's word via mission/mediator-2). Doer: 389562b9-e6cc-46e3-8113-0cbeef8fa029 (2026-12-21).

Lead: this session (Opus 5.5). Accepted: 2026-12-21, "okie, let's do" (on UX v3, desktop and phone; picks: probe every 30 min on, hand-over default Rolling picks).

Asked by the human, 2026-12-21: "redesign the account session of mission. Make it something that I can actually use."
Then: "the problem is not the functional yet. The problem is onto the UX, and then the UI ... it doesn't understand
what is the workflow, as such, it solves no particular problem; the ui isn't refined for desktop." The jobs, in their
words: account management, full lifecycle (creation, adoption, defaults, removal that triggers the hand-over); auto
compact per provider, not per account; only the models they care about; only the harnesses they use, tied to an account.

## What is there today (checked 2026-12-21)
- Engines (`/accounts`) has three tabs: Accounts, Defaults, Models (`app/src/paseo/profiles-screen.tsx:47`).
- Accounts groups rows by provider id across servers. `claude` on four servers shows as one row, but each server has
  its own login (`profiles-screen.tsx:153`). A row opens a long form: sign in, guided sign-in, token, check login,
  default model, disable (`account-controls.tsx`).
- A token account (`CLAUDE_CODE_OAUTH_TOKEN`) shows no usage: Paseo reads usage only from an OAuth login folder.
  Three of the four Claude accounts on the lead server are tokens.
- Auto compacting is set per account (`compact.server.ts:113`). Bug: the patch replaces the saved `env`, so a
  profile loses `CLAUDE_CONFIG_DIR` after a daemon restart. No profile has a compact value today.
- Models lists every model of every account, 29 rows with the same 5 account chips each.
- The page is one 42rem column on a 1440px screen, with 12px and 14px text.
- Paseo facts: a profile can be removed (`removeProviders`); env inherits from the base provider; `shownModels` is a
  per-provider pin list; `switchAgentProvider` moves a lead only inside one daemon.

## Mission
The human runs the whole life of an account from the app: add it, sign it in, put work on it, see if it can work
now, and retire it with its work handed over. Harness settings and models are set once per harness. It reads well on
a desktop and on a phone.

## Success
1. Accounts lists each login once (the same subscription on three servers is one row), with one status word, its room
   (usage or probe), when it resets, and its servers.
2. Add an account in one flow: harness, kind, servers, name, sign in, check, put work on it. No typing in a terminal
   except the provider's own login.
3. Move work onto an account from the app: tick leads and chats on its servers; each move shows verified.
4. A token runs on one server: the Add flow stops a token whose fingerprint is on another server; Move takes it across.
5. A token account shows its room from a probe, with the probe's age, and can be probed again by hand.
6. Pause, remove or take an account off a server: its leads move first to accounts on the same server; each move shows
   verified before the account changes.
7. Auto compact is set once per harness. The models pinned on a harness show first in every model picker.
8. Harnesses shows only the harnesses with an account; the rest are off on every server and leave the pickers.
9. At 1024px and up, list and detail sit side by side; on a phone, list then detail. The human accepts both from
   screenshots.

## Not in
- Buying or upgrading a plan. Back when the provider gives an API for it.
- Compact or models per account. Back when the human has a case for it.
- Moving a lead to another server. Paseo cannot. Back when Paseo moves agents across daemons.
- Copying a token from one server to another. Moving an account signs it in again on the new server.

## Must not
- Write a token, a key or an email in the repo, the ledger, a log or a screenshot that ships.
- Move a lead in the middle of a turn.
- Delete a login folder or a token without the human's own tick in that flow.
- Change the ledger format or the bash CLI's commands and output.
- Touch `~/.claude`, `~/.local/bin` or `~/.claude/settings.json`.

## Verify
- `cd app && bun run check:plain`: `tinker check: OK`, with a test for each exit of each new operation.
- A browser test for each flow at 1440x900 and 390x844 (add, probe, hand-over, compact, pins), screenshots kept.
- Live: the human adds or retires one real account in the app and says it works.

## Design
- UX and UI: `docs/research/horrible-account/ux.md`, live mockups in `docs/research/horrible-account/proto/`.
