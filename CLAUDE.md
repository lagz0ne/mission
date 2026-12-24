# mission

Mission-based development for Paseo, as a Paseo plugin.

## Words

- **Mission**: one piece of work. Its key is `<project>/<slug>`.
- **Lead**: the one agent that holds a mission. It plans, delegates, reviews, accepts and reports. Only registered Mission doers build, validate and fix the work.
- **Ledger**: an append-only JSONL file for each mission. It holds streams, checks and handoff gates.
- **Road**: the legs of a mission, each done, now, next, ask or cut. Every report shows it.
- **Generation**: a count of the leads a mission has had. A lead keeps one session for its whole mission; Paseo compacts it inside the 400k window. The count goes up only when the human starts a parked mission again with `mission start`; the new lead reads the handoff file.

## Rules

- Keep the JSONL ledger format. Ledgers made by the old bash `mission` CLI must still read.
- Keep the command names and the output of the bash CLI. A change needs Duke's yes, written in the handoff file.
- No secrets, tokens, host names or home paths in the repo. Put machine facts in the config file.
- One small commit for each change. The message says what and why.
- Before you call a leg done: run the checks, then ask codex for a cross-review of the diff.
- A speed claim needs the bench script in this repo (median of N runs). Say that numbers on a shared box are rough.
- Do not change the live tools in `~/.local/bin` or `~/.claude/settings.json`. The switch-over waits for Duke's yes.
