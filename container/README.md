# The container of Mission

One image for each machine that works for Mission, so that a lead and its doers have the same tools everywhere. The image holds
tools only. Mission, the clones, the logins and the settings are in the home folder that the container gets; the projects' values come
in by memory. x86-64, also without AVX2.

| File | What it is |
|---|---|
| `versions` | every version, with the checksum of what is loaded by hand. A change here is a new image |
| `Containerfile` | the image |
| `build <file>` | makes it, looks through it, writes it to a file. `ENGINE=docker` for docker |
| `check <file>` | looks through each layer for a secret, a login, a clone or Mission |
| `start` | what the container runs |
| `run <settings> …` | the container on one machine: `up`, `stop`, `in`, `piece`, `values`, `forget`, `put-key`, `gate`, `unit` |
| `receive` | on the machine: what home's side of a fill starts there by ssh, for this one container |
| `send` | beside the human's folder with values and keys: what a fill sends from there, by the human's table |
| `values` | in the container: `mission-values`, the projects' values in memory |
| `gate`, `names-all` | the one way out to the internet, and the names that every project may reach |
| `launch` | in the container: `claude` and `codex`, the home's or else the image's |
| `browser` | in the container: `mission-browser` and `mission-display` |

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
       GATE=<a folder with mode and names/, see below>

2. `container/run <settings> unit > ~/.config/systemd/user/mission.service`, `systemctl --user daemon-reload`,
   `systemctl --user enable --now mission`. With no Mission in its home yet, the container waits.
3. Mission goes into the home as on any machine, by `container/run <settings> in bash`; build it inside, so that it has the image's
   Bun. In its config: `"daemon": "own"`, `"daemonUnit": ""`, `"daemonServer": "/opt/paseo-server"`, and `"linkedHost": true` when home
   is another machine.
4. `systemctl --user restart mission`.

## What npm installs for all

It goes to `~/.local`, in a new home and in one that was there before. `start` puts the line `prefix=${HOME}/.local` into `~/.npmrc` when no file that
npm reads has a prefix; the other lines stay, and a prefix that somebody set stays. It installs nothing: `claude` and `codex` are those of the image
until somebody updates one. The update goes into the home, and the new one runs, also after a new start and with a newer image. Without the line npm takes the folder of the node it runs by: in the image that is read-only, and in a home with a node of its own the update
went there while the old one in `~/.local` kept running. What was installed in such a folder before stays there and does not run.

`launch` is the first on the PATH, under the names `claude` and `codex`: it starts `~/.local/bin/<name>` when that is there and can run, else the
image's own. `npm uninstall -g` takes it out of the home, and the image's runs again. A file of your own there may call the same name: that
is then the image's, also for the agents which that one starts.

## The projects' values

`container/run <settings> values <NAME>` reads one line `NAME=value` from stdin into the memory of the container. The next agent that
starts has it: no new start of the container or of its Paseo. The values are not in the image, not in what `podman inspect` tells, and not
on a disk: the container has no swap. So a new start of the container has none of them, and home has to send them again. The file
`~/.config/mission/values-wanted` in the home names what the projects need, one on a line; `mission-values missing` and the first
lines of the container's log say which are not there. `forget` takes them away.

**A value or a key comes in one piece**: a first line with the count of bytes and the sha256 of the line after it, then that line, then the
end. What was cut on the way, is too long, has another sum, a zero byte, a second line or another name than the one asked for is not
taken: exit 2, and what was there before stays, whole. Exit 3 of a change: its last step failed or was killed, and nothing says whether it is done. No message has a part of it, its count or its sum. `piece` makes it of one plain line:

    <a command that prints DB_URL=value> | container/run <settings> piece | container/run <settings> values DB_URL

A value typed into a command stays in the shell's history. A value has at most 100,000 bytes: Mission's own limit, so that
every program can start with it; all values together have 1 MB. A change of a value or a key ends within about a minute, also when the input or another change does not:
it is then refused, or the answer says what is not known.

`claude` and `codex` take the values by themselves, the image's and those in the home. Another agent, or one that is started by its full path in the home, takes them with `mission-values run <command>`.

**Projects on one machine can reach each other's values and allowed names.** There is one container and one gate for a machine, and all
programs in the container run as one user: an agent of one project can read the values of another one there, and reach every name that
is on any project's list. Projects that must not see each other need two machines.

