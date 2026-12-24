# Accounts rehearsal

From `app/`, run the following with the workspace's Bun and Node.

```sh
bun run build:one-place
node node_modules/.bin/vp preview --config preview/vite.config.ts --host 127.0.0.1 --port 4173
```

Open <http://127.0.0.1:4173/accounts>. For a shareable link, serve only
`app/dist/one-place/` at a site root with an HTML fallback to `index.html`.
The other dock tabs lead back to Accounts. The preview has its own router and
no Mission transport. Use the sample selector or `/accounts?state=dead`.
Try Cedar → Move its work, change the first destination to Harbor, then rehearse.
In Machine away, try Stop using it → Remove sign-in and settings everywhere.

## What the option reads

The normal app keeps both pages unless its server starts with `APP_ONE_PLACE=1`.
For local development the Vite process also needs that variable. The built app
gets it from the server HTML. The separate sample build always uses fixtures.

The app joins login and usage reports, cached token results, CLI status, work,
linked machines, recorded checks and app defaults. Without a sign-in, prior
usage, successful check, credential or work, a tool belongs in Add. Missing
room or sign-in evidence prevents an all-clear. Room is a percentage of the
limiting window. A token count cannot be inferred. Offline inventory can be
incomplete. A server column can hold multiple profiles for one login.

The preview skips the account identity cache write and the app's scheduled
token probes. Rehearsals only compute local results. They never request a
sign-in, a fresh probe, a provider switch or a settings write. The external
controller is independent. This option does not stop it or change the
permissions of other app features.

## Draft data

`src/paseo/one-fixtures.ts` contains all sample accounts, work, machines and
scenarios. It also supplies the following proposals in the connected option.

- The three shared main profiles and their ordered fallback profiles. The role
  editor resets to these proposals. The app's existing lead, doer, allowed
  modes and reporter effort are shown separately. Running differences use
  known fields of visible jobs. Reporter effort alone cannot define a manager.
- Mission overrides. A partial profile at a role and position can inherit
  every untouched field. The disclosure starts closed. No mission is edited.
- Model pairs, the seven cases and automatic moves for all roles. Opus pairs
  with Astra. Sonnet pairs with `gpt-6.2-sol` for its everyday coding and
  speed focus in the Codex list. These are suggestions, with no guarantee
  that a given account offers either model.
- GitHub and Cloudflare connections, their scope, expiry and use, and the
  free machine comparison. A simulated comparison cannot verify credentials.
- Add, Move, Stop using, Check and Save are previews. Busy or unassigned work
  blocks removal. An unreachable machine remains outstanding.

## Which settings count

The controller inherits the launcher's config selection
(`server/controller.ts`, `cmds/mission.ts`). Its rotation keeper, heartbeat
and optional Codex watch reread that file (`server/lead-mcp.ts`).
The connected option shows the standard XDG config for this installation's
controller. A separately overridden controller would need to expose its
effective source. The page does not inspect processes. App-launched commands
inherit the app unit environment (`app/src/board/lifecycle.server.ts`).
Lead creation uses that command's config and passes it to local lead sessions
(`src/mission/lead-cmds.ts`). Existing assignments come from the agents.

## Current behavior behind the proposed cases

See `server/rotation.ts`, `src/mission/accounts.ts` and `src/mission/codex-watch.ts`.

- At the threshold or a turn limit, rotation works per host on eligible
  Mission leads. Running turns queue the switch. Errors or limit stops can
  move immediately. Ordinary idle leads stay put.
- Unavailable usage marks an account out. A failed heartbeat does so for ten
  minutes. Missing usage stays eligible behind known room and ahead of
  fallback. A dead token by itself does not guarantee an immediate move.
- Missing models have no special handling.
- Vendor failures have no dedicated retry policy. A reported unavailable
  status can already cause a move.
- Unreachable hosts have no automatic cross-machine rescue or prompt.
- When all accounts are out, a new lead gets the first reset or a sign-in
  explanation. A lead stopped on a limit can resume after reset, throttled
  to once per ten minutes.
- Recovery alone does not move work back. A fallback that runs out can move
  back. New work ranks available rolling accounts by room, then tries the
  first eligible fallback.

Ordinary same-family rotation keeps model and effort. Entering or leaving
fallback drops both even within one family, as does changing families. Mode
can translate between auto and auto-review when offered. A separate optional
weekly Codex watch can change the configured lead and move nonclosed Codex
leads and running, initializing or pending agents to Claude. It has no
automatic return at reset.
