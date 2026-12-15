# Mission: hosts-proof

Goal: the running proof of mission/hosts (Done when, item 3). A throwaway lead, started on another machine with
`mission start mission/hosts-proof --host <name>`, uses its ledger, road and claims at home through the mission tools
over HTTP, and gets a `mission send` from a lead at home. mission/hosts starts it, watches it and retires it.

The human said yes to this run on 2026-12-15 (mission/hosts, leg ask-proof).

## Done when
1. The lead opens a stream whose check fails, makes it pass in its worktree on its host, and closes the stream: the
   check runs on its host and the close keeps the result.
2. It claims a file, and `mission who` at home shows the claim with the lead and its host.
3. It gets a `mission send` from mission/hosts and answers with one.

## Must not
- Change any code, commit or push. The work is in the ledger only.
- Write a secret, a host name, a home path, a user name or an email in the repo or the ledger.
