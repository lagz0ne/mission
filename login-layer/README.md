# Codex builders through the Mission login layer

The kit has two sides on one machine, each in its own OS account.

| Side | OS account | Holds | Commands |
| --- | --- | --- | --- |
| Services | The operator's, for the services only | Logins, routes, blocks, service keys, counts | `control` |
| Builder | The one that runs Mission's Paseo and its builders | One grant for each profile, and Codex's own folder for it | `launch` |

A **grant** is what the operator hands over for one profile: a ticket (a secret that starts sessions of that profile), the layer's port and its CA. A builder cannot read the services' folder, assign a route or clear a block. That holds only while the builder's account has no way into the services' account: no `sudo` rule, no shared group, no SSH key. `launch` can start a session, close it, and give up its own grant.

Builders share an account and trust each other: one can read another's grant. This kit prepares one login. Keep to one until routing over several logins is proven. The account owner only needs a browser. Keep both directories outside any checkout. Login names must be unique ignoring case.

## Prepare and start

**Services.** The services' account needs OpenSSL 3, `flock` from util-linux, Bun 1.5.0, the Linux amd64 CLIProxyAPI 8.1.40 release and a user systemd that runs without a login session. In that account, from a checkout, with the release archive in `$archive` and a new absolute path in `$kit` (parent exists, no spaces):

```sh
login-layer/prepare.sh "$kit" "$archive" solo
ctl="$kit/control"
systemd-analyze --user verify "$kit"/mission-login-*.service
"$ctl" start
"$ctl" status
```

Preparation checks both archive and extracted binary hashes and writes files only. Start enables two independent user units. Each has 512 MiB MemoryMax, no swap and restart on failure. Neither belongs to the controller or Paseo. The layer listens on 127.0.0.1:18316 and the proxy on 127.0.0.1:18317. Keep both ports and both unit names exclusive to this kit. Running the proxy through the kit checks the binary again, validates the active logins and regenerates its private config.

Both ports require HTTPS. Preparation makes two independent private CAs, each signing one server certificate for 127.0.0.1, then discards the signing keys. The two server keys stay in the private kit at mode 0600. The builder's side gets only the layer CA, in its grant, and Codex reads it through `CODEX_CA_CERTIFICATE`. This leaves system trust, other profiles and tool environments alone. The layer verifies the proxy CA and pins the exact server certificate for both Responses and management queue requests. Neither connection falls back to plaintext.

If a leaf or CA is not yet valid, startup stops with status 78 and `layer-certificate-not-yet-valid` or `proxy-certificate-not-yet-valid`. Check the machine clock and the certificate’s start date with `openssl x509 -noout -startdate -in "$kit/layer.pem"`. Repeat for `layer-ca.pem`, `proxy.pem` and `proxy-ca.pem`. A proxy handshake failure after a clock rollback returns 503 with the proxy mark and leaves the login unblocked.

**Renew before 365 days.** On startup the proxy wrapper logs its certificate and CA expiry dates in UTC. The layer logs both pairs. An expired leaf or CA stops startup with status 78 and the fixed mark `layer-certificate-expired` or `proxy-certificate-expired`. Check each expiry with `openssl x509 -noout -enddate -in "$kit/layer.pem"` and the same command for `proxy.pem`. Expiry stops new TLS handshakes. Between turns, shut down the builders' app-servers, run `"$ctl" stop`, then `"$kit/certificates.sh"`, then `"$ctl" start`. The CA is new, so hand each profile a new grant (see below) and relaunch its builder. The login stays in place. If renewal fails, leave the services stopped and repeat after fixing the cause.

**Builder.** The builder's account needs `flock` from util-linux, Bun 1.5.0 and Codex (tested with 0.180.0) on its PATH. In that account, with a new absolute path in `$side`:

```sh
login-layer/prepare-builder.sh "$side"
```

Each setup script checks its tools before it writes. When one is missing, it names that tool and leaves nothing behind. `flock` makes the commands that change grants and routes take turns, so keep it on the PATH of both accounts afterwards.

