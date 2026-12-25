# The places of a mission's doers (crew-far)

Each doer holds a place that Mission gave it, at home and on the host of a lead that runs elsewhere. At most five.

## The file

`.<slug>.crew` beside the ledger (shared/crew.ts), changed only under the mission's lock and by a whole-file rename. A place has the
id its agent will have, the key the daemon keeps that one creation by, its host and its worktree. It is written before anything
is made for it:

| State | What may be there |
|---|---|
| taken | nothing yet |
| making | its worktree, when the host answered |
| placed | its worktree |
| starting | its agent, when the daemon got the request |
| live | its agent, also at rest |

A start finds an unfinished place and goes on with it: same worktree, same id, same key. So two starts at once, a lost reply, a
broken link or a restart give one doer and one tree. `tla/crew.tla.ts` checks this on the shipped functions.

A place is given back only when it is sure that nothing runs for it: the daemon says the creation made none, or it says that the
creation is over and a list of agents that was read after that does not hold the agent. A list that does not come frees nothing. A place
that comes free names its worktree in the ledger, so a next doer can take that tree or a stop can end it.

The mission tool of a lead and the `mission` command run the same start and stop (src/mission/doer-cmds.ts).

## On a linked host

- Git and folders are read by a terminal in the lead's workspace there (src/mission/site.ts); a host that does not answer is never
  read as "no tree". The Paseo there must be able to start an agent once for a key, or no doer starts.
- A stop there keeps uncommitted or unmerged work, as at home. When the host goes away in the middle of a stop, the doer is
  stopped and its tree stays.
- An agent that calls as a doer of the mission from there and has no place writes nothing.
- The terminal says how many lines a script printed. When one is lost on the way, the read is an error: a lost line of `git status`
  would look like a clean tree.

## An older command in between

An older command writes no places. A doer it starts has the doer's labels and a birth tag that names the mission, its lead and no
place. The next start, stop or adopt of the new command, or the controller's next look, takes it in, while there is room under five. A birth tag that says "place" and is not
in the file is never taken in: its place was given back. An agent with no doer's labels, or not made by a lead of the mission, is not taken in.

A mission from before the file is another case: its first start takes in every doer there, also one that only its labels or the page's
Doer: line name.

## An agent with no place (crew-see)

The controller looks each minute at Mission's daemon and each linked host (server/crew-see.ts). An agent works for a mission without a
place when its own labels or birth tag name the mission, or when one of the agents that made it (up to eight steps up) holds a place or
names it, and it holds none. Leads, heartbeats, retired and archived agents are not such agents, nor is a chat for the human: label
`for: human` and no mission of its own. Those chats are counted and shown with their ids, so that the label hides no worker.

What it saw is in `.<slug>.strays` beside the ledger. `mission status` and `mission road` read that file and the places, and wait for no
daemon. The lead hears of each such agent once: the message's id is on disk before it goes, so a restart sends no second one. The
controller never stops one by itself. The lead has two commands, each a decided: note:

- `mission doer adopt <key> "<why>" --id <id> [--second "<why>" …]`: it takes the next free place and keeps its session, folder and
  work. The place is on disk first, then the tag and the labels of a doer. An adopt that was cut between them is run again; when a start or
  another adopt comes first, that one frees the place. Refused with the reason: all places taken, another host than the lead's, the same
  git checkout as another doer, a mode above the doer cap or not known, an unfinished start, a places file that was lost. Mission
  tells the agent nothing: the lead gives it its leg and the doer rules. A stop of it leaves its folder. It is a doer from its adoption
  on, so it comes after the doers of that time, also when it is older than they are.
- `mission doer close <key> "<why>" --id <id>`: its turn ends and it is archived; no file and no worktree is touched. Agents that it
  started stay, and show as agents with no place of their own. When its host does not answer, the wish is in the file and the
  controller does it when the host is back.

What this cannot see:

- An agent on a host that is not linked, or outside Paseo (a `claude` or `codex` in a terminal), and the subagents inside a session: they
  are no Paseo agents.
- An agent that a script started with no parent and no mission label: Paseo knows no one who made it. Codex leads have no hook that
  could stop such a start, and a script can hide one from the hook that Claude leads get in slice crew-door. When Paseo knows the
  parent, the next look finds it.
- One that starts and ends between two looks.
- An agent of a mission whose ledger is not on this machine: that is the work of the controller there.

An adopted doer whose folder the ledger does not name as a doer's worktree is not moved to another account when its own is at its limit
(server/doer-heal.ts knows the mission's folder and the worktrees Mission made): the lead does that.

## A host that never comes back

The places of its doers stay taken: no time limit frees them. They come free only by an explicit act of the lead or the human:

- The host answers: `mission doer stop <key> --id <id>`, for a live doer and for a start that was not finished.
- The host is gone for good: the doers are where the lead is, so its lead is gone too. The human moves the mission:
  `mission start` on another host or at home. That ends the old lead's token, by which its doers wrote, and the next
  `mission doer start` begins with free places.

## The file is lost

A file that does not read, or that is gone while a live doer's birth tag says it had a place, is never read as "no doers".
The doers there go on with their work. The next start is refused once, with the reason, and writes the file anew from the birth tags,
the labels, the page's Doer: line and the worktrees the ledger names. A file that did not read is kept as `.<slug>.crew.bad`.

## What it does not do

- A Paseo at home that cannot start an agent once for a key starts it as before: when the command dies in that moment, a doer
  can be there that no place names.
- A list of agents that comes whole but leaves out a doer that lives frees that doer's place: a list is the only word there is on
  a doer that was archived. That doer is not taken in again by itself. It comes back by a rebuild of the file: move
  `.<slug>.crew` away by hand, and the next start writes it anew with every doer that lives.
- A start that was cut and then lost with the file is no longer known. When its doer comes after all, it has no place.
- At home, the write check still goes by the label and the page's Doer: line, not by the place. That is slice crew-door. Until then an
  agent with a doer's label and no place counts in the order of the doers, so an adopt or a start beside it asks for the flag after it.
