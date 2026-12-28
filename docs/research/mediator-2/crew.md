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

A mission from before the file is another case: its first start takes in every doer there that has a birth tag of a doer or stands on the
page's Doer: line. One that has only the labels is not taken in ("The crew door").

## An agent with no place (crew-see)

The controller looks each minute at Mission's daemon and each linked host (server/crew-see.ts). An agent works for a mission without a
place when its own labels or birth tag name the mission, or when one of the agents that made it (up to eight steps up) holds a place or
names it, and it holds none. The birth tag, that only Mission writes, goes before the labels. Leads, retired and archived agents are not
such agents. A label alone does not make one: an agent that says it is a lead or retired counts as one only when its birth tag is a
lead's or a retired one's, or when no agent of the same mission made it. When two leads are listed nobody is told, and the controller's
log says so. (A heartbeat of Mission names no mission and has no parent. A helper with that label is seen as any other.)

A chat for the human is not such an agent either: label `for: human` and no birth tag of a mission. On one agent the birth tag goes first,
then `for: human`, then the labels, so a chat that carries only the mission's labels is the human's (the lead, 12-25). What it starts is the
human's too, but for an agent that says itself that it is of the mission: that one is seen. These chats and their children are counted
and shown with their ids, so that the label hides no worker; the lead cannot adopt or close them.

What it saw is in `.<slug>.strays` beside the ledger. `mission status` and `mission road` read that file and the places, and wait for no
daemon. The lead hears of each such agent once: the message's id is on disk before it goes, so a restart sends no second one. The
controller never stops one by itself. The lead has two commands, each a decided: note:

- `mission doer adopt <key> "<why>" --id <id> [--second "<why>" …]`: it takes the next free place and keeps its session, folder and
  work. The place is on disk first, then the tag and the labels of a doer. An adopt that was cut between them is run again; when a start or
  another adopt comes first, that one frees the place. Close and stop of such an agent say to run the adopt again. Refused with the reason: all places taken, another host than the lead's, the same
  git checkout as another doer, a workspace of another mission or none, a birth tag of another mission, a mode above the doer cap or not known, an unfinished start, a places file that was lost. Mission
  tells the agent nothing: the lead gives it its leg and the doer rules. A stop of it leaves its folder. It is a doer from its adoption
  on, so it comes after the doers of that time, also when it is older than they are.
- `mission doer close <key> "<why>" --id <id>`: its turn ends and it is archived; no file and no worktree is touched. One at rest that Paseo has
  not loaded since it started has no turn to end, and is archived all the same (the controller's close does so too). Not for one with a
  birth tag of another mission, nor for one with a doer's labels where `mission doer stop` finds it (for a far mission: on the lead's own host; when that host
  does not answer, the close is refused): a stop ends its streams too. Agents that it
  started stay, and show as agents with no place of their own. When its host does not answer, the wish is in the file and the
  controller does it when the host is back.

The file is written when a look saw something new, and else only when the last time in it is three and a half minutes old, because
status and road show that time once it is five minutes old. A daemon that lets its list wait for 20 seconds is asked nothing more in
that look. One that lets a call about one agent wait (a send to a lead, say) is asked nothing more for that mission; the missions after it go
on. So a daemon holds a mission's lock for one wait, and a look takes at most one wait for the lists and one for each mission and host that
hangs: 80 seconds with three leads that do not answer. The next look starts after it.

Known limits: the 20 seconds are for each call, so a daemon that answers each one just in time holds the lock for several. A message to a
lead, a cancel or an archive that got no answer in time may still land after the lock is free. The next look sends the message again with
the same id when the daemon says it does not have it; when the first one lands late, the lead may read it twice.
A look does the closes that wait before it tells the lead, on the same one wait: while a cancel hangs on the lead's own daemon, that
mission's lead does not hear of a new agent there. The note is kept and goes out in the first look after the cancel ends. Other missions,
and agents on other hosts, are not held back.

Paseo keeps the labels and the metadata that a change does not name; its own key `mission` it puts whole (seen on test daemons
0.22.3 and 0.22.4, 12-25). So an adopt drops nothing of an agent but an older `mission` tag.

What this cannot see:

- An agent on a host that is not linked, or outside Paseo (a `claude` or `codex` in a terminal), and the subagents inside a session: they
  are no Paseo agents.
- An agent that a script started with no parent and no mission label: Paseo knows no one who made it. The crew door does not see such a
  start either (its limits are below). When Paseo knows the parent, the next look finds it.
- One that starts and ends between two looks.
- An agent of a mission whose ledger is not on this machine: that is the work of the controller there.