A value cannot have a name that changes how Mission, an agent, git, gh, a language or a shell runs: `PATH`, `HOME`, `XDG_*`, `TMPDIR`,
`NODE_OPTIONS`, `PYTHON*`, `NPM_CONFIG_*`, `BUN_*`, `BASH_*`, `LC_*`, `LD_*`, `SSH_*`, `SSL_CERT_*`, `GIT_*`, `*_PROXY`, `MISSION_*`,
`PASEO_*`, `CLAUDE_*`, `ANTHROPIC_*`, `CODEX_*`, `OPENAI_*` and more: the list is at the top of `values`. One such name on stdin and
nothing is taken; one in `values-wanted` is told in the container's log.

A login that Mission's accounts keep, or that Claude Code, Codex or gh writes, is a file in the home folder, on the disk of the machine.

## Values and keys from home, by ssh

`receive` is the one thing that home's ssh key can start on the machine, for one container. Its line in `~/.ssh/authorized_keys` there:

    restrict,command="<this folder>/receive <NAME of the settings>" ssh-ed25519 …

It takes one request, on stdin: look, put or take a value, put or take a key (the forms are at its top). A look finds the container and
its gate by name and tells their full ids and images, when each was started, the names of the values and keys that are there, and what follows
below. Every other request says one of these ids: when that container is gone or was started again since the look, nothing is done, also when a
new one has its name. The value goes on to the helper as it came; the receiver keeps none, and tells none. Requests have a number that only goes up, and go one at a time. When a receiver was
killed, the next one first waits for the helper that it left. Exit 0: done; 2: refused, nothing is changed; 3: it began, and nothing says how it ended: look.
Its folder `~/.local/state/mission-receive/<NAME>` holds numbers and ids only.

**A value can still reach a disk of the machine**, outside the container: by swap, by the dump of a crashed program, and by a crash kernel. The
receiver itself has no swap and no dump, but sshd is not its own. The look tells which of these is open (`disk swap`, `disk dumps`,
`disk crash-kernel`). Root ends them: no swap, or swap on a key made at each start (`/dev/urandom` in `/etc/crypttab`); `Storage=none` in
`/etc/systemd/coredump.conf`; no crash kernel.

**The other end is `send`**, on the machine that has the folder with the values and keys. It reads the human's table and sends only what that allows. It
needs a folder of its own, mode 700, with these files (its top says what each request and each answer is):

    table         who may have what, below
    folder        the folder with the values and keys, or the one link to it
    ssh           for each machine: Host, HostName, User, Port
    key           an ssh key for this alone; its other half is in the line above
    known_hosts   the machine's own key, taken from the machine itself and not from the first answer

Its path has no `\`, `"`, `$` or `%`: ssh reads these. A machine whose key starts the receiver of another container than the row's gets nothing.

The table is the human's alone. A row is words with spaces between them; `#` begins a line that does not count:

    container  <machine>  <NAME of the settings>  sha256:<id of the image>  <project>
    value      <project>  DB_URL           test  demo/env#DB_URL
    key        <project>  api.example.com  dev   demo/api-key  X-Api-Key

- Only `dev` and `test` go. Another word, or none, is production and never goes. No program can check that word.
- A container is one project's, and a machine has one row. A new image needs a new id in the row: until then nothing goes, and the answer has both ids.
- The place of a value is in `folder`: a plain file of at most 64 KB, with no link on the way, of which the whole counts, or its one line `NAME=value`
  after a `#`. It is read as it stands there: quotes, `$` and a comment after the value are a part of it. A value is one line.
- One row that is wrong, or a name twice: nothing goes for that project and nothing is taken away. The answer has the number of the line, not its text.
- A name that is taken out of the table, or out of the project's list, is taken out of the container by the next fill, not before.
- A fill is done when it has sent every name of the list. One that has no value at its place now, or that a disk stops, stays there as it was sent
  before, and the answer says so.
- A step whose end is not known is told as `may be there`, also when the look does not show it: the next fill sends it again, and a forget takes it.
- What is in the container and not in the sender's record is not Mission's: it is never written over and never taken away. A fill that wants that name sends nothing.
- Where a value could reach a disk, on one of the two machines, nothing goes. The word `disk-ok` at the end of a container's row lets it go all the same: for test values.

`record` there says what was sent where, and to which start of it: after a restart the memory is empty, and what the record had counts no more.
`last` has a number. No file of the sender has a value or a sum.

## The gate

