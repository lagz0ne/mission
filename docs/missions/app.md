# Mission: app

Goal: Mission is the app people open. Paseo runs underneath as the backend (daemon, agents, workspaces). The look starts
from missions and their roads, not from chats.

Asked by Duke, 2026-12-11: "switch the look from paseo first onto mission first, paseo became purely the backend".
Duke has not yet agreed to this page.

## Kept true
- Built on Tinker (`@tinkered/core`, `@tinkered/react`, `@tinkered/bun`); `tinker check` says OK.
- shadcn on Base UI with current tokens (oklch). One theme, Mission's own, in light and dark.
- Designed in doop first, and atomic: tokens, then atoms, molecules, organisms, then screens. A screen is made of
  components, never drawn inline.
- Fast: the smallest slice that runs, then grow. One small commit for each change.
- The command line, its output and the ledger format do not change.

## Done when
1. Brand: a logo (mark and word) and a shadcn theme in light and dark, in `app/brand/`. Duke picks.
2. The doop canvas `mission · App` holds the tokens, the atoms, molecules and organisms, and three screens: Board,
   Mission (road and ledger), Asks. Each frame passed a screenshot review.
3. `app/` runs: Tinker, shadcn and the theme. The Board screen shows the real board from the ledgers and Paseo.
4. The Mission screen: the road, each leg with its notes, each stream with its check.
5. Asks: what waits on the human, answered from the app; writes go through the same commands.
6. Paseo is only the backend: the app talks to the daemon for agents and sessions, with no Paseo app open.

## Out
- A change of the command line output, the ledger format or the live tools.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
