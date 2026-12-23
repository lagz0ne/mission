# Remote doer under a home lead

Implementation and isolated tests only. Provisioning, transport setup, installation, retagging and migration await separate approval.

A home operator would verify the exact trusted daemon server ID, full agent UUID, mission key, birth metadata and workspace against the already placed agent. Confirm one home lead and the complete Doer line in live creation order with independent additional reasons. The home-only issuer in server/remote-doer.ts returns a random bearer token once. Only its hash and binding persist in the private .doer-tokens.json file (0600) beside the ledgers. A grant reserves a slot until withdrawn.

Deliver only through an authenticated encrypted channel to an isolated client for that agent. Keep the secret in that client's protected secret storage. Never put it in prompts, command arguments, shared environment, logs, shell history, project files, the lead shim or a bridge. A bearer secret can be copied. Withhold issuance if the client cannot isolate it. Pin the destination and disable redirects. Use the loopback controller through a protected authenticated tunnel, POST /doer, Authorization Bearer. Send one MCP request at a time without identity headers. No client or delivery mechanism is installed here.

Home checks the grant on each call, reads daemon records directly and checks the assignment again before ledger append. The ordinary doer role and ownership rules apply. Cross-mission who, arbitrary checks and remote worktree management are unavailable. Missing evidence blocks access. Local management requires an explicit local ID while a remote doer is assigned.

Before stop, move, replacement or suspected exposure, withdraw all grants for the full UUID on home with the issuer's withdraw operation. Verify the old credential fails on the open connection, remove its client copy and close transport. Reconcile the live roster and renumber the Doer line before filling a gap. A replacement needs fresh verification and a new secret. A successful earlier write remains on the ledger.
