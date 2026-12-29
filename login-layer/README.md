# One Codex builder through the Mission login layer

The lead runs the kit on the same machine and under the same user as Mission's Paseo. The account owner only needs a browser. Keep this private directory outside any checkout. **Before the owner signs in**, explain that the builder's shell runs as the kit owner. As with a native profile today, it can read the login. It can also read the service keys, change routes and clear a block. Use one trusted builder and one login only. Before adding a second login, move both services and their private files under a separate OS account, deny the builder access to that account and its control commands, and restrict clearing blocks and assigning routes to the operator. Login names must be unique ignoring case.

## Prepare and start

Use OpenSSL 3, Bun 1.5.0, Codex (tested with 0.180.0), user systemd and the Linux amd64 CLIProxyAPI 8.1.40 release. From the checkout, with the release archive in `$archive` and a new absolute path in `$kit` (parent exists, no spaces):

```sh
login-layer/prepare.sh "$kit" "$archive" solo
ctl="$kit/control"
systemd-analyze --user verify "$kit"/mission-login-*.service
"$ctl" start
"$ctl" status
```

Preparation checks both archive and extracted binary hashes and writes files only. Start enables two independent user units. Each has 512 MiB MemoryMax, no swap and restart on failure. Neither belongs to the controller or Paseo. The layer listens on 127.0.0.1:18316 and the proxy on 127.0.0.1:18317. Keep both ports and both unit names exclusive to this kit. Running the proxy through the kit checks the binary again, validates the active logins and regenerates its private config.

Both ports require HTTPS. Preparation makes two independent private CAs, each signing one server certificate for 127.0.0.1, then discards the signing keys. The two server keys stay in the private kit at mode 0600. The builder process gets only the layer CA through `CODEX_CA_CERTIFICATE`. This leaves system trust, other profiles and tool environments alone. The layer verifies the proxy CA and pins the exact server certificate for both Responses and management queue requests. Neither connection falls back to plaintext.

If a leaf or CA is not yet valid, startup stops with status 78 and `layer-certificate-not-yet-valid` or `proxy-certificate-not-yet-valid`. Check the machine clock and the certificate’s start date with `openssl x509 -noout -startdate -in "$kit/layer.pem"`. Repeat for `layer-ca.pem`, `proxy.pem` and `proxy-ca.pem`. A proxy handshake failure after a clock rollback returns 503 with the proxy mark and leaves the login unblocked.

**Renew before 365 days.** On startup the proxy wrapper logs its certificate and CA expiry dates in UTC. The layer logs both pairs. An expired leaf or CA stops startup with status 78 and the fixed mark `layer-certificate-expired` or `proxy-certificate-expired`. Check each expiry with `openssl x509 -noout -enddate -in "$kit/layer.pem"` and the same command for `proxy.pem`. Expiry stops new TLS handshakes. Between turns, shut down the builder's app-servers, run `"$ctl" stop`, then `"$kit/certificates.sh"`, then `"$ctl" start` and relaunch the builder to load the new trust. The login stays in place. If renewal fails, leave the services stopped and repeat after fixing the cause.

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

The wrapper retains the real home, PATH, runtime and selected Paseo identifiers, drops inherited provider secrets, and writes a dedicated Codex config. The provider uses `https://127.0.0.1:18316/v1`, Responses, `supports_websockets = false` and zero request and stream retries. Each app-server gets a separate random MISSION_ROUTE_KEY in its environment. The shell policy excludes the key and CA setting from commands. Only its hash names the key file. A model listing can start another app-server without disturbing the first. The wrapper expires its key on normal cleanup. Always end the assignment even if a process was killed abruptly.

Keep `layer-trial` out of both `rotation.accounts` and `rotation.fallback`. In `server/rotation.ts` the doer filter excludes providers outside those lists before planning moves or resumes. The Codex watch excludes doers in `src/mission/codex-watch.ts`. A refusal or full login can therefore leave this builder stopped until the lead intervenes. Scratch Paseo 0.22.3 reported no separate usage for this entry. When there are multiple profiles, `server/profile-usage.ts` asks through open agents and can omit profiles with no reading. Do not infer free capacity or add the layer's counts to the shared account's usage.

