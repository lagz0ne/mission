# Handoff: mission/hosts

Generation 1 was started on the live daemon by mistake and stopped at once by mission/embed (12-15); it did no work.
This generation runs on Mission's own daemon: it is also the trial of that daemon (mission/embed, leg ask-pair).

## Start here
1. Read the mission page: docs/missions/hosts.md (agreed by the human 12-15).
2. Run `mission road mission/hosts` and `mission ledger mission/hosts --verify`.
3. The research is in docs/research/hosts.md; its last section is the ask (leg ask-pick). Build legs wait on it.

## Done
- Research (docs/research/hosts.md) and the probe of routed calls (scripts/hosts-probe.ts, PASS 12-15).
- The human said yes to the four picks (12-15). Build legs on the road under build.
- b-nport: server/many-port.ts (manyPort; bothPort is its case of two), server/daemon-port.ts portOn + hostPort.
- b-mcp: server/lead-mcp.ts, the mission tools over HTTP for remote leads; tokens by hash; checks refused until b-checks.

## How
- The probe: `bun run build`, then `bun scripts/hosts-probe.ts` (about 30s). A is started by `mission daemon`, B by
  `paseo daemon start --home` with PASEO_NODE_ENV=development, for Paseo's `mock` provider (no login); mission daemon
  passes no PASEO_ variable on.
- Ship: `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`. Checks run on the main checkout, so a
  stream's check passes only once its commit is on main.

## Traps
- Write checks without backslashes: `mission ledger --verify` doubles them (parity with the bash CLI's jq @tsv and
  read -r, src/mission/ledger-cmds.ts), while close runs a check as written. Use a bracket class (`'^[*][*]Pick'`) or
  `grep -F`. mission/embed takes the fix to the human.
- scripts/hosts-smoke.ts is mission/embed's; the probe is a separate file so the two do not clash.
- Paseo's `mock` provider refuses `mcpServers`: a test of a lead's MCP entry needs a real provider (a login) or a check
  of B's refusal message, as the probe does.
