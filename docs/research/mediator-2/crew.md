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
place. The next start or stop of the new command takes it in, while there is room under five. A birth tag that says "place" and is not
in the file is never taken in: its place was given back. An agent with no doer's labels, or not made by a lead of the mission, is not taken in.

A mission from before the file is another case: its first start takes in every doer there, also one that only its labels or the page's
Doer: line name.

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
- At home, the write check still goes by the label and the page's Doer: line, not by the place. That is slice crew-door.
