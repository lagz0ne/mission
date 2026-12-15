# Handoff: mission/hosts-proof

A throwaway mission: the proof run of mission/hosts. Use the mission tools (MCP server "mission") for every ledger,
road and claim step. Do not change code, commit or push.

## Start here
1. Read docs/missions/hosts-proof.md.
2. Call the road tool for mission/hosts-proof.
3. Make the road: leg `run` now "the proof steps", then leg `end` next "Done when".
4. Open stream `p1` on leg run, with the check `test -f proof-ok.txt`. It fails now: the file is not there.
5. Create the file `proof-ok.txt` (one line, "ok") in your worktree. Do not commit it.
6. Close stream `p1` with the reason "proof file made on this host". Its check runs again at close and passes.
7. Claim `docs/handoff/hosts-proof.md` for mission/hosts-proof.
8. Send mission/hosts: "hosts-proof: p1 closed, claim made; waiting for your send".
9. Wait. When a message from mission/hosts comes, send mission/hosts: "hosts-proof: got your send", set leg run done,
   and end your turn with WAITING: human - nothing more; mission/hosts retires this lead.

## Run 2: the mission command on this host (generation 2 and later)
Run 1 above is done (p1 closed). Do not open p1 again. This run uses the `mission` command in your shell, the path your
first prompt names, not the MCP tools, for every step below.
1. In your shell: `echo "$PASEO_AGENT_ID"` and `mission road mission/hosts-proof`. Note on leg run2 what each printed
   (the id: its first 7 signs only).
2. `mission leg mission/hosts-proof run2 now "the mission command on this host"`.
3. `mission open mission/hosts-proof p2 "a check that calls mission" --check "mission road mission/hosts-proof | grep -q run2" --leg run2 --baseline-ok "the leg is there already; this proves the check reads home"`.
4. `mission close mission/hosts-proof p2 "the check read the road through the mission command"`. Its check runs on this
   host and calls mission while the close waits: it must not hang.
5. `mission log mission/hosts-proof p3 "x"` from a folder outside your worktree with `env -u PASEO_AGENT_ID`: it must
   say "no lead of this host works here". Note what it printed on leg run2.
6. `mission send mission/hosts "hosts-proof run2: done, see leg run2"`, set leg run2 done with the shell, and end your
   turn with WAITING: human - nothing more.
