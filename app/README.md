# Mission app

The app people open for Mission (see `docs/missions/app.md` at the repo root). First slice: the
Board screen, read from the ledgers through the mission tools of the repo (`../src/mission`).

Built from the [tinker-app](https://github.com/lagz0ne/tinker-app) template: Tinker
(`@tinkered/core`, `@tinkered/react`, `@tinkered/bun`), Vite, Tailwind v4, shadcn on Base UI, and the
Mission theme (`brand/theme.css`).

## Run

```bash
bun install
OTEL_SERVICE_NAME=mission-app VICTORIA_TRACES_URL=http://127.0.0.1:9/traces \
  VICTORIA_LOGS_URL=http://127.0.0.1:9/logs bun run dev   # page on :5173, server on :3001
```

- `DEV_PORT` and `API_PORT` move the two ports.
- `PASEO_URL` is the Paseo daemon's socket; the server holds the one link to it (`cmds/server.ts`, the
  `daemonUrl` tag in `src/paseo/bridge.server.ts`). Unset: `ws://127.0.0.1:6767/ws`, the daemon's default.
  With `"daemon": "own"` in the mission config file (or `MISSION_DAEMON=own`) the server links to Mission's own
  daemon instead (`mission daemon`): the Unix socket in its home (`daemonHome`), with the home's token
  (`src/paseo/own.server.ts`).
- `APP_LEDGER_DIR` names the ledger folder. Unset, the board reads the repo's scrubbed fixtures
  (`../test/fixtures/ledgers`).
- Set `APP_TOKEN_PROBES=1` only on the live server with `NODE_ENV=production`. Every 30 minutes it checks
  each distinct enabled Claude token login across Home and linked servers with a one-output-token request.
  A 401 or 403 delays the next automatic attempt for a day. A replacement token or **Probe now** skips the wait.
- For a production sign-in proxy with `APP_GATE=off`, set `APP_PROXY_SECRET_FILE` to the path of a
  private file owned by the app user (mode 0600). Have the proxy replace `x-mission-door` after
  sign-in with the same random value. Restart the app after changing the file. An unreadable,
  empty or shared file blocks protected requests. Cloudflare requires HTTPS and either this check
  or the app's own sign-in. Keep the value out of environment variables and logs.
- `APP_UPDATE_ROLL` is off by default. Updates previews eligible changes. On one production worker,
  set `APP_UPDATE_ROLL=server:<linked server ID>` for one link, or `APP_UPDATE_ROLL=1` for all links.
  Before setting `APP_UPDATE_ROLL=1`, check that no two linked Paseos share a Claude Code or Codex installation.
  Home is never updated. A successful home turn qualifies the installed Claude Code or Codex version.
  The worker checks idle twice, five minutes apart, then asks Paseo for latest again. A newer result
  after installation pauses rollout until tested at home. A failed update stops all links across restarts.
  Only **Check now** can lift the stop after verifying the installation and models on that link.
  If the old version is still installed, two fresh idle readings are required before another attempt.
- The three telemetry keys are required by the template's telemetry (a missing one exits 78); an
  address that answers nothing is fine for dev.

## Checks

```bash
bun run check:plain   # tinker check: types, rules, graph, tests, exits, effects
bun run test          # the tests (vitest: server project on Bun)
bun run check         # tsc, tests, build
```

## One Core

The mission tools at the repo root import `@tinkered/core` from the root's `node_modules`, a second
copy of the app's version. Two Cores do not know each other's units, so the app loads the root's
tools on its own Core: `scripts/one-core.ts` (a Bun plugin, preloaded by `bunfig.toml` and used by
`scripts/build-server.ts`), the `@tinkered/core` alias in `vite.config.ts` (tests), and the
`paths` entry in `tsconfig.json` (types). All three stay
as long as the root has a `node_modules` of its own: the same version in two folders is still two Cores.
