# Handoff: app

Written 2026-12-11 by paseo-863273b. Repo: this repo. Mission page: `docs/missions/app.md`.
Leads so far: paseo-863273b (generation 1). Do not resume it.

## Goal
Mission is the app people use; Paseo is only its backend. Swiss, compact, fast, kind to a phone's battery.
Stack: shadcn + @tinkered/core + @tinkered/react, in `app/`.

## Release 5 (2026-12-24)
- Live build `2026.12.24-0657` is `c3c30707`. Merge `a1838279` has the same app tree. Project rows show
  running and waiting counts and Project chat state. Linked chats read helpers, jobs, files and commit cards
  on their own server. A lost Home creation reply locks Start so a retry cannot create a second lead.
- Next up on `mission-app/next-8` (`45f06c44`): Scratch dialog, linked attachments and worktree guards,
  and scheduled token checks. Only the live service should set `APP_TOKEN_PROBES=1` in production.
  Coordinate with mediator-2 on `mission-app/roll-token-room` (`3f931ec5`) before changing the command or
  controller. Check the `roll-token-room` leg for approval before changing the daemon environment or restarting it.

## Done
- Brand and theme (4f0b498, 68e3ca2), app shell and frame (9e31733, b8b321e).
- Plugin host (2ff928b): Paseo plugins run unchanged; approval per plugin on the device; Rail, palette,
  plugin screens and settings.
- Agent chat (641a4f2): /agents and /agents/<id>; genui's transformers and renderers in the timeline;
  slash commands; composer pills. Stream events drawn once a frame; a hidden tab follows nothing.
- One start chunk (ef2c7d9): start code 196.6 KB gzip by `tinker check`, one request.
- Plugin panels and workspace slash commands (dd445be, 7641275).
- Board live (e9452fc): the Missions list from the real ledgers as they change (folder watch +
  remoteData), each lead from Paseo labels.
- Mission sheet (aa93608): `/?m=<project>/<slug>`, every leg with goal, notes, streams; lead composer.
- Asks: /asks lists every ask leg; an answer goes on the leg as a `human:` note (the line
  `mission note` writes, by human), then to the lead when one runs.
- Paseo only the backend (6dd758f, d512c27): the page reaches Paseo through Mission's server only.
- Coverage P1 (Done when 7): permission asks of every kind in the chat and /asks (34a85f4); every
  timeline item and tool kind (6e898cd); the composer: stop, images, steer and queue (Ctrl+Enter),
  mode/model/thinking/features, the agent's own / commands (4b909a1, c53f374, 043f8c7, 1576459).
  The map is the canvas page `Paseo · coverage` (canvas `mission · App`).
- Agent actions (62821da): new agent from the agents' bar; rename and archive from the chat's menu;
  rewind beside each human message. Fork, search, resume, import, labels are P2 (leg note 12-11 16:54).
- Start code 174.8 KB (c23fb5b): Base UI's tooltip is not start code; the rail names places in CSS.
- Bench (Done when 9, 10): `app/scripts/bench-app.ts` opens one agent's chat in Mission and in Paseo's own web
  app (Chromium, 4x slower CPU, phone viewport), types, sits shown, hidden, comes back, opens again; median of N.
  Targets are machine facts in `$XDG_CONFIG_HOME/mission/bench.json` (urls, a text that shows the chat is drawn).
  Paseo's app needs a same-origin websocket proxy to its daemon (the daemon refuses other origins); the one
  used is outside the repo (work folder `bench/serve-paseo.ts`).
- Speed (Done when 10): text files gzipped (3aaca75); shown again, the chat reads only what came after its
  cursor (f8fe158); manifest and service worker, `scripts/check-sw.ts` proves the second open and an open
  with the server down (2781438, 5e351aa); each screen's first data in its HTML (48b062a). Long lists:
  `content-visibility: auto` on rows and chat lines (no layout or paint off screen).
  Bench, median of 5, Lighthouse's phone profile, rough: chat ready 2.6 s vs Paseo 38.3 s (cached 1.8 vs 8.8);
  start JS 176 KB vs 4 MB; hidden 10 s: 0 React commits vs 5. Numbers in the bench leg's notes.

