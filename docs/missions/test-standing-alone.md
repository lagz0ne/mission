# Mission: test-standing-alone

Goal: prove that a clean machine can install Mission standing alone (its own Paseo daemon, no Paseo beside it) by
following README.md only, inside a throwaway container. Fix what that run shows is missing, and make `mission doctor`
say which dependency is missing and how to fix it, instead of failing on the first connect.

Asked by the human, 2026-12-16: "use docker as a sandbox if the installation can work as desired, help with checking
doctor, dependencies." Agreed by the human, 2026-12-16: "Page: yes as written."

State: done 2026-12-16 (shipped on main; see docs/handoff/test-standing-alone.md).

## What is there today (checked 2026-12-16)
- Install path: README.md "Set up a new machine" (bun install, bun run build, bin/mission-setup.ts, config file,
  mission doctor, mission status) and "Mission's own daemon" (npm install of @getpaseo/server@0.21.0, Node 22.16 or
  later, `"daemon": "own"`, mission daemon start/status). It has never run on a clean machine.
- `mission doctor` (src/mission/doctor.ts) only audits leads and workspaces through the Paseo daemon. It checks no
  dependency: no git, bash, timeout, bun or node version, no config file, no project folder, no server install. With
  no daemon it prints `Error: ENOENT: no such file or directory, open '<paseoHome>/paseo.pid'` and exits 1 (the
  sandbox run, 2026-12-16).
- Docker: the docker CLI is on this machine and on the offload host, but this user is not in the docker group and has
  no sudo, so the docker socket is closed. Rootless podman works on both (6.1.4 here, 5.8.5 on the offload host).
- unoci (github.com/taeold/unoci, asked by the human 12-16), probed: it boots linux/arm64 images in WebAssembly with
  no daemon and bind mounts work, but the guest has no outbound network (bun.sh and the npm registry do not resolve),
  and it is arm64 only with no image build, at 0.1.1 with no license. Not the sandbox; podman stays.
- Prior art: `flutter doctor` and `brew doctor` (one line per dependency, found or missing, with the fix), `npm
  doctor` (checks node, npm, git, registry, cache). Install tests in a container from the README steps are common
  practice (Homebrew's and rustup's CI run their installers in fresh images); the trade-off is that a container has
  no systemd user session and no provider logins, so those parts are tested apart or left out.

## Done when
1. A Containerfile (builds with `docker build` and `podman build`) and `scripts/sandbox.ts` run the README steps in a
   fresh Debian image, as a non-root user with an empty home, and save a log as evidence. They run rootless podman on
   the offload host (`offload --host <host>`), since the docker socket is closed to this user.
2. A bare run (no bun, no node, no config): each README step that fails is written down with its message.
3. `mission doctor` checks the dependencies first (git, bash, timeout, the config file and its project folders; with
   `"daemon": "own"`: node >= 22.16, the server install at the pinned version, the daemon status). On a good machine
   its output stays as today, byte for byte (the goldens pass unchanged). A missing one prints one line with its fix,
   and the doctor exits 2 before the audit. This changes the command's output in the failing case: the human's yes on
   this page is the yes CLAUDE.md asks for, written in the handoff file.
4. A full run passes in the container from README alone: build, setup, config, server install, `mission daemon start`
   (`"daemonUnit": ""`, no user systemd), `mission daemon status` exit 0, `mission doctor` and `mission status` exit 0.
5. README fixed where the runs found gaps (setup does not install the server, the daemonUnit note for containers ...).
6. Checks pass (`bun test`, `tsc`) via offload; a codex cross-review of the diff; shipped to main.

## Out
- Starting a real lead in the container: it needs provider logins (Claude Code), which must not go in an image.
- The live tools in ~/.local/bin, ~/.claude/settings.json, the live daemon: not touched.
- The app (`app/`) install: a later step if the human wants it.

## Rules
- No secrets, host names, home paths or user names in the Containerfile, script or logs kept in the repo.
- Container builds and runs go through offload, not on this machine; one offload run per round.
- One small commit per change; a cross-review before a leg is done.
