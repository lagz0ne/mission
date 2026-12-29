# One Codex builder through the Mission login layer

The lead runs the kit on the same machine and under the same user as Mission's Paseo. The account owner only needs a browser. Keep this private directory outside any checkout. Its owner can read credentials. This design assumes trusted processes under that user.

## Prepare and start

Use Bun 1.5.0, Codex (tested with 0.180.0), user systemd and the Linux amd64 CLIProxyAPI 8.1.40 release. From the checkout, with the release archive in `$archive` and a new absolute path in `$kit` (parent exists, no spaces):

```sh
login-layer/prepare.sh "$kit" "$archive" solo
ctl="$kit/control"
systemd-analyze --user verify "$kit"/mission-login-*.service
"$ctl" start
"$ctl" status
```

Preparation checks both archive and extracted binary hashes and writes files only. Start enables two independent user units. Each has 512 MiB MemoryMax, no swap and restart on failure. Neither belongs to the controller or Paseo. The layer listens on 127.0.0.1:18316 and the proxy on 127.0.0.1:18317. Keep both ports and both unit names exclusive to this kit. Running the proxy through the kit checks the binary again, validates the active logins and regenerates its private config.

## Sign in once

The owner or workspace administrator enables **Enable device code authentication for Codex CLI** under ChatGPT Settings → Security. Run `"$ctl" sign-in solo` in the lead's private session. Give only the displayed link and code directly to the owner in that chat. Keep the command running while the owner opens the link, enters the code and approves. Keep codes out of transcripts shared with others, issue trackers and the mission ledger.

CLIProxyAPI's `sdk/auth/codex_device.go` polls for up to 15 minutes. The server can expire a code sooner. Its response struct gives no guaranteed validity period. There is no local callback to forward. The binary can exit zero on failure. Wait for the kit's **signed in** and exit zero, which require a single saved Codex record with access and refresh tokens. On **not signed in**, let the attempt end and run the same command for a fresh code. Protect the private attempt diagnostics under `stage/`. An existing staged or active login prevents another attempt.

```sh
"$ctl" activate solo
"$ctl" route trial mission mediator-2 doer solo gpt-6.3-astra codex-auto-review
"$ctl" entry trial
```

Activation moves the staged record into the watched `auth/` directory with prefix `solo`. A staged login alone cannot serve requests. Never copy a native profile's login. Use only the kit to add records.

## Connect the one builder

Merge the object printed by `entry` into **agents.providers** in Mission's Paseo settings, preserving its other entries. It supplies `layer-trial`, enabled, extending `codex`, with command `["<kit>/control", "builder", "trial"]` and `CODEX_HOME=<kit>/profiles/trial`. The output fills in absolute paths. Reload daemon settings (`reloadDaemonConfig`), confirm the provider and choose **layer-trial/gpt-6.3-astra** for just the assigned doer in **auto-review** mode. The alias names the assignment. Anyone using that alias gets its route. The second allowed model is for Codex approval reviews. The scratch test verified the mode and ordinary turns, without triggering an actual guardian review. The client's model list can include models outside this route.

The wrapper retains the real home, PATH, runtime and selected Paseo identifiers, drops inherited provider secrets, and writes a dedicated Codex config. The provider uses `http://127.0.0.1:18316/v1`, Responses, `supports_websockets = false` and zero request and stream retries. Each app-server gets a separate random MISSION_ROUTE_KEY in its environment. The shell policy excludes it from commands. Only its hash names the key file. A model listing can start another app-server without disturbing the first. The wrapper expires its key on normal cleanup. Always end the assignment even if a process was killed abruptly.

Keep `layer-trial` out of both `rotation.accounts` and `rotation.fallback`. In `server/rotation.ts` the doer filter excludes providers outside those lists before planning moves or resumes. The Codex watch excludes doers in `src/mission/codex-watch.ts`. A refusal or full login can therefore leave this builder stopped until the lead intervenes. Scratch Paseo 0.22.3 reported no separate usage for this entry. When there are multiple profiles, `server/profile-usage.ts` asks through open agents and can omit profiles with no reading. Do not infer free capacity or add the layer's counts to the shared account's usage.

## Observe and recover

* `usage.jsonl` records one row from each completed or incomplete Responses event, including input, output and cached input. Cached input is part of input. A cut before a terminal event produces no usage row. Codex and Paseo still have their own session history.
* `limits.jsonl` contains numeric limit fields correlated by trace or `unknown`. Only the layer reads the proxy queue. Never dump it. It can contain credentials. A 429 marks `full` and leaves the login unblocked. The proxy can rewrite a retry delay.
* A traced provider 401/403 returns the proxy's response body, creates `blocked/solo` and adds one row to `alerts.jsonl`. Further requests stop locally across restarts. After human review and resolution, use `"$ctl" clear solo`. A proxy authorization refusal without a trace gives `proxy-refused` and leaves the login alone.
* A connection failure at the layer port means check the layer. A layer reply marked `proxy-down` means check the proxy. To pause routing use `"$ctl" route trial mission mediator-2 doer - gpt-6.3-astra codex-auto-review` (`no-route`). Repeat the original route command to restore it. Changes apply on the next request. In-flight streams keep their original login.

**Effect on other Codex sessions.** In 8.1.40 the device flow exchanges a fresh grant, `internal/runtime/executor/codex_executor_auth.go` refreshes against the selected record under its own file lock, and `sdk/auth/filestore.go` deletes a local file. The kit uses a separate auth folder. None of these local paths writes, renews or signs out a lead's native profile. A failed attempt stays separate too. The source cannot guarantee the provider's session policy. Expect shared account limits and possible impact to every session from an account-wide restriction. Real sign-in, renewal and remote revocation were outside the offline checks.

## Way back

Between turns, return the builder to its original native provider or retire it. Run `"$ctl" end trial` to invalidate every key for this assignment. Remove only `layer-trial` and reload Paseo settings. Use `"$ctl" stop` for a temporary stop or `"$ctl" remove` to stop and disable both services and remove their user-unit links. The kit directory, unit templates and private login remain. Deleting credentials requires a separate decision. Removing the services does not revoke the remote grant.
