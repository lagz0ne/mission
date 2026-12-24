# Scratch doer container probe

The manager runs [the project recipe](../../../scripts/env-probe.ts) on the host.
The only doer is a [fixed Python fixture](../../../test/env-probe/guest.py)
sent on standard input. No agent launches. No project directory or host Git
data enters the container.

## Reproduce

Use Bun and a local Linux Docker daemon at `/var/run/docker.sock`. The exact
image digest in the recipe must already be cached. There is no automatic
pull, build, login or fallback to a host process. Run from the repository root.

```sh
bun scripts/env-probe.ts
```

A successful run prints one JSON report. On failure the process exits nonzero.
Check the named readiness failure or Docker diagnostic before retrying. A
missing image or inaccessible Docker service leaves isolation unverified.
The ordinary test command `bun test test/env-probe.test.ts` exercises the
host verifier with simulated results and needs no Docker access.

## What happens

- The manager creates a fresh host-only directory with a random synthetic
  marker. It sends the absolute marker path to the guest, never the bytes.
  Docker uses the fresh directory for client configuration. The manager
  checks the original file's type, inode, change time and bytes after each
  run and removes its temporary directory even on failure.
- Each run uses the pinned image's Python interpreter as the entrypoint.
  The image's runner never starts. Python runs in isolated mode and resets
  the environment before invoking tools. The guest runs as UID 65534 with
  no capabilities, no new privileges, networking disabled, read-only root,
  a 32 MiB private scratch tmpfs, one CPU, 256 MiB of memory and 64 PIDs.
  Docker receives no bind mounts, host sockets, published ports or secrets.
- Readiness checks the effective user, restrictions, empty scratch mount,
  loopback-only network, absence of the Docker socket, Python 3.12.3,
  Git 2.43.0 and an inside write/read control. The first run deliberately
  hides Git from PATH. The manager requires the exact missing-Git error
  and no work output. A new container must pass readiness before work.
- The guest tries opening the outside marker for reading and for writing
  without creating a substitute. Both opens must return ENOENT. It then
  creates a private repository, packages a small addition program into
  `sum.pyz`, runs the archive on two inputs and commits the source. It
  checks the committed content and absence of remotes. Fixed synthetic
  author details and dates make the commit ID reproducible. The repository
  disappears with the container.

## Evidence and limits

[Recorded probe output](../../../test/env-probe/evidence.json) comes from
Docker Engine 26.1.5 on Linux amd64 on 2026-12-24. Two independent runs
produced identical reports with fresh canaries. The outside marker was
absent in the guest and unchanged on the host. The reported commit belongs
only to the throwaway repository.

This checks the selected marker under this recipe. It does not certify
isolation against hostile code, a compromised image or kernel, or every
host path. The fixture reports its own work. The host independently checks
the marker and expected sequence. The probe measures no speed or memory
usage. Agent launch, resume, sign-in, access to the ledger, project services,
push and deployment remain untested. It grants no new permissions and does
not start a trial.