- Sign-in gate (3164897): a built server makes a random password at its first start (APP_PASSWORD_FILE,
  default the user's config folder, mission/app-password, mode 600; it prints the path, never the password);
  HMAC-signed cookie, 30 days; screens go to /login, socket calls are refused without it.
  `scripts/check-gate.ts` proves it on the built server. HOST sets the listen address (c9422d1).
- Hosted (Done when 11): the hub runs the built server as a user service on its own subdomain behind a GitHub
  sign-in proxy (one allowed account); the app's own gate is off there (APP_GATE=off). Service, restart command
  and the proxy are in the hub's answer to the request (`hubq mine --from mission`). A signed-out open from the
  worker's cache goes to the sign-in (5c08c66).
- Chat first (Done when 12, 5355965): / is Chats (`src/chats/`), `/m/<project>/<slug>` a mission's chat with its
  progress line and panel, the board at /missions; the tab opens on the last chat (`shell.keepChat`, cmds/browser.tsx).
- Steps fold (chat-fold): two or more tool calls or thinking in a row show as one line ("4 steps · Bash, Read"); a tap
  opens them. `order` joins a run's ids with commas, `stepsOf` says the line (src/paseo/feed.ts).
- Socket compression: Tinker's ws.server already agrees permessage-deflate and deflates frames of 1 KB and more;
  `scripts/check-gate.ts` proves the built server agrees it with Chromium.
- Older items (older): a chat whose newest page has none of the agent's words reads back, a page of 80 at a time, until
  it has some (up to the 400 it keeps); "Show older" at the top reads the page before its first line (`follow`'s `back`,
  Paseo's `direction: "before"`). Lines read back raise what the chat keeps, so a new item does not trim them.
- Fork (fork): "Fork from here" under each of the agent's replies, as Paseo's app has it: the daemon's
  `buildAgentForkContext` (boundary: the reply's messageId; Paseo forks after an assistant reply, not a human message)
  gives the chat so far as one text attachment (about 100 KB at most, the daemon drops the oldest), and `createAgent`
  starts a new agent with the source's provider, folder, workspace, mode, model and thinking, that attachment and the
  prompt. Paseo writes the attachment into the fork's first message text: the chat folds the
  `<chat-history-summary>` part into one line above the prompt.
- Find in a chat (search): the search button on the chat's bar opens a find bar, as Paseo's find: the daemon's
  `searchAgentTimeline` (any case, user and agent messages, 200 matches a page, oldest first; read up to 5 pages)
  says where each match is (seq = the message's last seq); the newest shows first, arrows step, round at the ends.
  A match the chat has scrolls to the middle; an older one reads 80 items from it on (`after` the seq before it) and
  the chat is `away`: new items wait, "Back to newest" opens the feed again. Reading back to an old match could be
  thousands of items, so it is a window, as Paseo's app does. The words light up with the CSS highlight API
  (`marks` in src/paseo/find.ts: one Highlight, ranges change; no new nodes).
- Resume and import (resume): the agents' bar has Archived (/agents/archived: the daemon's `fetchAgentHistory`,
  archived only, newest archive first, 50 a page, `search` matches titles and prompts) and Import session. Resume is
  Paseo's Unarchive, which is `refreshAgent`: it unarchives and reloads the agent, which is listed again. Import reads
  `fetchRecentProviderSessions` (one folder about 4 s; every folder about 42 s here, so a folder is the way) and
  `importAgent` makes the agent; a session of an archived agent comes back as that same agent. Paseo's own Resume
  (copy `claude --resume <id>`) and "Resume agents after restart" (settings) are not this.
- Generative UI (genui): `tests/browser/genui.test.tsx` runs the plugin's real client bundle (0.3.3, as the daemon
  serves it, in `tests/browser/genui/`) through Mission's host. A plugin runs only after this browser allows it
  (Settings, kept in localStorage), so a reply with a `ui` fence and no plugin says where to turn it on. A reply the
  plugin draws keeps its fork (`ForkBar`). To refresh the bundle: `getPluginCatalog()` on the daemon, entry `genui`.
- Plugin look (12-14, genui-style, 9291958): the `react-native` a plugin gets has its parts dressed (runtime.tsx
  `dressed`, look.ts `dress`): corners become --radius unless they make a circle, monospace becomes --font-mono, outer
  text gets --font-sans. The theme's surface2 is --background (the ground), not --muted. The bundle stays Paseo's.
  Known: genui's Table is 2px wider than its box (two hairline borders on top), so its right edge is cut; plugin-side.
- Menu tint (12-14, menu-tint, 334c47e): a project's head in the side menu is primary: name, a faint primary band
  (bg-primary/5), a 2px primary edge on the left, its count at 60% (`projectHead` in src/chats/menu-groups.tsx).
- Own daemon (12-14, own-daemon, 0c394cb): with `"daemon": "own"` in the mission config (or MISSION_DAEMON=own) the
  server links to Mission's own Paseo daemon (`mission daemon`): the listen of `<home>/paseo.pid` (else
  `unix://<home>/paseo.sock`), with `<home>/local-credential` read at each connect (src/paseo/own.server.ts). Home:
  MISSION_DAEMON_HOME, the config's daemonHome, else XDG_DATA_HOME's mission-daemon/home, as cmds/mission.ts reads it.
  Without the word: PASEO_URL as before. This machine has no word yet: the switch is mission/embed's b-switch.
  Tinker: the client stays one `new DaemonClient` (a transportFactory for the socket): a client built in a ternary
  makes its subscribe callbacks plain functions. No static `node:` import in bridge.server/own.server: the browser
  tests import them.
- Phone feel (258baaa):
  - In a mission's chat, a swipe from the left (the finger goes right) goes back to all missions, and one from the
    right opens the progress panel (`src/chats/swipe.ts`). It moves only the transform, and `style.css` holds
    `[data-swipe]` still when the phone asks for less motion.
  - The dock is 45 px, and hidden in a chat.
  - A code fence is coloured when it names its language (rehype-highlight).
  - Settings → App → Update now clears the caches and workers.
  - After a deploy, a gone `/assets/*` file is a 404, not the page, and the tab reloads once onto the new build.
  - The mission's spec in the detail panel waits for the lifecycle leg.
- Chat box (e9a4440): Paseo's own composer (`src/paseo/composer.tsx`):
  - One box. Under the words: +, the model chip, a spinner, and send, which turns into stop.
  - The chip opens Agent settings: a bottom sheet on a phone, a panel on a wide screen.
  - / and @ list only while you type them (`src/paseo/suggest.ts`; @ is the daemon's `getDirectorySuggestions`).
  - Read ahead: a chat route's loader, which also runs on hover or touch, loads the models, the commands and the
    folder's top files (`src/paseo/warm.ts`).
  - Layout shift on opening a chat went from 0.70 to 0.
  - The progress panel swipes off to the right. A sheet focuses itself, not its first field.
- PWA install (12-12): the manifest link sends the sign-in cookie (crossorigin=use-credentials). The hub lets the six
  install files through without sign-in (Traefik router mission-pwa: GET/HEAD, exact paths). A new icon or install
  file path needs a new hub request.
- Push (12-12): Web Push with VAPID through web-push (src/push). The server makes its key pair at the first call and
  keeps it, with the devices, in the user's config folder (mission/vapid.json, mission/push.json, mode 600; APP_PUSH_DIR
  for tests). Settings → Notify this device subscribes. A note goes out when a leg turns ask (made since the server
  started), and when a lead's turn ends, fails, or it waits on a new permission. A device a push service drops (404/410)
  is dropped. An iPhone gets push only in the app added to the Home Screen.
- Motion (12-12, Emil Kowalski's design engineering): curves in style.css (@theme --ease-out, --ease-in-out,
  --ease-drawer); a button gives under a press (scale 0.97, 150 ms); sheets slide fully on the drawer curve (300 ms in,
  200 ms out); the composer's Agent settings sheet rises in (@starting-style, works inside details); menus and
  popovers 150 ms in, 100 ms out. Only transform and opacity; reduced motion keeps the fades. Lists and chat lines
  do not animate (seen too often; a chat's history would all move at once). tests/browser/motion.test.tsx.
- Theme kept (12-12): the light/dark toggle writes localStorage mission.theme; an inline script in cmds/index.html sets
  the class before the first paint, and shell.keptTheme sets the cell at the start.
- Swipe back without a flash (12-12): Chats is kept in the root (KeptChats, src/chats/chats-screen.tsx), home on "/"
  and hidden under a mission's chat; the swipe marks the chat data-moved and style.css shows the list under it, so
  the chat slides off the real list (before: a blank, then the list). Back home it is the same list (scroll kept).
  tests/oauth.test.ts tokens live 1 s now: at 150 ms a busy test box saw two refreshes.
- Plugin parts draw at once (12-12): a part behind React.lazy that suspends shows only after ~300 ms (React's
  Suspense reveal throttle), so a genui reply was blank for that long on a chat's first open. Running carries the
  plugin's Frame (runtime.tsx PluginFrame, loaded with the plugin by host.ts); chat-screen and the rail use it with no
  lazy and no Suspense. Then (12-12) the rest of a chat comes with mission-chat's code (the progress sheet of then
  is gone since 0b427c2: the brief and the ask bar over the composer have it); ChatPanels is a TanStack lazyRouteComponent (state.ts) preloaded with the plugin runtime (host.ts); the /m and
  /agents/$agent routes use lazyRouteComponent and their loaders wait on .preload(), so a first open is never blank.
  The service worker already serves these files from the cache: the 300 ms was React's, not the network's.
- Lifecycle, first part (12-12): board.api "mission.run" runs the live `mission new|start|retire|worktree` on the
  server as the human (src/board/lifecycle.server.ts; APP_MISSION_BIN, else `mission` on the PATH or in the user's
  ~/.local/bin, which a service's PATH lacks). The progress panel has Start a lead (no lead) and Retire (after a yes;
  see Retire below); the home has + New mission (project, slug, goal), then a link to its chat. The terminal's
  words show under the button.
- Lifecycle, second part (12-12): board.api "mission.page" (src/board/page.server.ts) reads the mission config file on
  each call (MISSION_CONFIG, XDG_CONFIG_HOME, HOME, as cmds/mission.ts) and returns docs/missions/<slug>.md where the
  mission works (its worktree while the ledger names one, as `mission start` reads it), cut at 60 000 signs, and its
  worktree: off (project not in "worktrees"), none, made (for the next lead) or in, with the branch. The panel shows
  a Worktree row (Make a worktree runs `mission worktree`) and a folded Mission page that loads when it opens.
- Home, the human 12-12 ~22:57: the Chats home reads as many threads; missions are few and full of content, so the
  home should show them, not a meta list. Options A to G on the doop canvas (pages Home · options, Home · needs
  first); the human, ~23:16: "D over E".
- Home built (12-12, 901317a): "/" is src/home/home-screen.tsx (KeptHome, kept in the root as KeptChats was; Chats
  list gone). On top the deck (src/home/deck.ts): permissions of agents, then the asks of every road, the longest
  waiting first, one card at a time, answered in place (Answer, Permits) or put Later; an answer leaves the deck at
  once through the cell board.answered (the leg stays ask until its lead moves it); none: "All clear." Under it the
  journal: each mission's `landed` (ledgers.landed in ledgers.server.ts: closed streams but dw.*, titled by their
  last open line, with result and proof; done legs), newest first, by day in the local calendar, to 8 per mission.
  The start budget is 205 KB (200.9 KB): the deck's answer box and permission card draw with no pop-in.
