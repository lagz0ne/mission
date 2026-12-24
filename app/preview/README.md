# Accounts sample

From `app/`, run the following with the workspace's Bun and Node.

```sh
bun run build:one-place
node node_modules/.bin/vp preview --config preview/vite.config.ts --host 127.0.0.1 --port 4173
```

Open <http://127.0.0.1:4173/accounts>. Serve only `dist/one-place/` at a site root
with an HTML fallback to `index.html`. Choose All good, One low or One dead.
All names, missions and balances in the static build come from
`src/paseo/one-fixtures.ts`. The client has no app transport or login links.

The regular app keeps both original pages unless its server starts with
`APP_ONE_PLACE=1`. The option reads the existing login and profile reports.
It skips the account identity cache write and app's scheduled token checks.
The option groups accounts by service and sorts by remaining room. It
prefers the sign-in label in the matching usage report, then the profile
label. An unnamed token gets a number within its service. The sample includes two services
for which the app has no inventory yet.

Open an account to see its missions. A lead and doer in one mission share
a destination. Running work waits until the turn ends. Other work blocks
removal. Confirming shows a local example only. Add and Sign in again
cannot start a login.
