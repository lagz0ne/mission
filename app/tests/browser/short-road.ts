// What `mission road` prints in short, printed by b5b56904 over the worlds of tests/short-worlds.ts: made-up data. This
// branch's command still prints the whole road. Once it prints the short one, the drift test reads the command itself
// for it, and this copy can go.
export const shortRoads = [
  `acme/site · road · 12-25 05:00 UTC
██████░░░  6 of 9 legs done · 0 proven by a run · now: build, copy

  ▶  build  Build the pages from the new data                      ◀ now
            blocks: ship (next)
            · build.5      part 5                                    [no check]
            · build.4      part 4                                    [behavior, not run]
            · build.3      part 3                                    [no check]
            · … 2 more open streams
  ▶  copy   The words of each page                                 ◀ now
            · copy.4       part 4                                    [behavior, not run]
            · copy.3       part 3                                    [no check]
            · copy.2       part 2                                    [behavior, not run]
            · … 1 more open stream
  ✔? old-3  Old 3 is in
  ✔? old-4  Old 4 is in
  ✔? old-5  Old 5 is in
  ✔  … 3 more done legs, 1 open stream on them (mission road acme/site --all)
  ○  … 1 more next leg (mission road acme/site --all)
  ◎  end    Done when, in the mission page
  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word`,
  `acme/zero-issues · road · 12-25 05:00 UTC
█░░  tx-root: 1 of 3 legs done · 0 proven by a run · 1 your word · now: tx-root, tx-root-write-path · waits on you: ask-top-bar

  ?  ask-top-bar        ◀ waits on you · asked 10h ago
                        The top bar holds the name and the way back. Where does the
                        round's count go? Pick: beside the name. Reason: it is read
                        first. A: beside the name. B: under it, on a line of its
                        own.
                        shapes: top-bar-count (next), top-bar-phone (next), crew
                        (next)
  ▶  tx-root            The second round: every write go… · 1 of 3 ◀ now
                        blocks: crew (next), ship-round-two (next), docs-round-two
                        (next), bench-round-two (next)
                        · tx-root.5    part 5                                    [no check]
                        · tx-root.4    part 4                                    [behavior, not run]
                        · tx-root.3    part 3                                    [no check]
                        · … 2 more open streams
  ▶  tx-root-write-path One write path for the ledger and the car… ◀ now
                        · tx-root-write-path.5 part 5                                    [no check]
                        · tx-root-write-path.4 part 4                                    [behavior, not run]
                        · tx-root-write-path.3 part 3                                    [no check]
                        · … 3 more open streams
  ✔? one-root           The first round: one list for all · 1 of 1
  ✔  one-root-list      a1b2c3d: the list reads once
  ✔☺ tx-root-read-all   The human, 12-24: read all first
  ○  … 6 more next legs, 1 open stream on them (mission road acme/zero-issues --all)
  ◎  rounds             Long run: round after round, in the mission page
  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word`,
  `acme/new-site (acme/site) · road · 12-25 05:00 UTC
██████████████████████████████████░░░░░░  44 of 51 legs done · 0 proven by a run · waits on you: ask-1, ask-2, ask-3, ask-4, ask-5 and 1 more

  ?  ask-1  ◀ waits on you · asked 5h ago
            Which logo for page 1? Pick: the round one.
            shapes: ship (next)
            · ask-1.5      part 5                                    [no check]
            · ask-1.4      part 4                                    [behavior, not run]
            · ask-1.3      part 3                                    [no check]
            · ask-1.2      part 2                                    [behavior, not run]
            · ask-1.1      part 1                                    [no check]
  ?  ask-2  ◀ waits on you · asked 4h ago
            Which logo for page 2? Pick: the round one.
  ?  ask-3  ◀ waits on you · asked 4h ago
            Which logo for page 3? Pick: the round one.
  ?  ask-4  ◀ waits on you · asked 4h ago
            Which logo for page 4? Pick: the round one.
  ?  ask-5  ◀ waits on you · asked 4h ago
            Which logo for page 5? Pick: the round one.
  ?  ask-6  ◀ waits on you · asked 4h ago
            Which logo for page 6? Pick: the round one.
  ✔? old-41 Old 41 is in
  ✔? old-42 Old 42 is in
  ✔? old-43 Old 43 is in
  ✔  … 41 more done legs (mission road acme/site --all)
  ○  … 1 more next leg (mission road acme/site --all)
  ◎  end    Done when, in the mission page
  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word

open, on no leg: stray`,
  `acme/site · road · 12-25 05:00 UTC
░░  0 of 2 legs done · 0 proven by a run

  ○  … 2 more next legs (mission road acme/site --all)
  ◎  end    Done when, in the mission page`,
];