- Retired missions (12-13, d17343a; the human: "Retire didn't update entry on home"): a retire parks streams but an
  ask leg stays ask. ledgers.retired: a mission is retired while its last "retired:" line (stream "-") has no line of
  a lead after it (`mission start` writes none; the new lead's first line ends it). Its asks leave the deck and
  board.read's asks; the retire is a journal entry (kind "retire": Retired, what it parked).
- Mission screen H (12-13, the human: "Mission screen: H"; doop page "Mission · needs first", canvas mission · App):
  src/chats/mission-chat.tsx. A mission opens on its brief: the lead in a line and how far, what waits on you (Home's
  card), what landed (Home's Entry, bare), the road in one line (every leg in the panel). The box to the lead is
  docked (paseo.chat.say, then the chat opens); the chat is a bottom sheet (shell.chat) and its feed loads only when
  it opens; the route shuts it on each open. A swipe pages through the missions in the board's order, not retired
  (src/chats/pages.ts; swipe.ts drag/page), Home before the first; dots under the bar.
- Asks to skim (12-13, a434d06; the human: "The current ui is a little bit hard to skim"): src/board/ask-text.ts reads
  a lead's ask into the question (a sentence with "?", or after "ASK:"), its context (muted) and labelled parts
  (Pick, A-F, Reason, Cost, Until then, Other, Or) as rows, the pick marked; AskText draws it on Home, Asks and the
  progress. A text with no labels stays one paragraph.
- Chat fixes (12-13, the human): a reply's pictures (![Image](file://…/paseo-attachments/<sha256>.png), Paseo's
  attachments) come through GET /api/attachment (src/paseo/attachment.server.ts: only that folder and name form,
  read by the daemon's readFile; react-markdown dropped file: URLs). Older lines load as "Show older" comes within a
  screen of sight (IntersectionObserver). The keyboard: interactive-widget=resizes-content (Chrome, Firefox) and
  --app-h from visualViewport (Safari) size the frame, so the box grows up with its buttons. The missions a swipe
  goes to are preloaded (hidden Links with preload="render" in Strip).
- The chat follows again after a drop (12-13; the human: "The chat spinner seems to be spinning only but not
  streaming"): a phone's link dropped (browser logs: rpc fault link on agent.follow), and feed.ts opened again only
  on visibilitychange. Now a stream that ends or fails, or a read that fails, opens again after 1, 2, 4 ... 30 s while
  the chat shows (feed.lost), and catches up from its cursor.
- Chat first (12-13; the human: "When opening a mission, if there's a lead, open the session with the lead ...
  swipe ... still go to detail, that gives side by side details to work on"): src/chats/mission-chat.tsx. With a
  lead, a mission opens on its chat (shell.chat starts true; the loader sets it again); a swipe to the left shows
  its brief, one more the next mission; from the chat a swipe to the right goes to the mission before (Home at the
  first). Wide (lg): chat and brief side by side, the brief a 28rem column, no dock. No lead: the brief alone.
- Leg icons and heavier text (12-13; the human: "make up icon ... the ?", then "too playful, keep elegant, just outline
  is enough", and "font weight a little bit too thin"): LegIcon in src/board/road.tsx, its look in style.css
  (.leg-icon): a hairline ring and a glyph per state in the theme's ink, ask the one red; no fills, shine or tilt.
  On the brief, the road line, asks, the leg lists; the stations are its bare form (dots as before). Text 450,
  medium 560 (@theme --font-weight-normal/medium). Then "a little bit more gently soft": the text ink a touch off
  black and white (#1c1c1c / #dedede, brand/theme.css; the doop canvas still has #0a0a0a / #ededed), icon rings
  1.25px at 70%, glyphs 1.5, the ask card's frame foreground/30. Then "softer still ... new set of icons mostly":
  rings 1px at 45% (next at full: its grey is already the faintest), glyphs at 72%, stroke 1.35; frame /20.
- Retire goes Home (12-13, 6254c78; the human: "When retire, the page stay at the mission, should go back to main"):
  retire.ts calls paseo's go("/") on a retire that went; one that did not stays and says why.
- Tinker 0.45.0 (12-13, 6f6c5a2; the human: "Update to tinker latest"): app/ only; the repo root (the mission CLI)
  moved too on 12-13 (71da395, the human's yes; notes in docs/handoff/bin.md). 0.45.0's tinker/module: an import() in a unit body goes in its own lazy module that takes
  names (an own file loads whole). Tinker bugs go to lagz0ne/tinkered with a probe repro (#134: tinker/plain flags a
  closure inside a run, still on 0.45.0).
- Retire (12-12, 82921e7; the human: "Not able to retire a mission yet"): `mission retire` refuses a running lead,
  so the button was always grey, and with no live lead it was not shown. src/board/retire.ts: "Stop and retire"
  cancels the lead's turn (daemon.call cancelAgent, as the chat's stop), waits up to 20 s for idle, then retires;
  with no lead, Retire is beside Start.
- Bun AOT trial (12-12, the offload box, 1.5.0-canary.1, measure only): `bun build --compile --aot` of dist/host.js and the
  worker, client as `--asset`. scripts/bench-server.ts, median of 7: startup 807 vs 1265 ms, memory 97 vs 131 MB,
  CPU for 2000 requests 80 vs 180 ms; the worker runs. Cost: 138 MB per deploy vs 34. Not adopted: canary only.

- Only active missions (12-13, 943c5c8; the human: "keep only those active ... by default 7 days. Further expand onto
  older missions"): board/list.ts activeOrder and chats/pages.ts pagesOf keep a mission whose last step is within N
  days of the newest step on the board (the newest stands in for now: tests stay fixed, and it is now while any lead
  works). N is shell.activeDays (Settings > Missions, kept in the tab); an older row at the list's end flips
  shell.older for this tab only.
- Calm chat (12-13, leg calm; the human: "Swiping on gen ui items ... also swiping to detail panel", "The spinner
  seems like always on, especially after compacting"): swipe.ts begin leaves a move that starts in a part that
  scrolls sideways (composedPath, overflow-x auto/scroll and wider than it shows), as ViewPager.canScroll does.
  Paseo keeps a compaction as two items (loading, then completed) and leaves a background Bash call "running"
  after it ended: feed.ts merges the completed one onto the loading line; stepsOf says "running" only for the
  newest run. The composer's spinner is the agent's real status (the daemon says running while a lead works).
- Tones 60/30/10 (12-13, leg tones; the human: "too white ... 1 for primary, 6 for neutral, 3 to supplement"):
  --background a neutral grey (#f2f2f2 / #0b0b0b) is the 60, white surfaces (--card: top bar, rail, settings
  cards, composer, your messages, the brief beside the chat) the 30, ink and the red the 10.
- Rewind, zoom, type (12-13, 71f4b0b, 5f95f15, 614e2c3): the rewind menu is a Popover (Base UI keeps it inside the
  screen; a `<details>` did not); a picture in a reply opens in a Dialog at a tap; type is a step bigger (sm 14/20,
  base 16/24 on wide) and chats are 30rem wide, so a chat line holds about 10 words (WT probe measure-wpl.ts:
  phone median 10, wide 12; the human asked 9 to 11). Fork is still a `<details>`.
- Working strip and context ring (12-13, leg status; the human, with a Paseo screenshot: "The one next to the send
  button ... is the current context metric dialog, not the spinner. The spinner, background, subagents are on top of
  chat area"): bridge.server.ts usageOf puts lastUsage, sessionMetrics, activeTurn.startedAt and backgroundWork on
  each Agent; src/paseo/working.tsx draws Working over the box (a CSS ping, transform and opacity only, still under
  reduced motion; the turn's time written by a ref each second, none while the tab hides; jobs in the background;
  sub-agents from feed.ts helpersOf) and ContextRing by send (a Popover with tokens and the provider's figures).
- Picture viewer (12-13, leg pinch; the human: "a modal view so can capture pinch"): src/components/picture.tsx opens a
  reply's picture over the whole screen on dark, as PhotoSwipe or iOS Photos: the stage is touch-action none, so the
  page never zooms; two fingers zoom about their centre, one moves it while bigger, a double tap zooms to 2.5x or back,
  a pull down while it fits closes it; one rAF write of the transform a frame. The gesture lives in the stage's ref as
  event listeners only (tinker/plain flags named helpers that nothing passes). WT probe shot-pinch.ts pinches with CDP
  touches: 3.3x, visualViewport.scale stays 1.
- Workspaces (12-13, P2 slices 1 and 2, 9a27f3b, dfdbf62): bridge.server.ts mirrors Paseo's workspaces and labels
  into live.workspaces and live.labels (keyed: read with `.where({})`); /workspaces lists them by project with
  state, branch, +/-, PR and labels; the tag menu gives, takes and makes a label through setWorkspaceLabel
  (src/paseo/spaces.ts labelSpace; Paseo's ten colours). Next in P2: a mission's workspace in its brief.
- Go to the newest (12-13, 0a407d5; the human: "scroll to bottom; on enter reveal the latest message"): the chat
  scroller is reversed (scrollTop 0 is the newest); past half a screen up a scroll listener marks data-away and
  a round button shows; a send from the box or the brief's dock scrolls to 0.
- Skim road (12-13, leg skim; the human: "a better skimmable onto the mission view, learn from the current ascii
  format"): the brief shows the road as `mission road` does: done legs before the first open leg fold into one
  "… N done" line, then one line a leg (icon, slug, text cut to a line, "now" or its age); a tap opens the full text.
  Waits shows asks only. WT probe shot-brief.ts.
- Three layers on a phone (12-13, 66456a4..65b401d; the human: the mission list "more like a menu, an overlay",
  "3 layers running in parallel, live", the detail "same style of animation"): the missions menu (mission-chat.tsx
  Menu: New mission at its head, Asks, Agents, Workspaces, dark, Settings at its foot) lies under the chat on the
  left, the brief under it on the right; a swipe slides the chat aside to rest at an edge (swipe.ts fold/shut for the
  menu, slide/rest for the brief), a tap on the edge or a swipe back brings it. All three stay mounted, so all stay
  live. The open mission's line is marked by the router's aria-current. A line takes the whole tap (a stretched
  link); held, it opens its own menu (board/row-menu.tsx, Base UI ContextMenu, lazy for the start budget). Enter is
  a new line with a coarse pointer. WT probes shot-menu.ts, shot-hold.ts, shot-detail.ts (CDP touches).
- Reverse inspection (12-13, e32628c; the human: "production one once it connected to websocket, it also can be
  controlled from server side ... react, frontend state, local scope, service worker, localstorage"): the server asks
  the live tabs over the socket they hold. An ask rides a served keyed cell the tabs read (src/inspect/contract.ts,
  remoteData); a tab answers once by rpc. Read only, no eval: storage, worker (registrations, caches), scope (cells
  written so far and the last runs, from a governance capsule's write and run hooks, src/inspect/book.ts), react (the
  fiber tree from the root's current fiber), where. The collectors (src/inspect/tab.ts) load 2 s after the start. The
  operator asks over a unix socket of this user only (0600, `XDG_RUNTIME_DIR/mission-app/inspect.sock`, or
  APP_INSPECT_SOCKET): `cd app && bun scripts/inspect.ts <where|storage|worker|scope|react> [filter] [--tab id]`.
  A tab on an older build is silent. Names in React's tree are the build's minified ones.
  A picture of a tab needs the server's `APP_LEAD_PICTURES=1` (off by default; the human's open question Q40): off, the
  ask gives the facts in text; on, the tab shows "A lead took a picture of this tab" each time (src/inspect/lead-note.ts).
- Dark as refined as light, and faces (12-13; the human: "The dark mode isn't looking as refine as the white mode,
  and we need more font choices"): dark keeps light's 60/30/10, each surface a lighter step (ground #0f0f0f, bars and
  cards #1a1a1a, menus #212121), the reds Radix red 9; the browser's bar takes the bars' colour in each look
  (state.ts barColor, index.html). Settings > Look: Text (Geist, Inter, IBM Plex Sans, Source Serif, the device's)
  and Code (Geist Mono, JetBrains Mono, Fira Code, the device's); src/shell/fonts.ts, the stacks in brand/theme.css
  (html[data-font], html[data-mono], set before the first paint). The other faces live in src/shell/faces.css, a
  lazy sheet: zod's union and safeParse cost the start 0.6 KB, so the faces are plain enums.
- The menu is the app (12-13, menu-only; the human: "I also don't need the home screen, the current menu is fine, do
  remove the home and all mission screen"): src/home and /missions (BoardScreen, MissionSheet, list.ts activeOrder)
  are gone. "/" is src/chats/start.tsx: the last mission shown, else the first of the menu. The missions menu
  (mission-chat.tsx Menu) is the one list: an overlay under the chat on a phone (swipe back, or the bar's menu button,
  swipe.ts open), a column beside the chat from md; the brief is a column of its own from xl (was lg). Its foot is
  Settings only (phone; wide, the Rail has it, now Missions and Settings). Older missions fold out at the list's end
  (OlderRow; pages.ts puts them after the active ones, olderOf counts them). The brief has nothing of the chat (no
  lead line, no box to the lead); with no lead, src/chats/admin.tsx is docked at the brief's foot (602d28e; the
  human: "Those administrative should be nicely place at the dock for that pane"): No lead + Start a lead, then
  Worktree, Page, Retire, small.
- The workspace in the brief (12-13, p2-rest): spaces-screen.tsx MissionSpace, under the progress: the workspace whose
  metadata names the mission (the newest), its PR, branch, lines and labels in one line, the label menu beside it.
- Polish (12-13, polish): the lead's chat has no line over it (no find, no agent menu, no panels there); a Brief
  toggle in the mission's bar below xl. The chat timer shows yellow dots in orbit (src/components/working-dots.tsx,
  transform only, still under reduced motion). The Working label is for screen readers. A swipe left on the open menu takes the chat back
  (swipe.ts pull/drop). A phone has no bottom bar: every other screen's TopBar starts with ‹ back to "/".
- Find, out of sight (12-13, polish.find, d260f99): ⌘F (Ctrl+F) on a mission's chat opens the chat's find bar
  (mission-chat.tsx ChatPane, a window keydown); open, the keys put the cursor back in its field. Held, a mission's
  line has "Find in chat" after "The chat" when it has a lead (board/row-menu.tsx).
- Version (12-13, version, 44edb10; the human: "version onto splash page and a banner on version gap so i can update"):
  each build stamps the page (vite.config.ts missionBuild, %MISSION_BUILD% in cmds/index.html) with its UTC time as
  CalVer, 2026.12.13-1531. The page's splash shows it until React draws over #app; Settings > App > Version too. The
  server reads the stamp of the page it serves into a live cell (src/shell/build.ts, builds.live, buildServer); a tab
  whose meta names another stamp shows UpdateBanner over the screen (Update = forceUpdate, then reload). A tab on a
  build before 44edb10 has no banner: it needs one reload first.
- Status bar (12-13, version): installed (display-mode standalone) the page adds viewport-fit=cover; the frame keeps a
  bg-card strip of env(safe-area-inset-top), the phone's menu and the signed-out line start below it. Chrome on Android
  draws an installed app under the status bar only with chrome://flags/#web-app-short-edges-cutout-mode ("Standalone
  also enabled") for now; elsewhere the inset is 0 and nothing changes. Probes: set APP_INSPECT_SOCKET to a /tmp path,
  or the probe server takes the live server's inspect socket (a restart gives it back).
- Swipes (12-13, swipes, 09c8e75; the human: "The swiping from mission detail to next mission should be removed",
  "No swiping to go back to lead chat from menu yet"): no swipe goes from one mission to another. On a mission's
  screen a move nothing else takes gives a quarter of itself to the left and comes back (swipe.ts drag, spring); the
  dots and the next mission loaded ahead are gone. The menu's swipe back (pull, drop) begins on onTouchStartCapture: a
  mission's line is Base UI's ContextMenu trigger, which calls stopPropagation on touchstart, so a bubbling begin never
  ran on a line. Any other ContextMenu trigger under a swipe needs the same.
- Docked brief (12-14, dock, bdcdb8f; the human: "The mission detail panel should also have header and footer ...
  Those should be docked"): BriefPane is how far (Head) over what scrolls (data-brief: workspace, waits, road) over a
  footer (data-brief-foot: the road's line, and with no lead the Admin under it). The foot carries the home bar's inset.
- Back swipe (12-14, back-swipe, 3e59992; "The setting page should also be able to swipe to go back to previous"):
  src/shell/back-swipe.tsx wraps Settings and a plugin's settings with swipe.ts move/end; back is history.back, or
  "/" when the tab opened on it. Wrap any other page screen in it to give it the same.
- Hosts (12-14, hosts, 77e831d; "connect to be host from mission. Make use of what's provided by paseo already"):
  Settings > Hosts is the daemon's own host list (listHosts, addHost, updateHost, removeHost, as `paseo host`); the
  server passes those four. Read on each Settings visit; observeHosts would make the status live (not done).
- New project (12-14, projects, 3d6f506; "create new project"): New mission > New project. Paseo makes or finds the
  folder (createProjectDirectory, cloneGithubProject into a parent, addProject); then board.api project.add has the
  server write the mission config's projects (page.server.ts addProjectOf, by a new file and a rename; only
  `projects` changes). projects.read lists the config's projects, so a project with no mission can be picked.
- Turn on (12-14, genui-on, e67a256; Edge on the desktop drew no ui): plugin approval is per browser (localStorage),
  so a new browser shows the ui fence as text. Under such a reply, when the daemon has genui with client code, Turn on
  runs `approve` in place (GenuiOff in chat-screen.tsx); with no such plugin the line still links to Settings.
- Rail fold (12-14, rail-fold, d14f689; "the missions side bar should be collapsable", auto-collapse in split view,
  the title vertical on the sidebar, no gallery or chat icon): `shell.menu` is auto | open | shut (shut kept in the
  tab). The Menu says `data-fold` (shut, split = auto beside a lead's chat, open) and folds by CSS (md:hidden, or
  xl:hidden when split); the Rail's RailMission shows by `group-has-[[data-fold=…]]/frame` on the Frame. Opened by
  hand, a mission picked gives auto back. The Rail has no plugin places and no theme any more (⌘K, Settings).
- Chat width (12-14, chat-width, 63373f3; "squeezed a little bit too much to the middle"): the chat's column, find
  bar and composer are 30rem on a phone (about 10 words a line, the human's earlier ask) and 48rem (md:max-w-3xl) wide.
- No pane squeezed (12-14, min-width, dc8e823; "some min width so even on destkop, the app cannot be over squeezed"):
  Strip is `@container/mission`; the chat and brief split only at 58rem of the mission's width (30rem chat + 28rem
  brief), else the brief lies under the chat. The menu's `folds` map: shut and split (a lead's) fold at md+, narrow (no
  lead) folds md..lg, open by hand lies over the screen (fixed, beside the Rail) below lg.
- Road fence (12-14, road-fence, 678b965; "convert that [mission ascii] onto things that'll be renderered correctly on
  OUR ui"): Markdown's `pre` is src/components/road-fence.tsx Fence. A fence with no language whose first line is
  `<project>/<slug> · road · <when>` draws as the road (key, bar, tally, a row a leg, streams and an ask's question
  under it). It parses roadLines' output (server/core/ledger-cmds.ts): a change to that format needs this too.
- Desktop refinements (12-14, "something need to be more refined for the desktop app"): thin scrollbars with a mouse
  only (style.css, `@media (pointer: fine)`, 1d55a0f); keys from one table, src/shell/keys.tsx `keymap` (handlers,
  tips, palette, the ? sheet; none while typing; 8ba3c4b); tips are `<Tip>` (src/components/tip.tsx), which only
  marks its control with data-tip: TipWatch and TipLayer in keys.tsx show one tip for the app (0817fcf). Base UI's
  Tooltip in start code cost 30 KB gzip (floating-ui): do not put it back there. Resize handles: leg resize.
- The brief (12-14): three groups, Blockers (the asks), In progress (now, then next), Finished (last three, the rest
  folded), icons tinted by state (7995d14); wide, it folds right to a strip with its progress (215781f, `briefOpen`
  kept in localStorage). Legs under a leg (mission/depth's `under`, `waits` in the contract) follow it on a rail,
  the parent with its tally, a leg not done with what it waits on (leg brief-branch).
- The menu's order (12-14): kept by the server (src/board/order.server.ts: APP_STATE_DIR/menu-order.json, else the
  user's config folder in production), live in each tab (`menus.live`, `menus.api`); groups by project, moves by
  drag or Alt+Shift+Up/Down (src/chats/menu-groups.tsx); a mission not in it yet goes first (17ad35e, 185875d).
  The Menu draws it (eeb0d06): a project's name over its missions; the swipe and Alt+Up/Down follow the same order
  (menuOf, pagesOf); held, a line has Move up/down (c381bf6). Rows glide (FormKit auto-animate, 180 ms).
- Changes in the brief (12-14, P2 git slice 1, bd2ec63): src/paseo/changes.ts reads Paseo's getCheckoutDiff when the
  workspace's Changes opens (never watched); src/paseo/changes-list.tsx draws the files and a tapped file's diff.
- Terminals (12-14, leg sudo-term; the human: "Just be terminal like paseo provided, sudo is just a case"): a
  workspace's row and its mission space link to /workspaces/<id>/terminals; /terminals/<id>?space=<ws> opens one live
  in xterm (src/paseo/terminals.ts, terminal-screen.tsx) through the server's link: terminal.follow streams the
  daemon's bytes as base64, terminal.input sends keys and the size; a key bar has Esc, Tab, ^C, ^D, arrows (1af0da5).
  `mission term [--name] [--wait <min>] -- <cmd>` (src/mission/term.ts, 86e8400) opens one in the lead's workspace,
  puts {id, workspace, name} in the lead's metadata "terminal" while it waits, reads the exit code from a mark line
  and prints the screen's text. The server reads that metadata into the agent; the push sends one note per new
  terminal, and the lead's chat and /asks show a link (1d6ff65). mission term is live only when ~/.local/bin/mission
  is rebuilt (Duke's yes; with mission/embed's switch).
- Hosts (12-14, leg b-hosts-app, mission/embed's pick B): addHost takes ssh://, pairing links and unix:// only
  (host-rule.ts, ef1df3a). An online host's row in Settings opens /hosts/<serverId> (host-screen.tsx): the server reads
  its workspaces and agents through its link, createPaseoApi(client).hosts.client(serverId), one route per read
  (host.read, 47e5558), mapped by workspaceOf and agentOf.
- Host chats (12-14, leg host-chats, e558715 + 489aa9b): a row on a host's page opens /hosts/<server>/a/<agent>
  (host-chat.tsx: ChatBody under the host's name). The route's loader sets paseo.chat.homes (homes.ts) agent -> server;
  feed.ts follow and deliver, and permits.tsx, add `server` to agent.timeline / follow / send / permit. The server's
  link `via(server)` opens one route per host and keeps it: a DaemonClient over createHostChannelTransport
  (@getpaseo/client/internal/hosts), as hosts.client opens one; a failed one is opened again at the next call. While a
  host's page or chat shows, host.agents streams its agents (watchHost: observeAgents on the route) into hostViews, so
  rows, status and permits stay live. daemon.call takes an optional server too (36a85ec): a host agent's pictures go
  there; any tab call can name a host. A host's workspace rows open Files (226212f): the same pages with host=<server>
  in the search; listDirectory and file.read name that server.
- One working line (12-15, leg work-line, 560454b): over the box, working.tsx draws one floating line of facets:
  the ring, Working, the turn's time, "· N jobs", then SubagentList as a facet ("› 1 sub-agent running · 4 done",
  its words truncate so the line never wraps on a phone). Its rows open over the chat from the line (absolute, no
  room taken); a tapped row, Escape or a press outside shuts them. chat-screen.tsx no longer draws SubagentList.
- Profiles (12-15, leg profiles; the human: "let user managing profiles (as in claude and codex etc)" and sign in to
  them): Accounts at /accounts (profiles-screen.tsx, profiles.ts, profiles.server.ts). A profile is a Paseo provider:
  builtin, or custom in the daemon's config (providers.<id>: extends claude|codex, label, env with its own
  CLAUDE_CONFIG_DIR / CODEX_HOME). profiles.read asks each CLI if it is signed in ('claude auth status --json',
  'codex login status') with a clean env (claude counts a CLAUDE_CODE_OAUTH_TOKEN in env as signed in). profiles.add
  makes <id> = <base>-<slug>, its folder 0700 in the system's app-data place (the human, 12-15: "common place for
  systems"): Linux XDG_DATA_HOME or ~/.local/share/mission/profiles, macOS ~/Library/Application Support/Mission/profiles,
  Windows LOCALAPPDATA\Mission\profiles; the config's profilesHome overrides. A long-term token (profiles.token, leg
  profiles-login) stays in the profile's folder, never in Paseo's config: Claude's as CLAUDE_CODE_OAUTH_TOKEN in the env
  of <folder>/settings.json (0600; claude reads it for that CLAUDE_CONFIG_DIR, and Paseo loads user settings), Codex's
  by 'codex login --with-api-key' on stdin (codex keeps it in CODEX_HOME). "Make one" runs 'claude setup-token' in a
  terminal (profiles.signin how token). A provider with no folder of its own is refused: Mission leaves ~/.claude alone.
- Accounts (12-18, leg accounts) sits beside Settings on both rails. Settings links there too.
  Guided sign-in runs the local provider CLI after an explicit tap. The CLI handles the Claude browser
  callback or Codex device exchange. Pairing state expires after five minutes in server memory. The
  provider stores the login. A successful exit still requires a fresh status check in the same folder.
  For a manual Claude prompt, cancel guided sign-in and use Sign in to open a fresh CLI terminal.
  Keep approval URLs, codes, token fields and raw CLI output out of traces, screenshots and handoffs.
- Availability, CLI login and quota are independent. Check login on a linked host runs a temporary
  terminal there and returns only a status word. Profiles that would require passing secret environment
  values on the command line stay unverified. Sign in on host opens that host's CLI. Return to Accounts
  and use Check login. A profile sharing another profile's credential directory shares its login.
- Manage profile saves model and thinking defaults in the selected daemon's agentProfiles under
  mission-<provider>. start-agent.ts reads them for new chats and scratch work. server/daemon-port.ts
  resolves them for leads after routing and rotation, so ship the matching app CLI with each release.
- Disable operates on one server and provider ID at a time. accounts.server.ts checks host identity,
  pages fetchAgents with includeBackground and matches unarchived role=lead labels. The confirmation
  includes the reviewed lead IDs. A move requires an enabled, ready and verified replacement on the
  same host and provider family with a separate login and no reported full window. Queued switches
  keep agent IDs. If a move is incomplete, refresh before trying again. Already moved leads stay moved.
  Enable restores availability without moving assignments back. Neither action edits parked login files.
- Host page and folders (12-15, leg host-empty, 9c98567, from bugee's sweep run 11): HostView has `read` (a host.read
  landed) and `out` (the agents' watch lost the host) apart from `state`; only the read marks it read. The page draws
  its lists once read, both at once (a spinner till then), and says "No workspaces/agents on this host." readFolder
  keeps a folder's entries while it reads again (Back shows the list at once); an empty folder says so. An offline
  host stays unlinked on purpose: nothing on it to read.
- Files (12-14, leg p2-rest, 731bb50): a workspace row has Files: /workspaces/<id>/files?path= lists a folder (Paseo's
  listDirectory through daemon.call), /workspaces/<id>/file?path= shows one file: file.read on the server calls
  readFile (at most 256 KB; its bytes do not survive JSON) and sends text, or bytes/large/failed. Reads run from stable
  ref callbacks (filesKit, as terminalKit.list): a resource factory that writes during render fails with WriteInRead.
- Commits (12-14, leg p2-rest, dbeee2e): beside Changes in the brief's workspace line (commits-list.tsx, commits.ts):
  listCheckoutCommits when opened; a commit opens its files, a file reads getCommitFileDiff and draws with DiffLines.
- Fast reconnect (12-15, leg fast-reconnect; the human: "The reconnection of app is pretty slow, and we need it to be
  very fast"): Tinker's ws client has no liveness check, so a socket that died unseen (a phone asleep, Wi-Fi to cell)
  stayed "open" until TCP gave up. src/shell/wake.ts pings `link.ping` on a tab show, online, pageshow and
  navigator.connection change, and every 20 s while the tab shows; no answer in 2 s runs `ws.client.reset`, and the
  watches open at once on a new socket. The chat feed and the sub-agent watch now retry from 250 ms (was 1 s).
- Chats swipe (12-15, leg chats-swipe; the human: "Non mission chat should be having same swiping gesture"): on a phone
  (below sm) /chats/<agent> lays its chat (ChatStrip, data-swipe) over the chats menu (data-under), as a mission's
  chat lies over the missions menu, with the same swipe.ts moves: drag + fold/spring on the chat, pull/drop and shut
  on the menu. The bar keeps its way back to /chats.

## Queue
Retired 12-22 by the human's word (mission/work-hub ask-queue): the Queue screen, its server, term-watch and term-read are
gone since 5743704d. Approvals are ask legs, shown on /asks; work between missions goes by mission send.

## In flight
In the ledger: `mission ledger mission/app --verify`.
- Home moved (12-16, mission/migrate-to-smith): this mission's lead, ledgers and the live app are on the new host now;
  the old address 301s to the new one (the machine config's `public-origin` file on the live host holds it). The app
  runs from a release worktree (`current/dist/server`). Deploys: the one route is the deploy in
  docs/handoff/migrate-to-smith.md (its step 3 builds AOT). Ask for one with
  `mission send mission/migrate-to-smith "deploy <sha> ..."`. The old host's deploy.sh is not used any more.
- aot-stable: AOT live 11:27 (39fb7d5, build 1122; the human 10:37: a reversible step goes ahead). Build:
  `bash scripts/build-aot.sh` in a release's app/ after build:client and build:server (a canary Bun is fetched into the
  user's data folder, bun-canary/bun). Way back: current to the release before, or `mv dist/server.bundle dist/server`,
  then restart. Bench (benchctl, median 5, rough): start 1333 vs 2280 ms, rss 104 vs 151 MB. Live 12:01: 155 MB, peak
  229 MB (the bundle: 366 MB, peak 490). 13:44: bugee deployed 3085679 as the bundle; build-aot.sh then passed in that
  release (13:46, probe 200). Each deploy now builds AOT (migrate-to-smith step 3); live 17:41: d50257c, AOT. Watch memory and errors till 12-17 ~11:30
  (memory: VmRSS of `systemctl --user show -p MainPID --value mission-app` in /proc; errors: `journalctl --user -u
  mission-app`), then done.
- where-host (12-16, e6b7a81, live): the brief's facts show Host after Type: this Paseo's name (listHosts self) for a lead
  here, else the label (or address) of the host whose agents list it. readLeadHost (src/paseo/hosts.ts) runs from the /m
  route's loader. A lead on a linked host: see far-lead.
- Ops files with host names (the old host's deploy.sh, ship.sh, aot-*.sh, bench/serve-paseo.ts, records) are in a
  local git repo with no remote on the live host, mission-ops in the projects folder (the human 12-16: raw folders under
  control). Not in this public repo.
- paseo-session (12-16, 9c75dc5, live 15:49): each server process says hello to Paseo as mission-server-<8 hex>
  (bridge.server.ts daemonLinks). Paseo resumes a session by its client id: with one id for all, every check, probe or
  sweep that started a built server joined the live app's session. A slow first connect (14:30) was the report; not
  proven to be this.
- far-lead (12-16, a07eb0c + d50257c; ea9ad66 live 12-17 00:22): the server reads the daemon's hosts every 30 s, 2 s after a failed read (link.hosts, listHosts) and
  watches each online host's agents through its route (farMirror); leads go to paseo.live.farLeads (src/paseo/far.ts),
  stale while their host is out of reach. The board's key takes one when home lists none. A route that failed to open
  is cancelled or closed; a lost one is dropped and opened again at the next call. The human, 12-17: "i just want to always talk to the chat
  lead": farHomes (src/paseo/far-homes.ts, loaded in paseo/index.ts) puts each far lead in homes, so MissionChat
  shows its chat in place, read and sent through its host. The foot (src/chats/admin.tsx FarFoot) is one small line,
  "<state> on <host>", no link; the held menu (src/board/life.tsx) offers no Start a lead for it, Retire stays. A
  menu row with a far lead shows the host's name, small and muted (mission-row.tsx Where; the human 12-17: "very
  subtle"); a lead here shows none. mission/make-mission-works-cross-hosts checks it with its own far lead.
  The page's first data carries farLeads (cc52b15: no shift as the chat comes). A call about one agent goes through
  agentCall (src/paseo/homes.ts, b8a46a6), which routes it by homes; use it for any new call that names an agent.
  Open: bugee's review xr2 (S1..S11); mission/app holds S2-S6 and S8-S11 (legs xr-s*), bugee S1 and S7.
- The shared checkout's main can hold another lead's commits that are not pushed yet: never pull or rebase there.
  Work in your own worktree from origin/main.
- Time code with benchctl: `benchctl exec --cwd app --rw /tmp --net -- bun scripts/bench-server.ts --runs 5 a=<server> b=<server>`.
- A ledger check skipped as "the lead ... is not on host ..." after the move: an old lead token or an old `host:` note.
  Fixed 12-16 by mission/make-mission-works-cross-hosts and `mission log mission/app - "host: here"`.

- engines (12-20, the human: "Use Engines ... plan the page", then "Go ahead with the plan"): branch mission-app/engines
  in its own worktree, not pushed, not deployed. /engines (Accounts redirects there; first.server.ts lists it): Models
  (each model once with its accounts, linked hosts too), Defaults and Rolling from the mission config through the
  mission's own judges (src/mission/accounts.ts), a form that writes lead, mode, thinking, rotation and its fallback
  (engines.server.ts: offered checks, one read before the write, read back), and Auto compacting for each Claude account
  (compact.server.ts: CLAUDE_CODE_AUTO_COMPACT_WINDOW and CLAUDE_AUTOCOMPACT_PCT_OVERRIDE in Paseo's provider env; Paseo
  merges env by key, so a value can change but not go back to unset). rotation.fallback (server/core/config.ts): accounts
  outside the rolling a lead goes to, on their own defaults, when every rolling account is out; the keeper, mission start
  and Engines all judge it. The rotation keeper reads the config at each look. Open: the harness block (E3: Paseo's
  extraArgs, shownModels for each harness); shipping waits on the human.

- eng-probe (12-21, the human's probe ask): P1 the usage read is a probe; P2 a heartbeat chat (cheapest model, every
  4 min, one background chat a day) for each rotation account a host reads no usage of (server/heartbeat.ts); both
  land in `.account-probes.json` in the ledger folder (server/probe.ts). P3 (a48edb28 + 58179c82): a failed heartbeat
  puts its account out for rolling for 10 min from that beat (rotation.ts PROBE_OUT_MS; the move's prompt says
  "heartbeat failed: <words>"), and Engines shows each account's last check ("checked 09:41", an older day as "Dec 20",
  or "check failed" with its words in the row). Live app: src-42e0870 (57bbac2 + 58179c82); way back: src-57bbac2. The
  server side goes live with the next mission bin install (`~/.local/bin`, Duke's yes). `mission start` (home and
  --host) skips an account a heartbeat found out too (aedf415b: heartbeatOuts in src/mission/accounts.ts; a port of
  several daemons names a workspace's owner with workspaceHost; the daemon beside the home is not checked).
- xr-s3 (34719911, live src-6c63067 12-21 14:15; way back src-c1d53df): push scans farLeads too: a far lead's ended
  turn, error and new permission send a note (tag by mission; no terminal note for a far lead).
- xr-s4 (986c85d1 + f51e15fb + 13c0fb37, codex clean): one picker of a mission's lead, leadOf (src/paseo/lead-of.ts):
  one (the lead not closed; with none, the newest closed, a lead that sleeps), many (more than one not closed), none,
  unknown (reach not on). Each screen reads it with useData(agents, ..., leads.same); tinker counts a custom hook as a
  plain function, so each screen has the four lines. Many: no chat, no start, stop or retire; the foot names each
  lead and says run mission doctor. retire.ts (cancels the running one), new-mission.ts (a lead not known before) and
  terms.ts (by workspace) keep their own find.
- xr-s5 + retire-flash (e72e4eb0..2554bf48, codex clean on the last of 6 rounds): a far lead's foot has the menu
  a lead here has (Stop, Retire; no Start), its held menu has Stop; a stop goes through its host (agentCall,
  farHomes); a host out of reach: no stop, no retire. retireMission takes leadOf's lead and stops a far one there.
  The flash: `mission retire` archives the lead first, so the page drew no lead. retiring (board/admin.ts) holds
  each mission's retire and its lead; leadOf.heldOver shows that lead over none or an older closed one (never over
  many or an open lead); the foot says "The mission retires" and draws no menu. A retire that went is done: its page
  puts the hold away as it goes (retiringHold), or at once when no page shows it; a failed or thrown one drops it; a
  second retire of the same mission is refused while one runs.
- xr-s6 (bugee xr2 items 6, 21): a far chat's follow that loses its host's route ends (timelineVia in
  bridge.server.ts: a "disconnected" status, or a route that cannot open); followOf ends the tab's stream, and the
  feed's follow opens it again. Home's link comes back by itself, so its follow never ends. The Host page's watchHost
  (hosts.ts) watches again after an end: 1 s, then doubling, at most 30 s; a seen that is not "out" resets it.
  Format trap: `vp check --fix` wraps at 100 and the repo has lines to 120; it turned one-line ifs into two lines that
  tinker's curly rule refuses. Do not run --fix on a whole old file; lint with `vp lint`.
- xr-s8 (bugee xr2 items 8, 24): a far mission whose host is not read says "The lead is not known now", and the
  brief's foot and the held menu offer no Start. farReach (src/paseo/far.ts), kept by farMirror: each linked host by
  server id, with its name as `mission start --host` takes it (hostNames in far-names.server.ts is the app's copy of
  joinHosts in server/host-list.ts, which a page cannot load; tests/host-names.test.ts holds the two the same) and its
  reach: unread, on, out. A config entry for a host not listed now keeps its name, out. Mission.host is the ledger's
  last "host:" step (hostOf, ledgers.server.ts). leadOf takes host and hosts (hostRead: by name, else server id, as
  findHost); a mission row not loaded yet passes null: not known. farReach keeps joinHosts order and the first of two
  same names, so a server id finds the listed host before a config entry. A host step keeps a label with spaces
  ("host: Build Mac (main folder ... there; gen 3)" reads "Build Mac"); the CLI's own hostNote reads only the first
  word. Each watch has a turn; a let-go watch's late word is dropped. Live src-206e05f (12-22 00:15). Not done (xr-s8b): mission-row.tsx Key, row-menu.tsx and mission-chat.tsx still pass no host (mediator-2
  holds them), and cmds/browser.tsx (bugee's) does not seed farReach from the first data, so a far mission reads "not
  known" until the socket brings it. Until xr-s8b, the row and chat can still show an old local lead while the foot
  says not known (codex round 7).
- mission-row-shift.test.tsx fails in each full tinker check (12-21) and passes alone: leg row-shift-flake.
  On a busy box other browser tests fail too (chat-scroll-shift, genui-files, file-panel, profiles); each passes alone.
  genui-files.test.tsx failed once in a full run (15:38) and passes alone.
- scripts/sweep.ts:283 (bugee's f4cab89b) fails the complexity rule on main: tinker check stops at rules. Told bugee;
  my checks ran with that line changed locally, not committed.
- eng-compact-args (d48acf9d, live src-c1d53df 12-21 13:57; way back src-9898018): Auto compacting reads the env in an
  account's --settings (Paseo's options.extraArgs.settings) over its env, also inherited from the provider it extends;
  Set writes the keys that text holds there (a profile gets its own copy) and both keys in the env.
- eng-read-reuse (b1844df3, live src-9898018 12-21 12:40; way back src-42e0870): engines.read and compact.read reuse a
  read in flight and an answer under 15 s old for the route's warmup (enginesReader, src/paseo/engines.ts); a refresh
  or a read after a save always reads. bugee's sweep had 5-6 drops of each when a page was left.
- work-hover (8ed8a295): the test measured a row before the mission's facts came (the board, after the chat's first
  rows), so the row moved 120 px. It waits for [data-facts] now; in the app the board is read before a chat opens.

Heartbeats and crons: none; this lead relies on none.

## Next steps
0. Only aot-stable is open (see In flight). Ships: check in your own worktree (Traps), `git push origin HEAD:main`,
   then ask migrate-to-smith for the deploy. Schedules or heartbeats held: none.
1. A page call to Paseo goes through `bridge.api["daemon.call"]` (the server's `calls` list in
   `bridge.server.ts` allows it), so the start contract does not grow. `src/paseo/relay.ts` is the
   stand-in DaemonClient plugins use; the page build swaps `daemon-client.js` for a stub.
2. The human's order, 12-12: Web Push with VAPID (leg push-notify; the key pair in the machine config, never the
   repo), motion (Emil Kowalski's skills `emil-design-eng`, `animate`), then the full mission
   lifecycle in the UI (new, start, retire, start again, through the same `cmd.*` core), then P2: workspaces with
   their labels, git, terminals, files; then P3 (settings).

## Waiting on the human
Nothing. Duke, 12-11: the current mark stays; no codex cross-reviews for this mission.

## Traps
- Browser test files share one localStorage (bugee 12-16): a test that reads stored state (menu shut, order) gets what
  an earlier file left. Give such a test its own store.
- offload (work/perf 12-16): one run per round (tests, tsc, lint chained), at most 2 at once.
- Paseo 0.21 refuses a terminal tied to an agent ("Agent-backed terminals are no longer supported"): createTerminal
  by workspaceId only. A terminal whose process has exited is gone at once (subscribe says "Terminal not found"), so
  mission term's shell sleeps after its mark until the command kills it.
- The server is dist/host.js, run by the installed Bun through the launcher dist/server (scripts/build-server.ts);
  the client is read from dist/client beside it. A deploy writes about 42 MB. Keep two old dists, no more (the
  host's slow disks, 12-12).
- Load ahead of use (the human, 12-12): read what a screen will show from its route's loader, which also runs on hover
  or touch, not when the human opens the part. Keep a row's space before its data comes, so nothing shifts.
- On the live host, run `tinker check`, `tsc -p .` and browser tests only through offload (12-12: its slow disks and
  the live apps). Only single-file lint and fmt run locally.
- tinker/plain flags a helper called by name unless it closes over state: make steps members of
  one object the factory returns (see `src/paseo/feed.ts`), or inline them.
- A Tinker keyed resource's build must not write a cell: the chat's first read waits for a frame.
- A server test reads a plain `data` cell with `live.resolve(cell)`: that is its value (no `.get()`).
- Rolldown splits start code per lazy-chunk set unless the `$initial` group in `vite.config.ts` stays.
- gh in this repo: `git gh <args>` (a repo-local alias), not plain `gh`.
- A new rpc call on a running dev server faults `missing`: restart the dev server after adding one.
- Start code is 174.8 KB of a 200 KB budget: new screens load lazily; a wire type with no page-side
  check is `z.custom<T>()`. A lucide icon used only by lazy code still adds its chunk name to the start.
- Don't leave a scratch file (a type probe) in the tree while an offload check syncs: it is checked too. That goes
  for a dist-new pulled back and not deployed: tinker lints the bundle (6000+ findings). Move it out of app/ first.
- A bottom SheetContent carries `data-[side=bottom]:h-auto`: a plain `h-[..]` loses to it; set the height on the
  same variant, or the sheet grows past the top of the screen.
- A phone screenshot of real missions: run dist-new/server with PORT=0 HOST=127.0.0.1 APP_GATE=off and APP_LEDGER_DIR
  set to the live service's ledger folder, from a one-off script in app/scripts (delete it after).
- A message to a running agent steers (Paseo's default); tests that expect `agent.send` need an idle agent.
- A module the start code imports must not import a lazy one: `seed` lives in `state.ts`, not `feed.ts`
  (importing it from the feed put the feed in the start code, +2.8 KB).
- A built server has the gate on: a local run (the bench, check-sw) sets APP_GATE=off.
- The live service runs `app/dist/server`. Never pull a build over `dist`: pull it as `dist-new` (copy dist there
  at the end of the offload run), rename `dist` away (outside the repo, or tinker checks it), rename `dist-new`
  to `dist`, then restart the service.
- A service worker needs a secure context: the checks set HOST=127.0.0.1 (a bare HOST is 0.0.0.0, not secure).
- A Playwright script outside `app/` finds another Playwright with no browser: run a one-off script from `app/`
  (and delete it after), or keep it in `scripts/`.
- tinker/react-state: no useState or useEffect in page code; a pane's open state is a cell (`briefOpen`, `menu` in
  src/shell/state.ts; a list's folds too, as `openChanges` in src/paseo/changes.ts).
- A Playwright check can pass in your shell and fail when the ledger runs it (other timing, a bare env):
  run it a few times with `env -i PATH=... sh -c '<check>'` before you open the stream.
- Paseo closes an idle agent's runtime after 60 minutes (its idle runtime cleanup): status `closed`, not archived,
  and a message wakes it. A closed lead is still the lead; only an archived one is gone, and archived agents leave
  the daemon's list (08d5c51). Do not filter leads by status.
- Full check from a worktree: `offload --pull app/tinker.graph --pull app/tinker.effects -- bash -c 'cd app && bun install
  --frozen-lockfile >/dev/null && bun scripts/embed-client.ts && bunx tinker check --write'` (offload installs only at
  the repo root). A lead in a worktree ships by `git push origin HEAD:main` after a rebase, then the work folder's
  deploy.sh with that sha (it builds origin/main on the offload box and refuses an older build).
- Offload (work/perf, 12-14): one full check per change; single test files before it; screenshots and every
  browser or vitest run through offload too, never on this box.
- On the live host the shared checkout holds other leads' unfinished work: a full check there fails on their findings. Check
  your change in your own worktree (`git worktree add` from origin/main, copy your files in), with a root
  `bun install` first: offload --pull app/tinker.graph --pull app/tinker.effects -- bash -c 'bun install
  --frozen-lockfile >/dev/null; cd app && bun install --frozen-lockfile >/dev/null && bun scripts/embed-client.ts
  >/dev/null && bunx tinker check --write'. Without the root install tests/binary.test.ts cannot resolve @tinkered/core.
- The live host runs at load ~37 on 8 cores: brief-shift and chat-scroll-shift tests can fail in a full check and pass alone.
- Known limit (doer-controls): the app counts a live doer by its labels and status; the CLI's liveDoers also checks
  metadata mission.key, which the bridge's agent data does not carry. A doer whose labels and metadata disagree shows
  controls that mission doer then refuses.

## How

### embed-update: Mission's daemon to Paseo 0.22.3 (prepared 12-22; the restart waits for the lead's word)

The server 0.22.3 is installed beside the old one: `~/.local/share/mission-daemon/server-0.22.3` (Node 22.16 or later).
The old 0.21.0 stays in `~/.local/share/mission-daemon/server` for rollback. The config points to the new one with
`"daemonServer"` in `~/.config/mission/config.json` (`~` is allowed; `MISSION_DAEMON_SERVER` wins for one run).

Release (before the switch; nothing restarts):

```sh
cd <a clone of mission> && git fetch -q origin
SHA=$(git rev-parse --short=7 origin/main)
D=~/.local/share/mission-app/src-$SHA
git worktree add -f -q --detach $D origin/main
cd $D && bun install && bun run build
printf 'APP_MISSION_BIN=%s/dist/mission\n' "$PWD" > app/mission-cli.env
cd app && bun install && rm -rf dist && bun run build && bash scripts/build-aot.sh && bun scripts/embed-client.ts && bun run typecheck
```

Switch, at an idle moment (Duke's rule B: no lead mid-turn; provider settings are carried over by start):

```sh
mission daemon status                                   # note the pid; list the agents on it first
mission daemon stop                                     # the old bin and config: it stops the daemon and its controller
H=~/.local/share/mission-daemon/home; mkdir -p $H.bak.pre-0.22.3 && cp -a $H/paseo.db* $H.bak.pre-0.22.3/
cp ~/.local/bin/mission ~/.local/bin/mission.bak.pre-$SHA
cp ~/.config/mission/config.json ~/.config/mission/config.json.bak.pre-0.22.3
# add one line to ~/.config/mission/config.json: "daemonServer": "~/.local/share/mission-daemon/server-0.22.3"
install -m 755 $D/dist/mission ~/.local/bin/mission    # the new bin pins 0.22.3 and refuses another server
mission daemon start && mission daemon status && mission doctor
ln -sfn $D/app ~/.local/share/mission-app/current && systemctl --user restart mission-app
curl -s -o /dev/null -w '%{http_code}\n' http://<app address>/api/health      # 200
```

Proof after the switch: `paseo.pid` in the home names `ownerEndpoint`; Mission's provider catalog lists the new models;
a remote launch runs one; the leads come back (`mission status`).

Rollback (same order, back):

```sh
mission daemon stop                                     # the new bin and config stop the new daemon
cp ~/.config/mission/config.json.bak.pre-0.22.3 ~/.config/mission/config.json
install -m 755 ~/.local/bin/mission.bak.pre-$SHA ~/.local/bin/mission
mission daemon start                                    # 0.21.0 again; if it refuses the database, stop it and
                                                        # cp -a ~/.local/share/mission-daemon/home.bak.pre-0.22.3/paseo.db* to the home, then start
ln -sfn ~/.local/share/mission-app/src-<the build before>/app ~/.local/share/mission-app/current
systemctl --user restart mission-app                    # always: see the known limit below
```

Facts and limits:
- Paseo 0.22 dropped the local credential. Mission's clients reach the daemon on its owner socket (`ownerEndpoint` in
  `paseo.pid`: a 0600 Unix socket in a private folder of the runtime dir), where the owner needs no password. No new
  TCP listener. A daemon before 0.22 (no owner socket) gets the home's token on its own socket, as before.
- Known limit: the app reads that old token once, when its daemon link opens (the 0.22 client copies its config). A
  pre-0.22 daemon with a password that restarts while the app runs refuses the app until the app restarts. So a
  rollback always restarts mission-app. Neither daemon has a password today.
- The database: 0.22.3 adds two columns to `mcp_server_credentials`. Restore the backup only if 0.21.0 refuses it; work
  done under 0.22.3 is then lost.
- Checks of this bump: `MISSION_DAEMON_SERVER=<server-0.22.3> bun scripts/ops-pi.ts`, then the isolation scratch modes
  (`docs/handoff/plugin-paseo.md`, How). In the private network namespace set `npm_config_prefer_offline=true`: the
  plugin build runs `npm install` with no lockfile and timed out offline.

## One team (12-23)
The human: "consolidate plugin-paseo and bugee to be us". State on the road: leg `one-team` and the legs under it.
- mission/bugee lands its second b-answered commit and b-model-touch, writes `docs/handoff/bugee.md`, cleans its scratch
  and frees its claims. Then its live legs and the live sweep (`app/scripts/sweep.ts`) come here.
- mission/plugin-paseo lands b-cut, then migrate in small parts (the human's yes, 12-23; no deploy), writes
  `docs/handoff/plugin-paseo.md` and frees its claims. Then its live legs come here.
- A yes the human gave for one step moves with that step only. The switch on real hosts (ask-switch, iso-switch) still
  needs its own yes.
- At most 2 doers: one for the app, a second for the plugin and the commands, named on the page's Doer line.
- The human retires both missions, after this lead checked each handover.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/app --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. In `app/`: `bun run check:plain` must print `tinker check: OK`; run heavy checks on the job runner.
5. After each ship (the human's choice, 12-15): send mission/bugee the live sha and what it touched; bugee sweeps
   live, read-only, and sends back what lands in this mission's files.