This writes files only. `$side` has no login, no service key and no path to `$kit`.

## Sign in once

The owner or workspace administrator enables **Enable device code authentication for Codex CLI** under ChatGPT Settings → Security. Run `"$ctl" sign-in solo` in the operator's private session. Give only the displayed link and code directly to the owner in that chat. Keep the command running while the owner opens the link, enters the code and approves. Keep codes out of transcripts shared with others, issue trackers and the mission ledger.

CLIProxyAPI's `sdk/auth/codex_device.go` polls for up to 15 minutes. The server can expire a code sooner. Its response struct gives no guaranteed validity period. There is no local callback to forward. The binary can exit zero on failure. Wait for the kit's **signed in** and exit zero, which require a single saved Codex record with access and refresh tokens. On **not signed in**, let the attempt end and run the same command for a fresh code. Protect the private attempt diagnostics under `stage/`. An existing staged or active login prevents another attempt.

```sh
"$ctl" activate solo
"$ctl" route trial mission mediator-2 doer solo gpt-6.3-astra codex-auto-review
```

Activation moves the staged record into the watched `auth/` directory with prefix `solo`. A staged login alone cannot serve requests. Never copy a native profile's login. Use only the kit to add records.

## Connect a builder

Hand the grant over in one pipe, so that the ticket is never on a screen or in a transcript. Do it from an administrator's account, never from the builder's:

```sh
sudo -u "$services_account" "$ctl" grant trial | sudo -u "$builder_account" "$side/launch" accept trial
sudo -u "$builder_account" "$side/launch" entry trial
```

`accept` refuses a grant from its own account: there a builder could read the logins. A new grant for the same profile takes the place of the old one and ends its sessions, so give it between turns. `accept` and `end` can run at the same time: the newest grant stays. Each grant has a place in one order, kept in `$kit/order`, which goes up also when the clock stands still or goes back. `accept` refuses a grant that comes before the one it has, and the same grant again changes nothing. A new kit starts its order at the clock: if `accept` refuses its first grant, the clock was set back, so wait until it has caught up, or remove `$side/grants/trial`.

Merge the object printed by `entry` into **agents.providers** in Mission's Paseo settings, preserving its other entries. It supplies `layer-trial`, enabled, extending `codex`, with command `["<side>/launch", "run", "trial"]` and `CODEX_HOME=<side>/profiles/trial`. The output fills in absolute paths. Reload daemon settings (`reloadDaemonConfig`), confirm the provider and choose **layer-trial/gpt-6.3-astra** for just the assigned doer in **auto-review** mode. The alias names the assignment. Anyone using that alias gets its route. The second allowed model is for Codex approval reviews. The scratch test verified the mode and ordinary turns, without triggering an actual guardian review. The client's model list can include models outside this route.

**Or let Mission do it.** The operator, not an agent, runs `mission profile add <project>/<slug> trial <model> --launcher "$side/launch" [--effort <effort>]`. It asks the launcher about the profile, writes the entry through the running daemon, reads it back, then names the profile in the doer row of the mission. `mission profile remove trial` refuses while an agent is still on the profile, else takes out the entry and then the row. Paseo has no change that holds only while an entry is as it was read. Mission reads the entry right before it writes or removes it, so a different entry of the same name that someone writes in the moment between that read and the write is lost. Do not edit `layer-*` entries while either command runs.

**Who can open a profile.** Mission opens `layer-<profile>` for an agent with the doer tags of a mission while `launch check` gives the profile to that mission's doer and the mission's doer row, where there is one, names it. It keeps no list of agents. So:

- An agent with copied doer tags on the assigned profile opens there too, also a stopped doer while its mission still holds the assignment.
- A doer that was moved off its profile can be moved back while the assignment holds.

**Ask before a start.** `"$side/launch" check trial` says whether a new builder can start on this profile. It needs the grant, as `run` does, starts nothing and changes nothing. It prints one JSON line with `project`, `mission`, `role`, `models` and one `state`. It never names a login or an account.

