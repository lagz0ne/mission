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

Open an account for the mission count and actions. Tapping a destination
starts a local example. Cancel goes back before a choice. Undo remains
available on the source row until the example reloads. No credentials,
account changes or settings are submitted.
