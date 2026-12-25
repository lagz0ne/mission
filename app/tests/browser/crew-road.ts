// What `mission road` prints of a mission's agents, printed by branch crew-see (79a0e897) over the worlds `crews` of
// report-worlds.ts: made-up data. The browser tests draw it, as no command runs there; the drift test reads this copy and the
// command itself.
export const crewRoads = [
  `acme/site · road · 12-25 05:00 UTC
██████░░  6 of 8 legs done · 0 proven by a run · now: build
doers 4 of 5: bbbbbbb running, home · ccccccc at rest, hosta on site-d2 · fffffff host hostb lost, on site-d3 · eeeeeee starting, home
not registered: ddddddd running, hosta, "builder tests, the second · half", made by ccccccc
not registered: 9999999 host hostb lost, made by aaaaaaa, to be closed when its host answers
adopt it: mission doer adopt acme/site "<why>" --id ddddddd · or end it: mission doer close acme/site "<why>" --id ddddddd
chats for the human: 2 (7777777, 8888888)
agents as seen at 12-25 04:50 UTC: the controller has not looked since

All accounts are out. Waiting until 2026-12-25 11:30 UTC.

  ✔  … 3 more done legs (mission road acme/site --all)
  ✔? step-d Step d is in
  ✔? step-e Step e is in
  ✔? step-f Step f is in
  ▶  build  Build the pages from the new data                      ◀ now
  ○  docs   The docs page
  ◎  end    Done when, in the mission page
  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word`,
  `acme/site · road · 12-25 05:00 UTC
██████░░  6 of 8 legs done · 0 proven by a run · now: build
doers 1 of 5: bbbbbbb running, home
not registered: abcdefg running, home, made by aaaaaaa
not registered: abcdefh running, home, made by aaaaaaa
not registered: abcdefi running, home, made by aaaaaaa
not registered: abcdefj running, home, made by aaaaaaa
not registered: abcdefk running, home, made by aaaaaaa
not registered: abcdefl running, home, made by aaaaaaa
not registered: abcdefm running, home, made by aaaaaaa
not registered: abcdefn running, home, made by aaaaaaa
not registered: abcdefo running, home, made by aaaaaaa
not registered: abcdefp running, home, made by aaaaaaa
not registered: 2 more: abcdefq, abcdefr
adopt it: mission doer adopt acme/site "<why>" --id <id> · or end it: mission doer close acme/site "<why>" --id <id>

  ✔  … 3 more done legs (mission road acme/site --all)
  ✔? step-d Step d is in
  ✔? step-e Step e is in
  ✔? step-f Step f is in
  ▶  build  Build the pages from the new data                      ◀ now
  ○  docs   The docs page
  ◎  end    Done when, in the mission page
  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word`,
];

/** The same road with a reviewer whose place is lost, as `mission road` prints it now (the drift test compares them). */
export const reviewerRoad = `acme/site · road · 12-25 05:00 UTC
██████░░  6 of 8 legs done · 0 proven by a run · now: build
doers 1 of 5: bbbbbbb running, home
reviewer: 2222222 running, hosta
the reviewer's place of acme/site is gone: no verdict until the lead runs mission doer start acme/site "<brief>" --reviewer, which writes it anew from its live reviewer and starts none

  ▶  build  Build the pages from the new data                      ◀ now
  ✔? step-d Step d is in
  ✔? step-e Step e is in
  ✔? step-f Step f is in
  ✔  … 3 more done legs (mission road acme/site --all)
  ○  … 1 more next leg (mission road acme/site --all)
  ◎  end    Done when, in the mission page
  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word`;