| State | Meaning |
| --- | --- |
| `ready` | The profile has a login, the login is clear, and the provider did not say that it is full |
| `no-route` | The profile has no login that it can use: the operator gave it none, or one that is not in the kit's list any more. `route` gives it one |
| `blocked` | The provider refused the login, and the operator did not clear it |
| `unknown` | The layer cannot read whether the login is blocked or full, or cannot read the list of logins |
| `full` | The provider said that a limit is reached. `until` says when it ends |

When more than one is true, it says the first of `no-route`, `unknown` for the list or the block, `blocked`, `unknown` for the limit and `full`. Start a builder only on `ready`. Exit 0 means that there is a state, whichever it is. Exit 1 means that there is none: no grant, a grant that ended (also when the profile's name is used again), or a layer that does not answer or gives something else. `ready` does not promise a good first turn. It does not ask the proxy or the provider, does not try whether the disk takes a request's note, and says nothing of how much of a limit is left. When the first turn fails, no other login is tried.

`launch run` retains the real home, PATH, runtime and selected Paseo identifiers, drops inherited provider secrets, and writes a dedicated Codex config. The provider uses `https://127.0.0.1:18316/v1`, Responses, `supports_websockets = false` and zero request and stream retries. Each app-server is a session: the layer gives it a separate random MISSION_ROUTE_KEY for its environment. The shell policy excludes the key and CA setting from commands. The services keep only the hashes of keys and tickets. A model listing can start another app-server without disturbing the first. Codex does not start when the layer gives no session. The launcher closes its session on normal cleanup. After an abrupt kill the session stays open: run `"$side/launch" end trial`, which ends the grant and every session of it, then hand over a new grant. Both `end` commands report success only when no session can start another request. When one fails, run it again. The mark `old-sessions-not-removed` in the layer's journal or on the operator's terminal means that dead session files could not be deleted. They cannot be used, and the next `grant` or `end` removes them.

Keep `layer-trial` out of both `rotation.accounts` and `rotation.fallback`. In `server/rotation.ts` the doer filter excludes providers outside those lists before planning moves or resumes. The Codex watch excludes doers in `src/mission/codex-watch.ts`. A refusal or full login can therefore leave this builder stopped until the lead intervenes. Scratch Paseo 0.22.3 reported no separate usage for this entry. When there are multiple profiles, `server/profile-usage.ts` asks through open agents and can omit profiles with no reading. Do not infer free capacity or add the layer's counts to the shared account's usage.

**Compaction.** In an offline trial with synthetic replies, Codex 0.180.0 used a single streaming `POST /v1/responses` for `thread/compact/start`. The layer applied the same route and prefix, and CLIProxyAPI 8.1.40 sent the request to the selected provider's `/responses` path. The next turn completed on the same thread. Keep the layer restricted to that one streaming endpoint. A separate `/v1/responses/compact` request gets 404.

## Observe and recover

* Inspect `journalctl --user -u mission-login-proxy.service` for the kit's fixed messages. The proxy's own output is discarded. A wrong binary hash, expired certificate or invalid login configuration exits with status 78 and leaves the unit failed. Correct the cause before starting it again. An unexpected proxy exit gets a restart after four seconds. Check port 18317 and the certificates.
* The layer allows 600 seconds for the first body byte, including the time to establish TLS. This allows ten minutes of silence while the provider starts. A stall gives HTTP 504 with `proxy-first-byte-timeout`. Early proxy heartbeats are off so a refusal can still return its original HTTP status.
* After streaming begins, the proxy sends SSE comments every 15 seconds during silence. Four missed intervals (60 seconds between reads) give `proxy-idle-timeout` in the layer journal and a `response.failed` event if HTTP 200 was already sent. Check `journalctl --user -u mission-login-layer.service` for either layer timeout. Incoming connections get 30 seconds of idle time before forwarding.
* Codex 0.180.0 needs an actual event. In offline trials with CLIProxyAPI 8.1.40, the previous limits stopped one turn after 240 seconds without a first byte (HTTP 504) and another at 300 seconds after `response.created` despite the proxy comments. The builder now allows 1,800 seconds between events. With these settings both 315-second silences completed on real Codex 0.180.0 with synthetic replies. There is no whole-turn deadline. If the model stays silent even longer, the lead can see a failed turn with `stream disconnected` and `idle timeout` in Codex, without a layer timeout. Neither client nor proxy retries the turn. Check the thread and tool effects before resuming.
* `usage.jsonl` records one row from each completed or incomplete Responses event, including input, output and cached input. Cached input is part of input. A cut before a terminal event produces no usage row. Codex and Paseo still have their own session history.
* `outcomes-<UTC day>.jsonl` says how each request ended. A request here is a `POST /v1/responses` with a valid session whose body arrived. One that goes to the proxy has two rows with the same `id`: first who asked (`profile`), which `login` serves it, the assignment and the model, all as they were when it was let in, then its end. A later route or `end` changes neither. What the proxy repeats inside is still one request. One that the layer refuses has one row with `forwarded: false`, `outcome: rejected` and the mark of the refusal, and nothing reached the proxy. No row holds a key, a body, a header or words of the provider. A call without a valid session has no row, because no profile is known.

  | Outcome | Meaning |
  | --- | --- |
  | `completed` | The model ended the answer |
  | `failed` | From the provider: `rate-limited`, `refused` (the login was blocked for it). From the provider, or from the proxy after it picked the login, for example when it could not reach the provider: `http-error` (any other error status), `response-failed` (an error event in the stream). From the proxy: `proxy-refused` (it had no login for the request, so the provider never saw it), `proxy-down`, a timeout or a certificate mark. `stream-cut` is a stream without an end event |
  | `incomplete` | The model stopped early and said so |
  | `cancelled` | The caller left before the end |
  | `unknown` | The layer stopped before the end. The next start writes this |
  | `rejected` | Refused by the layer |

  A row with no end belongs to a request that still runs. When the first row cannot be written, the request does not go on: HTTP 503 `outcome-not-saved`. When only the end cannot be written, the caller still gets its answer, the journal says `outcome-not-saved`, and the layer writes the end before its next row. A power cut can lose the last rows. A file goes once its last moment is more than 7 days ago, at the start of the layer or with the first request of a day. So 7 full days are there, and a count has to look at `time`. These counts say nothing about the capacity of an account. After an error the proxy lets a login rest and answers 429 or 503 by itself for a while. Such a request counts as forwarded and failed, with `proxy-refused`.
* `"$ctl" stats` counts these records for the past 24 hours, and `"$ctl" stats 7d` for the past 7 days. The first table has a row for each account (login), the second one for each profile, account and assignment (project, mission and role). So after a reassignment each request stays where it was let in, and a profile name that is used again for another mission has rows of its own. A name that is used again for the same project, mission and role cannot be told from the one before.

  `FORWARDED` is the sum of the outcomes in the table above but `rejected`, and of `OPEN`: requests with no end yet. While the layer runs, these still run too. When it is stopped, nobody saw their end, and the next start makes them `UNKNOWN`. A request counts by the moment it was let in, not by its end or its file. When there is no record for the first part of the period, the output says of when the first one is. It cannot tell whether the kit had no requests before that or no records yet, so it does not say that the period is cut short. A request without a valid session has no record, so it is in no count.

  `stats` only reads: it needs no layer, can run while one writes, and changes nothing. What it cannot count stands in a line `NOT COUNTED`: a damaged row, a last row that is not whole, a file that cannot be read, or a time after now. After a last row that is not whole, run it again: if the line stays, the row was cut. A file of a day before the period is not named. The exit code is 0 also with such lines. Only the operator has this command: `launch` and the layer have no call for it.
* `limits.jsonl` contains numeric limit fields correlated by trace or `unknown`. Only the layer reads the proxy queue. Never dump it. It can contain credentials. A 429 gets the mark `full` in its answer and leaves the login unblocked. The proxy can rewrite a retry delay.
* `$kit/full-solo` holds the time, in milliseconds, until which the login is full. Without the file nobody said that it is. Only an answer with a trace counts, since the proxy gives a trace when it has picked the login. A window at 100 % makes the login full until the reset of that window. A 429 does so until the latest reset that it gives, or for one hour when it gives none. The next such word replaces the time, but a 429 without a reset never makes it shorter. A good answer that names its windows, all below 100 %, ends it, and so does the time. Any other answer changes nothing, and a window at 100 % without a reset is not enough. An error in the middle of an answer that began with HTTP 200 does not count either. A 429 can be about one model. Here it counts for the login. The time of the file is when the provider said it. When that is more than five minutes ahead of the clock, the clock was wrong then or is now. A word that was to last 65 minutes or less is then over. A longer one, such as a weekly window, lasts as long as it did when it was heard, counted from now, and never past its time.
* After an error the proxy answers 429 or 503 by itself, without a trace (`proxy-refused`). How long it does that is its own choice, one second for a 429 without a reset, so it is not the provider's word. It neither makes a login full nor ends it. The `retry-after` in the proxy's answer is not used for the same reason. The provider's own one counts, when the queue has it.
* Full stops new starts only. The layer refuses no request for it, and `launch run` does not look at it: a builder that runs can be reopened, and the provider decides about each turn. When `$kit/full-solo` cannot be read, the state is `unknown`, so nothing new starts, and running builders go on. The provider's next word replaces the file. When all is well otherwise, the operator can remove a broken one: the state is then `ready` until the provider says something else. When the file cannot be written, the journal says `full-not-saved`. The layer still knows it, and writes it at the next answer about limits or the next check. If the layer stops before that, the last word is lost. A lost `full` means at worst one start whose first turn gets a 429, and that 429 says it again. A lost end of it means that starts wait until the old time.
* A traced provider 401/403 returns the proxy's response body, blocks the login and adds one row to `alerts.jsonl`. Further requests stop locally with HTTP 403 `blocked`, across restarts. Only the operator clears a block: after human review and resolution, use `"$ctl" clear solo`. A proxy authorization refusal without a trace gives `proxy-refused` and leaves the login alone.
* Each login has its block state in a file of its own, `$kit/block-solo`: `b` for blocked or `c` for clear. A `clear` that is not complete leaves `b?` or `c?`, and both stop the login. That file counts, also when the folder `$kit/blocked` is lost or replaced. The marker `blocked/solo` holds the status of the refusal, and blocks too. `alerts.jsonl` is a history of refusals only: it does not show what was cleared.
* Before a request goes to the proxy, the layer puts a note on disk, `$kit/pending-solo.<process>-<its start>.<id>`. It holds `w` while the request waits. The note gets its name only when it is whole. When the answer starts, the note goes. A refusal is written into the note first (`1` for 401, `3` for 403), then into the state and the marker. So a refusal stays, also when neither of these can be written and the layer restarts. When not even the note can take it, the note still says `w`, and the login waits for the operator. The journal says `block-not-saved` while the state does not have the refusal, and the next request tries again.
* A request goes on only when the layer can read all of this, nothing says blocked or is in doubt, and the note can be written. The layer looks once more after the note is there. Else it answers HTTP 503 `block-state-unknown`, also in the journal. Nothing reaches the proxy, and no other login is tried.
* `clear` reads the notes first. Then it says `b?`, removes the marker and the notes that it read, and gets both folders on the disk. Only then it writes `c` over the `b`, gets that `c?` on the disk, and cuts the `?` off. **The clear is complete with that cut, never before.** An error or the death of `clear` before the cut leaves the login stopped. Nothing has to be written for that, and it does not matter whether that `clear` still runs. After the cut the login is clear, also when `clear` still ends with exit 1, for example on an error when it closes the lock file. The next `clear` then says `No block for <login>.` After the cut a restart of the layer cannot undo it. A power cut right after it can bring the `c?` back at most: then the login is stopped, and `clear` is run again. `clear` keeps the note of a request that still waits at the proxy, and every note that came after it read. A request waits as long as the layer has its note open for writing. A layer that only reads an old note does not count.

**When a block state is unknown.**

1. Look at `$kit` and `$kit/blocked`. When one is missing, cannot be read or cannot be written, no login goes on. Give it back to the services' account with mode 0700. For a lost `blocked` folder make a new empty one with that mode. The state files still know which logins are blocked.
2. Look at `$kit/block-<login>` and `$kit/pending-<login>.*`. When only a mode is wrong, set mode 0600 again: the file still says what it said. When the state is missing, empty or says something else, only that login waits. With `b?` or `c?` and no `clear` at work, the last `clear` failed, died or lost its end in a power cut. Run it again.
3. A note with `w` is a request that waits for its answer. When the layer stops or dies before the answer, or cannot write a refusal down, nobody can tell how it ended. Then only that login waits for the operator. To avoid this, stop the services between turns.
4. For a login that waits, find out whether the account is in order. Then run `"$ctl" clear <login>`. That is the operator's word that the login may be used. Never write a state by hand, and never remove a note.
5. When `clear` ends without an error, the login is clear, and no refusal from before it can block the login again. A request that was still at the proxy then counts by its own answer: a refusal that comes after the clear stops the login again, also when it cannot be written down. When `clear` fails before the cut, the login stays stopped, also after a restart. Repair what it could not reach (mode 0700 for `$kit` and `$kit/blocked`, mode 0600 for the files, a disk that takes writes) and run the same command again. One `clear` is enough for all old refusals and doubts. On a login that is clear already it fails with `No block for <login>.` You also see that when the `clear` before it failed after the cut, for example on an error when it closed the lock file. Then the login is clear, and nothing is left to do.
6. Run `clear` as the services' account, on the same machine and not in a container of its own. It looks in `/proc` to see which requests still wait. Where it cannot see the layer there, it takes a waiting request for a dead one, and a later refusal of that request can be lost.

A request that ends before any answer starts (the caller leaves, the proxy is down, or `proxy-first-byte-timeout`) shows no refusal, so it blocks nothing. The next request finds out.

**A kit from before the state files.** Its markers still count, and the first request for such a login writes the state. A login without a marker gets 503 until the operator runs `clear` for it once. Running `init` again does not clear a login that the kit had already. Code from before the state files knows markers only: before you go back to it, see that every login with a `b` or a note has its marker. A kit that is put back from a copy has the states of that copy.

* On a connection or certificate error check both journals and the dates above. An expired layer certificate can fail in Codex before HTTP. If the proxy certificate expires while running, the next failed connection returns HTTP 503 `proxy-certificate-expired`. Renew the kit. For other `proxy-down` replies check the proxy unit, port and certificate pin. To pause routing use `"$ctl" route trial mission mediator-2 doer - gpt-6.3-astra codex-auto-review` (`no-route`). Repeat the original route command to restore it. Changes apply on the next request. A request is let in once its whole body is there, and only when its session, its grant and its route were all valid at one moment. From then on it keeps the assignment it had: its login, its block and its counts, also when the assignment ends or its name is used again. One whose grant ends before that gets 401.

**Effect on other Codex sessions.** In 8.1.40 the device flow exchanges a fresh grant, `internal/runtime/executor/codex_executor_auth.go` refreshes against the selected record under its own file lock, and `sdk/auth/filestore.go` deletes a local file. The kit uses a separate auth folder. None of these local paths writes, renews or signs out a lead's native profile. A failed attempt stays separate too. The source cannot guarantee the provider's session policy. Expect shared account limits and possible impact to every session from an account-wide restriction. Real sign-in, renewal and remote revocation were outside the offline checks.

## Way back

Between turns, return the builder to its original native provider or retire it. Run `"$ctl" end trial` to end this assignment with its grant and every key, also when the name is used again. Run `"$side/launch" end trial` to remove the dead grant from the builder's side. Codex's history stays in `$side/profiles/trial`. Remove only `layer-trial` and reload Paseo settings. Use `"$ctl" stop` for a temporary stop or `"$ctl" remove` to stop and disable both services and remove their user-unit links. The kit directory, unit templates and private login remain. Deleting credentials requires a separate decision. Removing the services does not revoke the remote grant.