With `GATE` in the settings the container reaches the internet only through a second container beside it, `<name>-gate`, also with a
program that knows nothing of a proxy. Podman only, no root. The folder:

    mode          one word: write (a name that is not listed goes through and is written down) or stop
    names/all     the names for every project; begin with a copy of names-all
    names/<one>   the names of one project: a name on a line, or .example.com for all below it

The files must be readable for all, as the gate has no rights on the machine. Put a list there whole: write it beside the old one with a dot
before its name, which the gate does not read, then move it: `cp my-list names/.demo && chmod 644 names/.demo && mv names/.demo names/demo`.
Then `container/run <settings> gate again`; connections that are open stay. What is wrong is closed: a line that is not a name, or a last line with no
end, does not count, nor does anything of a list that is not a file of plain text; until it is put right the mode is stop. `again` says which line, with exit 2.
`podman logs <name>-gate` shows what was asked for: time, port, name, and yes, no or let through. No contents and no path.

It passes names, not projects: all lists in the folder count for the whole container. It takes ports 80 and 443 and no other, by name,
over TCP with IPv4; it goes on to the same port. Another port is refused at once and is not written down. ssh, UDP, an address with no
name and an address of a private network never go, in both modes. The names of the internet have a made-up address inside, 198.18.0.1.
A name that is allowed can still be used to send data out.

**A key that stays outside.** `container/run <settings> put-key <name> <Header>` reads the key, in one piece as above, from stdin into
the gate's memory, and says yes only when the gate that runs has taken it. The name must be on a list; when it goes off the lists, its
key goes too. A program in the container calls `http://<name>/…` with no key; the gate adds the header and goes on by https. For a
program that can only call https, the gate has a certificate of its own for these names alone: `container/run <settings> gate ca` prints it, and the program must be told to trust it. All other names keep their own
certificates. Without that every program refuses such a name by https. Tried, with that certificate in a file: Node and Bun take it
from `NODE_EXTRA_CA_CERTS`. curl, gh and Python want `SSL_CERT_FILE`, git `GIT_SSL_CAINFO`: a file with the usual certificates
(`/etc/ssl/certs/ca-certificates.crt`) and this one. Chromium takes neither: let it call by http. A new start of the gate has no key:
send it again. `container/run <settings> gate names` tells the names that have a key now, as the running gate says it; exit 2 when one of its
two parts does not answer: then it is not known which name has one. All names with a key together have at most 12,000 bytes. `forget` takes
a key away, or all: when it comes back no request gets it, also on a connection that was open. For that it cuts the connections to names with a key, and no other one. When nothing shows that they are cut, the gate ends itself, says so with exit 2,
and starts again with no key. A changed key does the same. The answer of the service goes back as it
is, so a service that repeats the key would show it.

## Browser

`mission-browser <url>` is Chromium with a new, empty profile that is gone when it ends. `mission-display <command>` gives a command a
display of 1280x800 in memory; `scrot <file.png>` there takes a picture. Chromium's own `--screenshot` does not end with an empty
profile. Nothing of it runs when nobody asks. Playwright's tests work as they are.

## Limits

3 processors, 12 GB of memory (the folders in memory count) and 2048 processes, if the settings do not say another. The image is
read-only; only the home, `/tmp`, `/var/tmp` and `/run` can be written. No rights beyond those of a plain user, no socket of an engine.
Of the machine it sees its own home folder and nothing else. With podman its network goes out by the interface that leads to the
internet, and by no other: it reaches no address of the machine, no private network the machine is in, and no other container, and only
IPv4. With docker (its own bridge) it does reach what the machine listens on at all its addresses: use that to try things, not for work.

Port 47100, where the leads' broker listens, is kept back in the container's own network (`net.ipv4.ip_local_reserved_ports`): the system gives it to
no outgoing connection. A `"port"` of its own for this machine in home's config is not kept back: take one below 32768. A container has this from its next start with this `run`.

## A new image, and back

Load the new file, change `IMAGE` in the settings, restart the unit. The home stays. For the way back put the old id there again;
so keep the old image until the new one has worked.

To take an old image away: `podman images -a --no-trunc` before, `podman rmi --no-prune <its full id>`, and the same list after. Compare the
two lists: only that one id may be gone. Without `--no-prune` podman also takes away each unnamed image that the old one was built on, and
that can be the one you want to keep. Never `podman image prune` on a machine that others use too.