An adopted doer is moved to another account when its own is at its limit, as a started one is: its live place in the book is the proof, and
the ledger needs no worktree line for its folder. It stays when it shares a checkout with another doer or the reviewer, compared as adopt
does (server/same-tree.ts), and in a mission from before the book.

## The reviewer (crew-review)

A mission has at most one reviewer. It reads, runs tests and gives a verdict on a commit. It changes no code, and the lead moves the leg.

It has a place as a doer has, in a file of its own, `.<slug>.reviewer`: the same form, the same rules, one place. An older command counts
every place in `.<slug>.crew` as a doer, so the reviewer's is not in there. It is no doer: it takes none of the five places and no branch
of theirs, and the page's Doer: line does not name it. Only its birth tag (role reviewer) makes one, a label alone does not.

- Start: `mission doer start <key> "<brief>" --reviewer [--model …] [--effort …] [--mode …]`, for the lead and the human. Stop, set, answer, adopt
  (`--reviewer`) and close are the doer's, with its id. A stop with no id is a doer's.
- What it runs on comes from the config, Mission has no model of its own for it:
  `"reviewer": { "model": "<provider>/<model>", "effort": "<effort>", "mode": "<mode>" }`. No model there and no `--model`: the start is refused
  and shows that word. On a linked host the config's account may not be there, so it is the lead's account when that is of the same kind.
- It works in a worktree of its own, on `<mission branch>-r`. It puts that branch on the commit under review (`git switch -C`). A mission with no
  worktree gets no reviewer.
- It reads, and writes only its verdict. Every other write is refused with the one line that names it, in the command, the plugin's tools and
  on a linked host.
- Its file is lost (it does not read, or it is gone): no verdict, for no agent, the reviewer too, and the line says what the lead runs.
  `mission status` and `mission road` say it as well. The next start with `--reviewer` writes the file anew and starts none. It gives the
  place to one: the last reviewer the ledger names that lives, else the oldest. It names each other one, which the lead stops. A caller on a
  linked host is the reviewer only by a place that reads; else it goes by the rules of a doer, so a torn file takes no right from a doer.
- Another hand archived it: `mission doer stop <key> --id <id>` frees its place and looks after its worktree.

`mission verdict <key> <leg> pass|return <sha> "<why>"` is its word; the human may give one too. It is refused when:

- an agent gives it from its shell, where any agent id can be set: it comes by the mission tool mission_verdict, or by the token of a
  linked host, as the doer commands do;
- the agent has no place as the reviewer, or the file of that place is lost;
- a file that git tracks is changed in its worktree (new files that git does not track may be there: its scratch tests);
- its worktree has a commit that no other branch has, or the commit under review is on no branch but its own;
- its worktree made that commit itself, whatever branch has it now, also when the doer took it. The log git keeps of that worktree's HEAD
  says it: a commit, an amend, a pick, a revert, an am, a merge, a pull or a rebase, not a fast-forward, a switch, a reset or an am that was
  ended;
- git cannot read that log;
- its worktree stands on another commit than the one the verdict names.

The verdict is a `note` on the leg with the fields verdict, sha and msg, so an older command reads it as a note. The leg stays as it is. The
lead gets one message, which names the model of the reviewer and says if the commit is the one of the leg's last "ready for check", and else
which that is. The reason is one line without control and direction signs, 1000 signs at most with its commit. The id of the message is in that line: the same verdict given again writes no second line and sends no second message. Another
reason, word or commit is a new verdict.

What the check does not see: a commit it made outside its own folder (`git -C` in another worktree, a clone, plumbing such as
`git commit-tree`), or one whose line it took out of git's log of that worktree. When a branch of the work has that commit, a verdict on it
counts. That needs a step outside its folder or its work, and the lead's own look at the diff stays the guard there.

Known limits: Mission cannot stop it from an edit or a commit, it refuses the verdict then. It does not see an edit that was hidden from git
(`git update-index --assume-unchanged` or `--skip-worktree`).
A commit it made by a pick or a rebase whose whole subject is "fast-forward" is read as a fast-forward: git's log words the two alike.
A commit of the doer's that has one of the reviewer's before it is the doer's. The lead may set the reviewer's model (`doer set --id`): the
message says what it ran on. A stricter mode than the doer cap's (`plan`, `default`) in the config is refused as a mode above that cap. The
command on a linked host tells home when the caller's label there is the reviewer's. That word only narrows: with its place lost it
writes nothing. A command there from before that word does not say it: such a reviewer with a lost place, and no doers' file that leaves it out,
goes by the rules of a doer until the next start. A verdict says that the worktree was clean and on
that commit when it was given, not what was run there. The controller does not wake a reviewer whose turn failed, nor move it to another account
at a limit (the hold of a project counts a running one). When the plugin's link to Paseo cannot say if a message was seen, a verdict given
again may send its message twice, with the same id.

