# mission

Mission-based development for Paseo, as a Paseo plugin.

## Words

- **Mission**: one piece of work. Its key is `<project>/<slug>`.
- **Lead**: the one agent that holds a mission. It plans, does the work, checks it and reports.
- **Ledger**: an append-only JSONL file for each mission. It holds streams, checks and handoff gates.
- **Road**: the legs of a mission, each done, now, next, ask or cut. Every report shows it.
- **Generation**: a fresh lead that takes over at a budget (3 compactions, 400k tokens or 24 h). It reads the handoff file.

## Rules

- Keep the JSONL ledger format. Ledgers made by the old bash `mission` CLI must still read.
- Keep the command names and the output of the bash CLI. A change needs Duke's yes, written in the handoff file.
- No secrets, tokens, host names or home paths in the repo. Put machine facts in the config file.
- One small commit for each change. The message says what and why.
- Before you call a leg done: run the checks, then ask codex for a cross-review of the diff.
- A speed claim needs the bench script in this repo (median of N runs). Say that numbers on a shared box are rough.
- Do not change the live tools in `~/.local/bin` or `~/.claude/settings.json`. The switch-over waits for Duke's yes.
