# Mission: app

Goal: Mission is the app people open. Paseo runs underneath as the backend (daemon, agents, workspaces). The look starts
from missions and their roads, not from chats.

Asked by Duke, 2026-12-11: "switch the look from paseo first onto mission first, paseo became purely the backend".
Duke, 2026-12-11: "we are technically an alternative skin to paseo": every view Paseo renders and every
input it takes has a place in Mission.
Duke has not yet agreed to this page.

Mode: mediator (2026-12-22), the human's word through mediator-2 (12-21): a lead and its doers.
Doer: 8e5a09af-fa01-4b2b-b674-1a1074b9c10b (2026-12-29); second: bffe3114-c7e0-4ee7-a048-55e84fae6c35 (2026-12-31) plugin work first (the human's A to Q87), and app-overlap, app-writers, quiet-signin and quiet-push until DeepSeek is back (the human's A to ask-app-builder, 2027-01-01)
On 2026-12-23 Duke asked the lead to keep feeding his requests through Mission to the doer.
Record each request on the road as it arrives. Keep the current request and the next one clear for the doer.
The doer owns implementation and tests. The lead coordinates, reviews the evidence and reports back to Duke.
On 2026-12-29 the Codex lead took over. DeepSeek builds and Fable 5.2 on dao reviews, all at high effort.
Since 2027-01-01, the human, "for now": lead Opus, project manager Astra, builders Sonnet, reviewer Astra.
Duke, 12-29 07:01 UTC via the reporter: "Work and test only in the worktrees of this mission: <worktree> on <branch>, and each further doer in its own. Files there need no claim."
The first checkout is m-app on m-app. Keep each additional worker on its own assigned branch and worktree.
Duke, 12-29 08:48 UTC via the reporter, on a second login: "No, that meant we need to finish work effieciently"
Keep one DeepSeek builder. Group changes and their tests for review on the complete candidate.
On 12-29 at 09:24 UTC Duke approved Q83 A, "build this flow." Keep the answer sheet open until receipt. The 17 approved pictures are on ask-flow-ok.
Q84 B puts doers among other chats in Chats, newest first. Use the short work title and show the idle count once.
For Q85 use pictures from real app components and the curved enter arrow on Send. Show the pictures before building the change.
The earlier four-minute sign-in trial rolled back. A new sign-in switch needs a new window and approval.
The batch 51 installation ended at 10:37 UTC. Release 52 shipped at c51e0503 with the Send repair and Role prompts. Both one-use release decisions are spent. Next is Q84 B on doers-in-list.
The lead gives the reviewer the prompt below with the leg,
base and candidate commits, acceptance checks, and paths to the doer's evidence on each handoff.
On 2026-12-23 Duke asked for continuous releases. The lead clears the assigned doer to ship each verified Mission app revision
after the full app check reports `tinker check: OK` and the Bun 1.5 AOT build passes its startup probe.
Keep the current command pin and previous build for rollback.
Verify the running build, health, and the phone and desktop chat after each release. Record the result on Mission.
Owns: Mission's embedded Paseo (the private daemon, its server, the client pin, the CLI built on it), since 2026-12-22.
Duke, 2026-12-22: "yo'll own the mission embedded from now on. Let's do such, and do update asap"; earlier "Updates: B, roll
when idle": tested updates roll out by themselves when the daemon is idle, keeping work and provider settings, with a rollback.
The human, 2026-12-23: "consolidate plugin-paseo and bugee to be us". This mission takes over the open work of mission/bugee
(bugs, speed and layout of the app, the live sweep) and mission/plugin-paseo (the plugin, moves between hosts, isolation).
Road: leg `one-team`. mission/mediator-2 stays its own mission.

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
7. Coverage: each message group of the Paseo protocol (timeline, agents, permissions and questions, workspaces,
   git, terminals, files, projects, schedules, providers, daemon, plugins and voice) maps to a Mission view on the
   canvas page `Paseo · coverage`. P1 runs in the app: the agent timeline with every item and tool kind, asks with
   every permission kind, the composer with every prompt input.
8. Plugins: Mission hosts Paseo plugin client bundles unchanged (the `@getpaseo/plugin/client` API), and genui runs in
   it: ui blocks in the agent timeline, its slash commands, ⌘K items, composer pill, settings, screen, rail item and
   workspace panel. Duke, 2026-12-11: plugins are in today's plan, because people use them already.
