# The container of Mission

One image for each machine that works for Mission, so that a lead and its doers have the same tools everywhere. The image holds
tools only. Mission, the clones, the logins and the settings are in the home folder that the container gets; secrets come in by
memory. x86-64, also without AVX2.

| File | What it is |
|---|---|
| `versions` | every version, with the checksum of what is loaded by hand. A change here is a new image |
| `Containerfile` | the image |
| `build <file>` | makes it, looks through it, writes it to a file. `ENGINE=docker` for docker |
| `check <file>` | looks through each layer for a secret, a login, a clone or Mission |
| `start` | what the container runs |
| `run <settings> …` | the container on one machine: `up`, `stop`, `in`, `values`, `forget`, `unit` |

## Make it once, send the file

`container/build image.tar` prints the id of the image. Apt and npm give what they have on the day of the build, so do not build it
again on another machine: send the file, `podman load -i image.tar`, and the id there is the same. `/etc/mission-image/packages` in
the image lists all that is in it, to compare two images.

## Put it on a machine

It needs podman 5 with no root rights and with pasta (`loginctl enable-linger` for the user, so that it runs with nobody logged in) and a cgroup v2
that gives the user cpu, memory and pids.

1. A settings file; the words are at the top of `run`:

       IMAGE=sha256:<the id>
       NAME=mission
       HOME_DIR=<an empty folder of this machine>
       VALUES=/run/user/<uid>/mission-values

2. `container/run <settings> unit > ~/.config/systemd/user/mission.service`, `systemctl --user daemon-reload`,
   `systemctl --user enable --now mission`. With no Mission in its home yet, the container waits.
3. Mission goes into the home as on any machine, by `container/run <settings> in bash`; build it inside, so that it has the image's
   Bun. In its config: `"daemon": "own"`, `"daemonUnit": ""`, `"daemonServer": "/opt/paseo-server"`, and `"linkedHost": true` when home
   is another machine.
4. `systemctl --user restart mission`.

## Secrets

`container/run <settings> values` reads lines `NAME=value` from stdin into a folder in memory. At its next start the container gives
them to all it runs. They are not in the image, not in what `podman inspect` tells, and not on a disk. So after a start of the
machine they are gone: somebody has to bring them again. `forget` takes them away. A machine with swap can write memory to that disk
(`swapon --show`).

A login that Mission's accounts keep, or that Claude Code or Codex writes, is a file in the home folder, on the disk of the machine.

## Limits

3 processors, 12 GB of memory (the folders in memory count) and 2048 processes, if the settings do not say another. The image is
read-only; only the home, `/tmp`, `/var/tmp` and `/run` can be written. No rights beyond those of a plain user, no socket of an engine.
Of the machine it sees its own home folder and nothing else. With podman its network goes out by the interface that leads to the
internet, and by no other: it reaches no address of the machine, no private network the machine is in, and no other container, and only
IPv4. With docker (its own bridge) it does reach what the machine listens on at all its addresses: use that to try things, not for work.

## A new image, and back

Load the new file, change `IMAGE` in the settings, restart the unit. The home stays. For the way back put the old id there again;
so keep the old image until the new one has worked.