**Compaction.** In an offline trial with synthetic replies, Codex 0.180.0 used a single streaming `POST /v1/responses` for `thread/compact/start`. The layer applied the same route and prefix, and CLIProxyAPI 8.1.40 sent the request to the selected provider's `/responses` path. The next turn completed on the same thread. Keep the layer restricted to that one streaming endpoint. A separate `/v1/responses/compact` request gets 404.

## Observe and recover

* Inspect `journalctl --user -u mission-login-proxy.service` for the kit's fixed messages. The proxy's own output is discarded. A wrong binary hash, expired certificate or invalid login configuration exits with status 78 and leaves the unit failed. Correct the cause before starting it again. An unexpected proxy exit gets a restart after four seconds. Check port 18317 and the certificates.
* The layer allows 600 seconds for the first body byte, including the time to establish TLS. This allows ten minutes of silence while the provider starts. A stall gives HTTP 504 with `proxy-first-byte-timeout`. Early proxy heartbeats are off so a refusal can still return its original HTTP status.
* After streaming begins, the proxy sends SSE comments every 15 seconds during silence. Four missed intervals (60 seconds between reads) give `proxy-idle-timeout` in the layer journal and a `response.failed` event if HTTP 200 was already sent. Check `journalctl --user -u mission-login-layer.service` for either layer timeout. Incoming connections get 30 seconds of idle time before forwarding.
* Codex 0.180.0 needs an actual event. In offline trials with CLIProxyAPI 8.1.40, the previous limits stopped one turn after 240 seconds without a first byte (HTTP 504) and another at 300 seconds after `response.created` despite the proxy comments. The builder now allows 1,800 seconds between events. With these settings both 315-second silences completed on real Codex 0.180.0 with synthetic replies. There is no whole-turn deadline. If the model stays silent even longer, the lead can see a failed turn with `stream disconnected` and `idle timeout` in Codex, without a layer timeout. Neither client nor proxy retries the turn. Check the thread and tool effects before resuming.
* `usage.jsonl` records one row from each completed or incomplete Responses event, including input, output and cached input. Cached input is part of input. A cut before a terminal event produces no usage row. Codex and Paseo still have their own session history.
* `limits.jsonl` contains numeric limit fields correlated by trace or `unknown`. Only the layer reads the proxy queue. Never dump it. It can contain credentials. A 429 marks `full` and leaves the login unblocked. The proxy can rewrite a retry delay.
* A traced provider 401/403 returns the proxy's response body, creates `blocked/solo` and adds one row to `alerts.jsonl`. Further requests stop locally across restarts. After human review and resolution, use `"$ctl" clear solo`. A proxy authorization refusal without a trace gives `proxy-refused` and leaves the login alone.
* On a connection or certificate error check both journals and the dates above. An expired layer certificate can fail in Codex before HTTP. If the proxy certificate expires while running, the next failed connection returns HTTP 503 `proxy-certificate-expired`. Renew the kit. For other `proxy-down` replies check the proxy unit, port and certificate pin. To pause routing use `"$ctl" route trial mission mediator-2 doer - gpt-6.3-astra codex-auto-review` (`no-route`). Repeat the original route command to restore it. Changes apply on the next request. In-flight streams keep their original login.

**Effect on other Codex sessions.** In 8.1.40 the device flow exchanges a fresh grant, `internal/runtime/executor/codex_executor_auth.go` refreshes against the selected record under its own file lock, and `sdk/auth/filestore.go` deletes a local file. The kit uses a separate auth folder. None of these local paths writes, renews or signs out a lead's native profile. A failed attempt stays separate too. The source cannot guarantee the provider's session policy. Expect shared account limits and possible impact to every session from an account-wide restriction. Real sign-in, renewal and remote revocation were outside the offline checks.

## Way back

Between turns, return the builder to its original native provider or retire it. Run `"$ctl" end trial` to invalidate every key for this assignment. Remove only `layer-trial` and reload Paseo settings. Use `"$ctl" stop` for a temporary stop or `"$ctl" remove` to stop and disable both services and remove their user-unit links. The kit directory, unit templates and private login remain. Deleting credentials requires a separate decision. Removing the services does not revoke the remote grant.