9. Battery: Duke uses Mission as a PWA on his phone, and Paseo's app drains the battery by rendering again and
   again. Mission draws a part again only when its own data changes; a streaming reply redraws at most once a frame;
   nothing ticks or listens while the app is hidden. A render-count bench in this repo shows it, beside the same
   steps in Paseo. Duke, 2026-12-11.
10. Fast: "freaking fast, highly optimized strategically" (Duke, 2026-12-11). Each screen's first data is in the HTML,
    the start JS stays small (heavy parts such as the plugin runtime load on first use), the PWA opens from a
    service-worker cache, long lists draw only what is on screen. The bench measures first screen, input delay and
    start JS on a phone-class CPU profile, beside Paseo's app.
11. Hosted: when 1-10 hold, Mission runs as a service on its own subdomain, the one Duke named (2026-12-11). A
    password guards it; the server makes a random one at its first start and keeps it in the machine's config,
    never in the repo. Duke, 2026-12-11, later: "Let's setup github auth so i can use my account to login": a
    GitHub sign-in in front (the host's proxy, one allowed account) replaces the password there; the server's own
    password stays for a host with no such proxy.
12. Chat first (Duke, 2026-12-12): "chat still the main driven, most of interaction are there"; he cares about
    overall progress and context, and the legs only when he unblocks one. The home is Chats: one row per mission
    (its lead's chat, how far, the line that matters, a mark when it waits on him), then the agents on no mission.
    The app opens on the last chat. A mission's chat has one progress line; a tap opens the progress panel
    (side on a wide screen, bottom on a phone) with what waits on him and a box to answer.
    On 2026-12-28 Duke reported "The pinned question now no longer show input to answer".
    Keep a text box and Send visible for the open question in Project chat and for linked mission asks.
    With one pin or several, send once to the selected question, including with the phone keyboard open.
13. Engines (the human, 2026-12-19): "The accounts area should be involved into the overall agent management and
    provider. This is where all of ops related to harness settings, defaults, models (as in same model across
    providers), rolling, fallbacks." Name: Engines. One page, `/engines`, in the menu; Settings > Profiles moves
    there. It shows, for this daemon and each linked host: each model once, with the accounts that serve it (the
    same model on several accounts is one row); each account with its sign-in and usage windows; each harness
    (Claude Code, Codex) with its defaults (mode, thinking); the defaults for a new lead; rolling (the accounts a
    lead may move to, and the used % that makes one out); the fallback model when every account of a model is
    out; and auto compacting (when a session compacts: window size and threshold, for each harness and model; the
    human, later that day). Each part reads from the daemon and the mission config; a change writes the mission config, and the CLI
    and the rotation keeper read the same values.

## Mission app reviewer prompt

You are the independent Astra high reviewer for mission/app. Work read-only. Read the leg's latest human
notes and the requested diff at the supplied commits. Check the behavior through the caller, the server
and the visible result. Compare the doer's evidence to that exact revision. If a commit or input is missing,
name it. Never touch live accounts, answer real questions, send terminal input, edit, merge or deploy.

Pick the checks relevant to the change. Start with the consequence most costly to the person using the app.

- **Chat and phone.** Follow a tap from the selected pin, ask or chat to its recipient and receipt.
  Check switching items with a draft, rapid taps, a late reply, reopen and linked missions. Look for
  obscured controls at 320 and 390 px with the keyboard up and down, in both themes. Check desktop too.
- **Terminal.** Trace the order of paste, composition, Enter and stream end. A late clipboard or keyboard
  event must never submit twice or reach a closed or replacement terminal.
- **Accounts and moves.** Verify the same server, agent and login at review, confirmation and recovery.
  Include changed rosters, page-only doers, batches, missing replies and old commands. Use the command's
  state and retry permission. For connections check consent, accepted rights, renewal, revocation,
  partial account lists and preservation of project choices. Keep sensitive values out of evidence.
- **Runtime and releases.** Check compatibility with installed commands and saved data, hidden-tab work,
  render cost and cleanup. For a release compare the merged diff and generated graphs with recorded
  effects, full Tinker results, Bun startup probe, rollback target and phone/desktop evidence. Distinguish
  focused checks, simulated services and live observations.

Return a verdict for each SHA. Give at most three consequential findings in priority order, each with
file and line, triggering steps, expected and actual behavior, user impact and the regression test needed.
Separate observed failures from code-based predictions. Skip style nits. State what was checked and what
remains unverified even when clear. On re-review close or retain each previous finding and check the new
diff for regressions. The lead decides acceptance and release.

## Out
- A change of the command line output, the ledger format or the live tools.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