The life of its place is the doer's life with one place: `tla/crew.tla.ts` with MOST 1 holds all its rules. That was run by
hand: it is not one of the runs of `bun run tla`. A lost file that is written anew for one of two reviewers is in the tests, not in that run.

## The crew door (crew-door)

### What gives a place

A doer has a place by one of three words, and each is Mission's or the page's:

- its birth tag, which `mission doer start` writes;
- the page's `Doer:` line, which the lead or the human writes;
- an adopt, which writes the place first and then the tag.

The labels of a doer give none, and neither does the lead that made it. Before, an agent with `role=doer` and its mission's lead as parent
could write. Now it reads only, and who.ts says "read only. Ask its lead". It counts in no order of the doers, takes none of the five
places, does not hold up the first doer, and is not the doer that `mission pair` shows when another has a place. The controller lists it as
not registered, and the lead adopts or closes it. `mission doer stop` still finds it by its labels.

One function says it, `placedDoer` in shared/crew.ts. The command, the plugin's core and the controller all read that one.

A place that an older start wrote for labels alone has `how: "old"` in the file. It holds no more: the look calls that agent a stray, status and road
show it as not registered, and the first doer does not wait for it. A place from a start or an adopt is never undone by a look. An adopt that was cut between its
place and the tag keeps the place: another start counts that agent, and the same adopt goes on with it.

When the places file is lost, the doers go on by the tag and the page, as before. One that the controller had already seen without a place
does not: its last look is kept in `.<slug>.strays`, and the refusal reads it. A reviewer cannot pass as a doer in that time.

### What refuses a start past Mission

The hook of Claude Code (`mission-hook guard`, and `mission-guard.cjs` in a private home) refuses two starts, when the session is a lead, a
doer or a reviewer of a mission:

- Paseo's tool `create_agent`;
- `paseo run` and `paseo agent run` in the shell, also behind `sudo`, `env`, `timeout` and the like (with or without their folder), and in
  `$(…)`, `<(…)` and `>(…)`, and in a `$(…)` of a here-document whose end word stands without quotes, as the shell runs that. A call for its
  help (`--help`, `-h`) passes, and so does `command -v paseo run`. What stands after `--` are the words for the agent, no labels.

