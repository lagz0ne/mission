# What the models check

Written by `bun run tla --write` from tla/; do not edit it by hand. A pass holds inside the bounds only.

## claims

Which files a mission holds, as its ledger grows (src/mission/claims.ts, and the plugin's server/core/claims.ts).

- **heldAsClaimed**: a file is held exactly when a leg claimed it, did not free it, and has not ended or been reopened since.
- **coresAgree**: the plugin and the command hold the same files.

Bounds: 4 lines on 1 file; claim and free with no leg or for leg a, which goes now, done and cut.

Leaves out: other missions, live leads and worktrees; a second leg or file; the read of one leg (`free --leg`).

Last run: 2801 states, 2801 steps, no rule broken; 2 planted bugs caught.

## crew

The places of a mission's doers (shared/crew.ts): a start writes its place before the daemon is asked, and a next start goes on with it. A start may be cut at any step, its request may come late or never, and the daemon may refuse it. An agent that works without a place (the stray) can be adopted, and that may be cut between its place and its tag. The controller may see it before that (crew-door): from then on it writes nothing without a place, also when the file is lost.

- **neverMoreThanPlaces**: no more agents than places may write, while the file was never lost.
- **eachHasItsPlace**: an agent that lives has its place, unless the lead gave that place back: none was started beside another start's. An adopted one too.
- **noneOnItsWayForgotten**: a request on its way has its place, so no other start takes it, unless the lead gave it back.
- **noPlaceNoWrite**: an agent with no place writes nothing, but while the file is lost: then the doers go on.
- **seenNeedsPlace**: one that the controller saw work without a place writes nothing until it has one, also while the file is lost.

Bounds: 2 places, 3 creations and 1 stray in all; the file is lost once. The reviewer's place is the same life with one place in a file of its own: run by hand with MOST 1, all rules hold (20,486 states, 12-25). One thing is not in that run: a lost reviewer's file is written anew for one, never two (test/tinker/crew-review.test.ts).

Leaves out: the count of places after the file was lost (every doer there is goes on), worktrees, the move of a lead to another host, a doer of an older command (it only adds a place, while there is room), and a daemon that forgets a key it was given.

Last run: 49812 states, 234016 steps, no rule broken; 5 planted bugs caught.

## doer-cap-parity

The two cores give one answer on who may write: src/mission/doer-cap.ts (the command) and server/core/pair.ts (the plugin).

- **coresAgree**: both cores give the same line for the same doers and page.

Bounds: 0 to 3 doers, 3 start times each (one is the epoch, two may be the same), 7 pages. One question a run.

Leaves out: a start time that is no date: tla-ts does not read one.

Last run: 11 states, 2269 steps, no rule broken; 1 planted bug caught.

## doer-cap

Who may write among a mission's doers, as they start, close and get named on the page (shared/doer-slots.ts).

- **oldestWrites**: the oldest doer always writes.
- **secondNeedsName**: the second doer writes only when the page names it.
- **thirdNeedsName**: the third doer needs both reasons and its own name.
- **fourthNeedsName**: the fourth doer needs the reasons before it and its own name.
- **fifthNeedsName**: the fifth doer needs the reasons before it and its own name.
- **sixthNeverWrites**: a sixth doer never writes.

Bounds: 6 agents, started in the order of their ids, each once; the page names the first, and for each further place its own doer or nobody, for the second and third the next one too.

Leaves out: the read of the page and of Paseo's agents; doers started at the same time (doer-cap-parity has them); reasons that repeat (test/tinker/doer-cap.test.ts has them).

Last run: 4572 states, 57133 steps, no rule broken; 6 planted bugs caught.

## mail

Notes to a lead, from the send to the lead (src/mission/mail.ts, on the steps of one look of server/mediator.ts, of its mailForTurn and of a --now note or the reporter's word in src/mission/lead-cmds.ts cmdSend). With mediator on (quiet-mail) a look sends nothing new: the held notes go with the lead's next turn (the prompt hook) or beside a --now note or the reporter's word (the human's steer at a shell carries none: it joins a running turn). With it off (the kill switch) a look sends them, and may crash at any write or send.

- **noNoteLost**: a note is never lost: it waits, is in a delivery, or Paseo took it.
- **onceForOneLead**: one lead gets a note at most once, whatever crashes: in one delivery, and once in it.
- **takenNotSentAgain**: a delivery the ledger says was taken is never sent again.
- **quietWhenOn**: with the mediator on, a look makes no new delivery: a held note never starts a turn and never breaks into one.

Bounds: 2 notes, one change of lead (with a time of no lead between; the old lead stays on its daemon's list until it is archived, or for good), a crash after any effect of a look (2 notes make 5 at most), the mode on or off at each look, turns of the lead, one word of the human (through the reporter). The prompt hook, the send beside a --now note or the reporter's word and the kill switch's flush take the held notes under one mail lock of the ledger (server/mediator.ts mailLock), so each take is one step here; the first delivered line of a take names all it carried, so a crash between its lines gives no note again.

Leaves out: a lead or a note that changes in the middle of a look, fyi notes (held as plain ones), hosts out of reach, a turn hook that dies between giving its block and writing its delivered lines (the lead gets those notes again: at least once), and a receipt Paseo keeps pending: the mediator voids that delivery after a minute, so the lead may get its notes twice (server/mediator.ts says so). Paseo takes a message id once per agent, as server/mediator.ts says of Paseo 0.21.

Last run: 4654 states, 30075 steps, no rule broken; 5 planted bugs caught.

## mediator

The manager plan's review, delivery and recovery decisions, using the same predicates and ledger transitions as both cores.

- **neverSilent**: a quiet manager can see unblocked open work even if a report was lost.
- **doneIsGood**: the done gate requires proof and rejects unmet prerequisites.
- **cutNotPushed**: a cut or reassigned leg fails the pre-push check.
- **fresh**: late assignments may take only next work.
- **doneFits**: a changed mission reopens every completion for review.
- **wordSeen**: the saved correction returns ready or done work to building and answers its question.
- **baseFirst**: reopening the base sends its completed dependent to recheck.

Bounds: two legs, b depends on a. All five road states for a, both outcomes for proof, ownership and blocking, one incoming event.

Leaves out: actual Git, chat provenance, storage faults and scheduling. The design model separately explores event sequences.

Last run: 40 states, 1601 steps, no rule broken; 7 planted bugs caught.

## road

The road's legs, as its ledger grows (src/mission/ledger.ts legs, and the plugin's server/core/ledger.ts).

- **eachLegOnce**: each leg of the ledger is on the road once.
- **childFollowsParent**: a live leg under a live leg of the trunk comes after it, with only its other legs between.
- **newLifeWaitsOnNothing**: a leg used again after a cut waits on nothing until it is told to.
- **coresAgree**: the plugin and the command have the same legs in the same order, when no leg is under another.

Bounds: 3 legs, 3 lines; one word (--after, --under or --waits) a line, for the pairs of legs below; only leg a is cut.

Leaves out: the leg's text and times; how the road is drawn. The plugin knows no --under, so its order is not compared then.

Last run: 1885 states, 1885 steps, no rule broken; 5 planted bugs caught.

## streams

A stream of the ledger: open or closed, and whether its last check counts (src/mission/ledger.ts lstate, and the plugin's server/core/ledger.ts).

- **openUntilClosed**: a stream is open from its first line until a close, and again after a line that follows the close.
- **resultOfThisCheck**: a result counts only when it is the last one and ran the check the stream has now.
- **coresAgree**: the plugin and the command read each stream the same.

Bounds: 4 lines on one stream, 2 checks; a result of the first is ok or fail, of the second ok.

Leaves out: other streams, an open with no check, the run of the check itself, who wrote a line, and the proof kinds.

Last run: 2801 states, 2801 steps, no rule broken; 4 planted bugs caught.

## app/host-list

The app's list of hosts while a read, a remove, an add and a turn cross on the wire (app/src/paseo/hosts.ts). The ops run as shipped: each stops at its await until the answer lands, and the others go on.

- **readEnds**: a read whose answer landed is over: the list does not stay loading.
- **pageIsTrue**: once the list was read and no answer is out, it is the daemon's own.

Bounds: 1 host at the start, 1 added; each op once.

Leaves out: answers that fail; a second read; answers out of order. Paseo's daemon (0.22.3) lists from memory and answers at once, on one socket, so an answer lands in the order asked. Let `land` take any answer and pageIsTrue fails: a read answered before a remove, landing after it, brings the removed host back.

Last run: 602 states, 1206 steps, no rule broken; 3 planted bugs caught.
