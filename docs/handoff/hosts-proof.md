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
