# Accounts sample

From `app/`, run the following with the workspace's Bun and Node.

```sh
bun run build:one-place
node node_modules/.bin/vp preview --config preview/vite.config.ts --host 127.0.0.1 --port 4173
```

Open <http://127.0.0.1:4173/accounts>. Serve only `dist/one-place/` at a site root
with an HTML fallback to `index.html`. Choose a sample state at the top.
All names, missions and balances in the static build come from
`src/paseo/one-fixtures.ts`. The client has no app transport or login links.

## Regular app

The default still opens the original Accounts and Harnesses screens.
With `APP_ONE_PLACE=1`, Accounts lists recorded usage by service, then
projects and their missions. Open a mission for its assignments and
required tools. The age beside a balance dates its last observation.
“Last known” keeps an offline mission visible. “Configured” identifies a
local GitHub entry. “Required” describes the project's requested tools
and accounts. Neither label verifies a current sign-in.

The overview and mission detail never run a token check. The production
schedule has its own switch, `APP_TOKEN_PROBES=1`. While the overview
option is on, account reads leave the saved login history unchanged.

The links below Projects open the original management screens. Their
actions still work and can change real settings.

- **Manage accounts** (`/accounts/manage`) keeps Probe now, sign-in,
  enable and disable, work transfers, retirement, defaults and rolling.
- **Harnesses** (`/harnesses`) keeps model pins, ordering and the
  auto-compact rollout across servers.

The production builds exclude this preview, the example data and the
simulated actions. Run `bun run check:tests` after building both to verify.