Text that only names the words passes: quotes (also `$'…'`), comments, a here-document, the elements of an array. The reader follows the
shell's own rules for them. When it cannot say for sure what a text is (a quote or a bracket with no end, a `'` inside `"${…}"`), it lets the whole
command pass: the door is a help against a slip, and a refusal of harmless text costs more than a slip that the controller sees a minute later.

The line it gives names a way for each place: the doer tool of the mission server (`mission_doer`), for a lead at home and on another host;
an ask leg for the human when the session has no such tool (an older Mission), who runs `mission doer start <key> "<brief>"` in a terminal at
home; and "ask your lead" for a doer or a reviewer. An agent's shell is refused `mission doer start` at home, and has no such command on a host.

A chat for the human stays possible: the label `for=human`, with no project, mission or role label. It holds no place, so it writes nothing.
A session that works for no mission, and the project's chat (reporter), start what they like.

### A whole chat read (get_agent_activity)

Paseo's tool `get_agent_activity` reads the whole chat and cuts it to its limit afterwards; on a long chat Mission's Paseo stands still for
everybody. The same hook refuses it, for a lead, a doer, a reviewer and the project's chat. Its line names what to use:
`paseo logs <id> --tail 20 --json`, and the doer's stream lines in `mission ledger <key>`. With no `--home` that command asks the Paseo of `~/.paseo`
(or `PASEO_HOME`), so an agent of Mission's own daemon needs `--home ~/.local/share/mission-daemon/home`, or the `daemonHome` of the config. It
does not refuse the tool for a session that works for no mission, nor for a Codex agent, which has no such hook. `paseo logs` without `--json`,
or with `--filter`, `--since` or `--follow`, reads the whole chat too and is not refused.

### What it does not see

The door is there against a mistake, not against an agent that wants past it.

- A Codex lead or doer has no such hook. Nothing refuses its start.
- A Claude session whose account folder (`CLAUDE_CONFIG_DIR`) has no hooks of ours: no guard, no Stop hook, no rules after a compaction, no held
  mail. An account that a person adds is such a one until that person runs `mission-setup` again (below).
- A call while the machine is so slow that the guard does not answer in its 10 seconds: the door is open for that call. The hook says
  `"onFailure": "continue"`, so a late guard never stops the work.
- A start inside a script, `bash -c "…"`, `eval` or another program: the hook reads the words of the command, not what a program does. So also
  `p=paseo; $p run`, `$(command -v paseo) run`, `npx` or `bunx paseo`, `find -exec`, `watch`, `flock`, `doas`, `coproc`, `ssh host paseo run` and `trap`.
  And `env -S "paseo run x"`, and a command whose text it could not read for sure (above).
- The other way round it refuses a start that stands in the command and would not run this time: in a function that nobody calls, or in the
  branch of an `if` or a `case` that is not taken. The older rule against a lead made by hand reads words only, so it still refuses
  `grep 'paseo run --label role=lead' a`.
- Any labels of the form `project/mission` with the role lead, doer or reviewer count, also when Mission does not know that project.
- A lead whose label says retired while its birth tag still says lead is refused; the project's chat in a private home too.
- A config file that does not parse lets everything pass, as each fault of the hook does.
- `paseo import`, a schedule of Paseo and a script of a workspace. None of them is refused.
- An agent with no birth tag and no mission labels. The hook takes it for a chat of the human's, also when a doer made it.
- An agent that takes the `for=human` label and does mission work all the same. Status and road show such chats with their ids.
- Paseo's plugin event `agent.create.before` gives neither the caller nor the labels (0.22.4), so the daemon itself cannot refuse the start.

In each case the agent gets no place by it: it writes nothing for the mission. The controller's next look finds it when Paseo
knows its parent or it has the mission's labels.

- On a linked host, a doer by its labels alone in a mission with no places file can write until the controller's first look.
- Subagents inside a session (Claude's Agent tool, Codex's own) are not refused in this slice. They read, run shell commands and edit files with
  the rights of their session, and its agent id: `mission` takes what they write as the word of that session's agent. They are no Paseo
  agents, so no look lists them. Their own `create_agent` or `paseo run` goes through the same hook and is refused.

### Where the hooks are

`mission-setup` puts them into `~/.claude/settings.json` and into the settings.json of each other Claude account that the Paseo configs of
this machine name (`CLAUDE_CONFIG_DIR` of a provider). It merges: what stands there stays, a file that does not read is left alone and
named, and each file it changes is copied first. What it put where is in `.claude-hooks.json` beside the ledgers.

- The controller writes nothing into these files. No program changes a person's settings while nobody looks. The cost: a new account has no
  hooks until the command runs. `mission doctor` names each such account, with the one command to run. A start says nothing of it.
- Each account keeps its own removal choices by the real path of its folder. A new link to that folder and
  a run with `--no-stop-hook` keep those choices. Use `--hooks-again` to restore removed hooks, also with `--host <name>`.
- Setup and undo use `flock` beside the list. Each settings change records the path, link identity and destination,
  the hashes before and after, and the path and hash of the private copy before replacing the file.
  If removing hooks by hand restores the exact bytes from before setup, a retry treats it as an interrupted run and adds them again.
  Run undo after an interruption. Old records without that proof need a manual comparison with the copy.
  Both commands reread the settings and check the link just before rename or deletion. An editor that writes in
  the brief interval between that check and the rename or deletion can still lose its change. Close editors first.
  On a linked machine the list is `.claude-host-hooks.json` in Mission's data folder beside its bin directory.
  A changed link, a read-only file or a damaged copy stops that file. Check both paths before trying again.
- `--undo` puts the files back as they were before the last run that changed one, byte for byte. One that was changed since stays, and is named.
  For all runs use `--remove --no-launchers --no-skill` to take out our hooks everywhere on the local list.
  Use `--host <name> --remove` on linked machines. Compare the dated copies to recover earlier settings exactly.
  With `--settings <file>` only that file is changed, with its own entry on the same list.
- On a linked host `mission-setup --host <name>` puts the guard there too, beside the Stop and the compaction hook, in each settings.json of
  Claude Code it finds. The guard there asks nothing of home: it knows a lead by its token file, and a doer or a reviewer by the
  record that the Paseo there keeps of it (the birth tag, else the labels). It refuses the same starts.

What Claude Code does with them (a made-up API, versions 2.1.290 and 2.1.358, plain tools, 12-26):

- A running session reads a changed settings.json at once, also one that was not there when it started.
- A Stop or a SessionStart hook that is late waits its own time out and blocks nothing. A late guard lets the call run.
- A Claude Code before 2.1.295 does not know `onFailure` and passes over it. The setup names a machine with such a version. A wrong value of
  the word makes a newer one drop the hook and say nothing, so only the exact word is ours.
- In code mode the calls are made by a script. Anthropic's documentation says that the hooks run there under the tool's usual name. That was
  not tried here. So the install counts as kept only after one harmless refused start in a live lead and one in a doer.

### Before the install

A doer that has only its labels loses its right to write at the install. So before it: find each one
(`mission doctor` of the new build names it and changes nothing), then put it on the page's Doer: line, adopt it, or stop it.

The hook files of the Claude accounts need the new matcher, which `bun bin/mission-setup.ts` writes. Until then an ordinary lead's
`paseo run` is refused, since its hook already runs for shell commands, and `create_agent` is not. A private home gets it by itself at its next open.
An older build refuses to open a private home that has the new matcher: before a way back, see docs/handoff/mediator-2.md, "Slice crew-door".

## A doer that is closed or gone (stop-gone)

`mission doer stop` frees the place in each of these cases. Without it a doer that nobody can end holds one of the five places.

- Paseo says closed: there is no turn to end, so the stop asks for none. The rest is as ever: archived, revoked, its streams logged.
- Paseo says that it has no such agent. It says so of an agent that is gone, and of one that it keeps a record of and has not loaded. So
  the stop reads the list again. Closed, or gone: it goes on. At rest or with an error (a daemon that started again loads an agent only
  when it is needed): it goes on too, as an archive takes such a record. There and running: it ends with Paseo's error and the place stays.
  The same for every other error, such as no answer.
- Only the place is left, and no daemon lists its agent: the stop logs the streams, frees the place and ends the worktree. It makes no
  call to Paseo for the agent. With no `--id` and more than one such place it names them and stops.

"No daemon lists it" counts only when every daemon that the command reaches has answered, and the place's own host is one of them. If
not, the stop is refused and names who did not answer: that doer may live. The other Paseo of this machine counts too, when the config
names it and it is not reached: it is off, it is just starting, or its socket refuses. It is named only for a doer that its home has a record of
(`<its home>/agents/<folder>/<id>.json`, not archived, or one that does not read). So a Paseo that is off holds up the stop of its own doers only.

When that Paseo is off for good, a person ends the wait for that one doer, in one of two ways:

- start that Paseo once, run the stop again, and switch it off again; or
- move that one record file out of `<its home>/agents`, and run the stop again. That Paseo does not know the agent any more when it is started.

The command reaches the hosts with a lead now, and a stop also the hosts of the places. When the lead has moved to another host, the worktree
of the old place stays on the host that it left. The same rules hold for the reviewer. A short id that fits a doer and the reviewer ends
nothing: the stop names both and asks for more of the id.

The worktree of a doer is found by its path, and two machines can have the same path. So a start and a stop at home take only a workspace
that a daemon of this machine holds. One of a linked host on that path, and the agents in it, do not count. A workspace whose daemon does
not say where it is counts as one that uses the folder: the worktree stays.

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

- The mission tool of a lead at home runs in Paseo and has no linked hosts. It frees a place at home when home does not list the agent,
  and cannot say that some other host did not answer. It frees no place on a host: the `mission` command does that.
- A Paseo at home that cannot start an agent once for a key starts it as before: when the command dies in that moment, a doer
  can be there that no place names.
- A list of agents that comes whole but leaves out a doer that lives frees that doer's place: a list is the only word there is on
  a doer that was archived. That doer is not taken in again by itself. It comes back by a rebuild of the file: move
  `.<slug>.crew` away by hand, and the next start writes it anew with every doer that lives.
- A start does not ask who did not answer, as a stop does: while the other Paseo of this machine is off, a start frees the place of a
  doer that only that Paseo has. When that Paseo is back, the doer is there with its tag and no place. Stop it, or adopt it.
- The stop of a doer that no daemon lists leaves its label and its birth tag, as there is no agent to write them on. A person who takes such
  an agent out of Paseo's archive later has a doer again: stop it once more.
- A doer that Paseo has closed and does not archive stays in the list. When the write of its label fails too, a second stop logs its
  streams and the decision a second time.
- A start that was cut and then lost with the file is no longer known. When its doer comes after all, it has no place.
- At home, the write check goes by the birth tag and the page's Doer: line, not by the file. The two differ when a place was given back and
  the tag stayed: a stop that was cut, or the list above that left a doer out. That doer still writes at home.
