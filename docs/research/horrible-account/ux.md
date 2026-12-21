# Accounts, redesigned: the UX (v3: v2 plus a phone layout)

Mission: `docs/missions/horrible-account.md`. Mockups: `proto/index.html` (desktop and phone side by side).
Names in the mockups are made up: servers `build`, `This server`, `lab`; no real login.

v2 (2026-12-21, after the human's review "not all the ux served"): v1 made the server the frame and each server's
login its own account. The human asked the reverse: the account is the entry, the server is the flow.

## 1. Requirements and where each is served

| # | The human's requirement (12-21) | v1 | v2: where it is served |
|---|---|---|---|
| R1 | Accounts: full lifecycle | partly | Add, put work on it, defaults, servers, pause, remove (sections 5.1 to 5.6) |
| R1a | Creation | yes | Add flow: harness, kind, servers, sign in, check, put work on it |
| R1b | Adoption: get missions and sessions to use it | stub ("Pick…") | Flow "Move work here": tick leads and chats on its servers, then move (5.2); rolling place; default for chats per server |
| R1c | Configure defaults | yes | Account Defaults: model (from pins), thinking; the same on all its servers |
| R1d | Removal triggers the hand-over | yes | Every remove, pause, take-off and move passes through the hand-over (5.5) |
| R1e | Each provider has its own nature | no | Nature table per harness and kind (section 4); the Add flow and the account show it |
| R1f | A long-term token shows no usage: probe | yes | Probe on the account; age of the result; a probe every 30 min in rolling (pick) |
| R1g | One token must not be used on two servers | no | Token fingerprint: the Add flow stops a token that is on another server; Move is the way |
| R1h | The account is the entry; per server is the flow | inverted | The list holds accounts (one per login); its Servers section adds, signs in again, takes off, moves |
| R2 | Auto compact per provider, not per account | yes | Harness > Auto compact, saved on the base provider of each server |
| R3 | Models: only the ones I care about | yes | Harness > My models: pins and one default; pickers show pins first |
| R4 | Harnesses: only the ones I use, tied to an account | partly | A harness shows once it has an account; the rest are off on every server, so they leave the pickers |
| R5 | Refined on desktop, also on a phone | yes | List and detail side by side at 1024 px and up; list, then detail, on a phone |

## 2. Words

| Word | What it is |
|---|---|
| Account | One login: a subscription (one person and plan), a long-term token, or an API key. The entry of the page. |
| Kind | How an account signs in: **Subscription**, **Token** or **API key**. |
| Harness | The agent program an account runs: Claude Code, Codex, Muse Code, ... Paseo calls it a base provider. |
| Server | One Paseo daemon: this server or a linked host. |
| Servers of an account | The servers where its login is signed in. A subscription can sit on many and shares one room. A token sits on one. |
| Room | What an account can still do now: 100 % minus its fullest window. It belongs to the account, not to a server. |
| Status | One word: **Ready**, **Low**, **Out** (until a time), **Signed out**, **Paused**, **Not checked**. |
| Rolling | One ordered list of accounts. A new lead takes the first one with room that is signed in on its server. |
| Hand-over | Leads and chats move to other accounts on the same server, each after its turn. |
| Probe | A tiny request that asks the provider how full a token account is. |
| Fingerprint | A short hash of a token. Mission keeps it, never the token, to find the same token on two servers. |
| Pin | A model you use. Pinned models come first in every model picker. |

## 3. Rules of the design

1. **The account is the entry.** One row is one login. The same subscription on three servers is one row with three
   servers and one room. Paseo knows who a login is (Claude: account and organization; Codex: account id).
2. **The server is the flow.** Sign in, sign in again, take off, move and hand over happen on one server of the
   account, because a login file and a lead live there. A lead never changes server.
3. **A token runs on one server.** The fingerprint stops the second one. Move is the only way to another server.
4. **Health first.** Each row: status word, room bar, reset time, its servers, its work.
5. **The fix sits on the row.** Signed out: "Paste a new token". Not checked: "Probe now". Out: "resets 15:00".
6. **No work is dropped.** Pause, remove, take off and move always hand over first.
7. **A setting lives with its owner.** Compact and pins: the harness. Model and thinking: the account. Rolling and
   the new-lead model: one line on top. Default for new chats: each server of an account.
8. **Desktop is not a wide phone.** Desktop: list and detail side by side, flows in a dialog with steps on the left.
   Phone: list, then a detail page, flows in a full sheet. Text 14 px, rows 56 px or more.

## 4. The nature of each harness and kind

| Harness · kind | Signs in | Usage | Servers | Ends |
|---|---|---|---|---|
| Claude Code · Subscription | Browser login on each server | Read by Claude: 5 h and week | Many: one plan, one room | Renews by itself |
| Claude Code · Token | `claude setup-token`, pasted once | Not shown: a probe reads it | One only | About 1 year |
| Claude Code · API key | Console key, pasted | Spend, no limit windows | Many | When revoked |
| Codex · Subscription | ChatGPT login with a device code | Read by Codex: 5 h and week | Many: one plan, one room | Renews by itself |
| Codex · API key | OpenAI key, pasted | Spend | Many | When revoked |
| Muse Code | `muse login`, or `META_API_KEY` | Read by Muse | Many | Renews / when revoked |
| Antigravity, others | Unknown: check when the first account is added | Unknown | Unknown | Unknown |

The Add flow shows the row of the chosen kind. The account shows it under "How it works". The harness shows all its
rows.

## 5. Screens and flows

Engines has two tabs: **Accounts** and **Harnesses**. Defaults and Models go away; their parts move to their owners.

### 5.0 Accounts (the list)
- Top line: "New leads run Opus 5.5 · auto · thinking medium · 400k" and "Rolling: longterm → tripglobal · move on at
  95 %". It opens in place: model, mode, thinking, window, the rolling order and the %.
- Filter: harness chips (only harnesses in use) and "On any server / On build / ...".
- Groups by harness, with a link to its harness settings. A row: kind mark, name, kind tag, rolling place, status
  line, its servers as chips (dashed: signed out or offline), room bar, leads and chats.
- Detail (side pane on desktop, page on phone): Room; **Servers**; Work on it; Use for; Defaults; How it works;
  Retire.

### 5.1 Add an account (6 steps)
1. Harness. Harnesses not used say "Off now: turns on with this account".
2. Kind, with its nature row.
3. Servers and name. Token: one server (radio). Subscription: one or more (checkboxes). Offline servers wait.
4. Sign in. Subscription: link and code in the dialog, one server after the other. Token: "Make one" runs
   `claude setup-token` on that server, then paste. A token whose fingerprint is on another server stops here.
5. Check: login, room (usage or probe), "not on another server", models. A login Paseo already knows (same person)
   joins that account instead of making a new one.
6. Put work on it: rolling place, default for new chats, and the same picker as 5.2.

### 5.2 Move work here (adoption, 3 steps)
1. Pick the work: leads and chats on other accounts of the same harness, on the servers of this account. Ticked at
   first: work on accounts that are Out, Low or Signed out.
2. Confirm: count, cold-cache note, "also put it first in rolling".
3. Move: each line Queued, Moving, Moved (verified).

### 5.3 Put on another server (subscription, 3 steps)
Server (free and online ones) → sign in there → check it is the same login. A different login: offer a new account.

### 5.4 Take off a server / Move a token
- Take off: hand-over on that server only (5.5), then sign out there. The account stays on its other servers.
- Move a token: hand-over on its server, remove it there, then paste it on the new server; the same fingerprint lets
  it in.

### 5.5 Hand-over (pause, remove, take off, move: 4 steps)
1. What runs on it (on the chosen servers).
2. Where it goes: "Rolling picks" (default), "One account for all", "Each its own". Only Ready or Low accounts on the
   same server are offered; the rest are named with why. Little room left: a red note before the table.
3. Confirm: "moves after its turn; the new account starts cold". Remove and take off add one tick to delete the
   login there (cannot be undone).
4. Progress per line. The account changes only when every move is verified.

### 5.6 Probe a token account
On "Probe now", when a lead starts on it, and every 30 minutes while it is in rolling (pick). "71 % room · probed 4
min ago". A turn that hits the limit marks it Out until the reset it names. Build: read
`anthropic-ratelimit-unified-*` headers from a 1-token request; nothing reads them today.

### 5.7 Harnesses
- In use: one card per harness with an account. Not used: a fold, "off on every server", with "Add an account".
- Harness detail: My models (pins, order, star), Auto compact (once, all servers, each server's state), How its
  accounts work (the nature rows), Accounts on it.

### 5.8 The phone (390 px)
The phone is its own layout, not a smaller desktop. One job a screen. The thumb reaches the main action.
- **List.** "Needs you" sits on top: each signed-out or not-checked account, with its fix button in the row.
  Under it, one line says where new leads go; a tap opens a sheet. One chip row filters by harness and server.
  Each account row has 2 lines; its room bar is the row's bottom edge.
- **Account.** A top bar with back. A room card. Servers: one row each, "⋯" opens a sheet with that server's
  actions (sign in again or replace token, new chats start here, move work here, take off or remove).
  Work: the first 3 leads and "All N". Settings: one list; each row opens its own page (Use for, Defaults,
  How it works, Pause or remove).
- **Main action.** One full-width button sticks to the bottom (sign in, paste a new token, move work here).
- **Steps.** A dialog fills the screen. A bar shows the step. Back and Next are full width at the bottom.
  Tables turn into stacked rows.
- **Harnesses.** In-use list, then "Not used (N)". The detail page keeps pins, auto compact and nature.

## 6. States to draw
Loading; a server offline (its logins keep their last state, dashed chip, a note under the list); usage not
readable; probe failed; all accounts out ("New leads wait until 15:00"); no accounts at all (empty state with Add);
nothing to move (5.2 empty state).

## 7. Open points for the human
- Probe every 30 minutes for token accounts in rolling. Pick: on.
- Hand-over default. Pick: "Rolling picks".
