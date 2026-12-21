# Accounts, redesigned: the UX

Mission: `docs/missions/horrible-account.md`. Mockups: `proto/index.html` (desktop and phone side by side).
Names in the mockups are made up: servers `home`, `build`, `lab`; no real login.

## 1. Words

| Word | What it is |
|---|---|
| Account | One login on one harness, on one server. "Claude · longterm on build". |
| Kind | How an account signs in: **Subscription** (browser login, usage known), **Token** (long-term token, usage unknown until a probe), **API key** (pay per use, no limit windows). |
| Harness | The agent program an account runs: Claude Code, Codex, OpenCode, Antigravity. Paseo calls it a base provider. |
| Server | One Paseo daemon: this server or a linked host. |
| Room | What an account can still do now: 100 % minus its fullest window. |
| Status | One word for each account: **Ready**, **Low**, **Out** (until a time), **Signed out**, **Paused**, **Not checked**. |
| Rolling | The ordered accounts that new leads on one server take. A lead whose account is out moves to the next one. |
| Hand-over | Leads and chats of one account move to other accounts on the same server, each after its turn. |
| Probe | A tiny request that asks the provider how full a token account is. |
| Pin | A model you use. Pinned models come first in every model picker. |

## 2. The jobs

The page today shows data. It does not lead to a job. Each job below is a path with an end.

| # | Job | How often | Today | New |
|---|---|---|---|---|
| J1 | Can my work run now? Which account is out, until when? | Daily | Meters on some rows; tokens show nothing | Status word and room on every row; probe for tokens |
| J2 | Add an account | Monthly | A name field, then a long form | One flow: harness, kind, server, sign in, check, use |
| J3 | Put work on an account (adopt) | Monthly | Edit the mission config by hand, or Defaults tab | "Use for" on the account: rolling place, default for chats |
| J4 | Fix an account that is signed out | Weekly | Find the row, open it, pick one of three sign-in forms | One button on the row: Sign in again |
| J5 | Retire an account (pause, remove, move) | Monthly | Disable only, with a raw select | Hand-over flow, then pause or remove |
| J6 | Tune a harness: auto compact | Rare | Per account, 5 forms, a save bug | Once per harness, all servers |
| J7 | Choose the models I use | Rare | 29 rows, all equal | Pin a few on the harness; pickers show pins |
| J8 | Set what a new lead runs on | Rare | Defaults tab, far from accounts | One line above the accounts, opens in place |

## 3. Rules of the design

1. **The account is the entry.** One row is one login. `claude` on three servers is three accounts: "Claude · home",
   "Claude · build", "Claude · lab". Today these fold into one row and hide which login is out.
2. **The server is the frame.** Accounts sit under their server. Sign-in, rolling and hand-over happen on one server,
   because a login and a lead live there. Each server head says where its new leads go.
3. **Health first.** Each row answers one question: can it work now? One status word, one meter (or probe result),
   and the reset time. Lead and chat counts sit on the right.
4. **The fix sits on the row.** Signed out: "Sign in again". Token not checked: "Probe". Out: "Resets 15:00".
5. **No work is dropped.** Pause and remove always pass through the hand-over when the account has work.
6. **A setting lives with its owner.** Compact and pins: the harness. Default model and thinking: the account.
   Rolling: the server. New-lead model, mode, thinking: one line on top.
7. **Desktop is not a wide phone.** Desktop: list and detail side by side, flows in a dialog. Phone: list, then a
   detail page, flows in a full sheet. Text 14px, rows 52px or more, numbers in tabular digits.

## 4. Screens

Engines keeps its place on the rail. It gets two tabs: **Accounts** and **Harnesses**. Defaults and Models go away:
their parts move to their owners (rule 6).

### Accounts
- Top line: "New leads: Opus 5.5 · auto · thinking medium · 400k". Click opens it in place.
- Filter: All servers or one server; a search box on desktop.
- Server groups. A head: server name, online state, rolling line ("New leads → longterm → tripglobal · moves at 95 %").
- Account rows: harness mark, name, kind tag, status word, room meter, reset time, leads and chats.
- Desktop: the detail pane on the right shows the chosen account. Phone: a tap opens the detail page.
- Account detail, top to bottom: head (name, harness, kind, server, status, main action); Room (windows, or probe
  with its age); Work on it (each lead and chat, a link); Use for (rolling place on this server, default for new
  chats); Defaults (model from the harness pins, thinking); Sign-in (sign in again, replace token, check login);
  Pause, Move to another server, Remove.

### Harnesses
- In use: one card for each harness with an account. Desktop: list and detail; phone: list then page.
- Harness detail: accounts on it (by server); My models (pins, order, one default); Auto compact (window, at %, or
  off), with each server's state ("set on home, build; lab offline").
- Not used: a fold with the rest (Copilot, OpenCode, Antigravity, ...). "Add an account" there starts J2 with that
  harness chosen.

## 5. Flows

### J2 Add an account (dialog on desktop, full sheet on phone)
1. **Harness.** Harnesses in use first, the rest below.
2. **Kind.** Subscription, Token or API key, each with one line on what you get (usage shown, probe only, pay per use).
3. **Where and name.** One server. Note: "A login lives on one server. To use it on another, move it." Name, with
   the id it makes (`claude-tripglobal`).
4. **Sign in.** Subscription: the guided login (link and code in the dialog; a terminal only as the fallback).
   Token: "Make one" opens `claude setup-token` on that server, then paste. API key: paste.
5. **Check.** Login check and a first probe. Pass shows the room. Fail says why and keeps the step.
6. **Use it.** Add to rolling on that server (pick a place), make it the default for new chats there, or "Not yet".

### J5 Retire: pause, remove or move (dialog on desktop, full sheet on phone)
1. **What runs on it.** Its leads and chats, each with working or idle.
2. **Where they go.** "Rolling picks" is the default and says the pick for each one. Or pick one account for all, or
   one for each. Only accounts on the same server that are Ready or Low are offered.
3. **Confirm.** "Each moves after its turn ends. The new account starts cold: its first turn reads the whole
   context again." Remove adds one tick: "Also delete the login on build" (cannot be undone).
4. **Progress.** Each line: Queued, Moving, Moved (verified). The account pauses or goes only when all are verified.
   A failed move keeps the account as it was and says which lead.
- **Move to another server** = hand-over and remove here, then J2 on the new server with name and kind filled in.
  The token is never copied: it is pasted or made again there.

### J1 Probe a token account
- A probe runs when you press Probe, when a lead starts on the account, and every 30 minutes while the account is in
  rolling. It shows "Room 62 % · probed 4 min ago". A turn that hits the limit marks it Out until the reset it names.
- To check in build: read `anthropic-ratelimit-unified-*` headers from a 1-token request with the token. No code
  reads them today.

### J6 Auto compact (on the harness)
- One form: window (k tokens), at %, or Off. Save writes it on the base provider of each server
  (`agents.providers.claude.env`), so every account of that harness inherits it. Each server shows its state.

### J7 Pins (on the harness)
- All models of the harness, with a pin on each. Pinned ones go to the top; drag to order; one star for the default.
  Save writes `shownModels` on each account of the harness. Pickers show pins, then "All models".

## 6. States to draw
Loading; a server offline (its accounts keep their last state, grey, with the time); usage not readable; probe
failed; all accounts on a server out ("New leads wait until 15:00"); no accounts at all (empty state with Add).

## 7. Open points for the human
- Probe every 30 minutes costs a tiny part of the plan. Pick: on (only for accounts in rolling).
- Hand-over default: "Rolling picks" or "one account for all". Pick: Rolling picks (it already knows room).
