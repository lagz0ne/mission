// A machine for the tests of a fill (receive, send): a made-up engine whose containers are folders, the real mission-values in them, a made-up
// gate, and container/receive with the paths of this machine changed. Each test file calls the "ends" after each test.
import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DIR = join(import.meta.dir, "..", "container"), ends: (() => void)[] = [], CLEAN = "/usr/bin/env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent";
export const memory = spawnSync("stat", ["-f", "-c", "%T", "/dev/shm"], { encoding: "utf8" }).stdout?.trim() === "tmpfs" ? "/dev/shm" : "";
export const folder = (at: string) => { const d = mkdtempSync(join(at, "receive-")); ends.push(() => rmSync(d, { recursive: true, force: true })); return d; };
export const script = (file: string, text: string) => { writeFileSync(file, "#!/bin/bash\n" + text); chmodSync(file, 0o755); };
export const sum = (b: string) => new Bun.CryptoHasher("sha256").update(b).digest("hex"), piece = (line: string) => `${Buffer.byteLength(line)} ${sum(line)}\n${line}`;
export const SECRET = "Zq7vK2mX9pLw4RtB8nHc3JdF6sGy1TaE", [C, G, C2, G2, POD, POD2, IMAGE, OTHER] = [..."abcdef12"].map((x) => x.repeat(64)) as [string, string, string, string, string, string, string, string], MACHINE = "0123456789abcdef".repeat(2), START = "1798365600123456789";

/** a machine with the container "one" and its gate. fault: a change in the receiver's text, planted */
export function machine(fault: (text: string) => string = (t) => t) {
  const d = folder(tmpdir()), mem = folder(memory || tmpdir()), bin = join(d, "bin"), home = join(d, "home"), at = join(home, ".local/state/mission-receive/one"); for (const x of [bin, home, join(d, "c"), join(d, "pods")]) mkdirSync(x);
  const file = join(d, "receive"), log = join(d, "log"), put = (f: string, t: string) => writeFileSync(join(d, f), t); put("log", "");
  put("swaps", "Filename Type Size Used Priority\n"); put("core", "|/bin/false\n"); put("crash", "0\n"); put("crypttab", ""); put("coredump", "[Coredump]\n#Storage=external\n"); mkdirSync(join(d, "block/dm-0/dm"), { recursive: true }); put("block/dm-0/dm/name", "swap0\n");
  let text = readFileSync(join(DIR, "receive"), "utf8");
  for (const [a, b] of [["LC_ALL=C PATH=", `LC_ALL=C PATH=${bin}:`], ["/proc/swaps", join(d, "swaps")], ["/proc/sys/kernel/core_pattern", join(d, "core")], ["/sys/kernel/kexec_crash_loaded", join(d, "crash")], ["/etc/crypttab", join(d, "crypttab")], ["/sys/block/", join(d, "block/")]] as const) { expect([a, text.includes(a)]).toEqual([a, true]); text = text.replaceAll(a, b); }
  writeFileSync(file, fault(text));
  script(join(bin, "systemd-run"), `[ ! -e "${d}/no-scope" ] || exit 1; echo "scope $*" >>"${log}"; [[ " $* " != *" -p MemorySwapMax=0 "* ]] || export NO_SWAP=1; while [[ $1 == -* ]]; do case $1 in -p) shift 2 ;; *) shift ;; esac; done; exec "$@"\n`);
  script(join(bin, "systemd-id128"), "echo " + MACHINE + "\n"); script(join(bin, "systemd-analyze"), `cat "${d}/coredump"\n`);
  // a helper goes on when podman's own program is ended, as in a container
  script(join(bin, "podman"), `echo "dumps $(ulimit -c) no-swap \${NO_SWAP:-0} podman $*" >>"${log}"; shopt -s nullglob
of() { for x in "${d}"/c/*; do if [ "\${x##*/}" = "$1" ] || [ "$(cat "$x/name")" = "$1" ]; then echo "$x"; return 0; fi; done; return 1; }
case "$1 $2" in
"container inspect") x=$(of "$5") || exit 125; if [ "$4" = "{{.State.Running}}" ]; then cat "$x/runs"; elif [ "$4" = "{{.State.Running}} {{.State.StartedAt.UnixNano}}" ]; then echo "$(cat "$x/runs") $(cat "$x/started")"; else echo "\${x##*/} $(cat "$x/image") $(cat "$x/pod") $(cat "$x/runs") $(cat "$x/started") $(cat "$x/tmpfs")"; fi ;;
"container exists") of "$3" >/dev/null || exit 1 ;;
"pod inspect") cat "${d}/pods/$5" ;;
top*) x=$(of "$2") || exit 125; echo COMMAND; pgrep -af "$x/bin/mission-" | sed "s,$x/bin/,/usr/local/bin/," ;;
"exec -i") x=$(of "$3") || exit 125; shift 3; a=("$@"); [ "\${a[4]%/*}" = /usr/local/bin ] || exit 127; a[4]=$x/bin/\${a[4]##*/}; if [ -e "${d}/late" ] && [[ " $* " == *" put "* ]]; then : >"${d}/begun"; while [ ! -e "${d}/go" ]; do sleep 0.05; done; fi; setsid "\${a[@]}" <&0 9>&- & wait $! ;;
*) exit 125 ;; esac\n`);
  const c = (id: string) => ({ at: join(mem, id), values: () => readdirSync(join(mem, id)).sort(), get: (n: string) => readFileSync(join(mem, id, n), "utf8"), set: (f: string, t: string) => writeFileSync(join(d, "c", id, f), t), slow: () => { const f = join(d, "c", id, "bin/mission-values"), t = readFileSync(f, "utf8"); expect(t).toContain("  # it is whole\n"); script(f, t.replace("  # it is whole\n", `  : >"${d}/whole"; while [ ! -e "${d}/go" ]; do sleep 0.05; done\n`)); }, gone: () => rmSync(join(d, "c", id), { recursive: true }),
    /** a key that this gate holds and does not use yet: it does not name it */
    hide: (n: string) => { mkdirSync(join(mem, id, ".held"), { recursive: true }); renameSync(join(mem, id, n), join(mem, id, ".held", n)); }, hidden: () => readdirSync(join(mem, id, ".held")),
    /** the same container, started again: its memory is empty */
    restart: () => { rmSync(join(mem, id), { recursive: true }); mkdirSync(join(mem, id)); const f = join(d, "c", id, "started"); writeFileSync(f, String(BigInt(readFileSync(f, "utf8").trim()) + 7n) + "\n"); } });
  /** makes a container and its gate, with a pod */
  const make = (id: string, gate: string, pod: string) => {
    for (const [x, name] of [[id, "one"], [gate, "one-gate"]] as const) { mkdirSync(join(d, "c", x, "bin"), { recursive: true }); mkdirSync(join(mem, x)); for (const [f, t] of [["name", name], ["image", IMAGE], ["pod", pod], ["runs", "true"], ["started", START], ["tmpfs", "rw,size=1m"]] as const) c(x).set(f, t + "\n"); }
    writeFileSync(join(d, "pods", pod), pod + " one\n"); const v = join(d, "c", id, "bin/mission-values"); writeFileSync(v, readFileSync(join(DIR, "values"), "utf8").replaceAll("/run/mission-values", join(mem, id))); chmodSync(v, 0o755);
    script(join(d, "c", gate, "bin/mission-gate"), `at="${join(mem, gate)}"; case $1 in names) [ ! -e "${d}/mute" ] || exit 2; ls "$at" ;; put-key) cat >"$at/$2"; echo "header $3" >>"${log}" ;; forget) rm -f "$at/$2" "$at/.held/$2" ;; esac\n`);
  };
  make(C, G, POD);
  const env = { PATH: process.env.PATH ?? "", HOME: home }, m = {
    d, file, env, make, c, put, has: (f: string) => existsSync(join(d, f)), log: () => readFileSync(log, "utf8"), state: (f: string) => (existsSync(join(at, f)) ? readFileSync(join(at, f), "utf8").trim() : null), at,
    ask: (input: string, args = ["one"], more: Record<string, string> = {}) => { const r = spawnSync("bash", [file, ...args], { encoding: "utf8", input, env: { ...env, ...more } }); return { code: r.status, out: r.stdout, err: r.stderr }; },
  };
  ends.unshift(() => { spawnSync("pkill", ["-KILL", "-f", "--", d + "/"]); });
  return m;
}
export const until = async (is: () => boolean, ms = 10_000) => { for (let i = 0; i < ms / 25 && !is(); i++) await Bun.sleep(25); expect(is()).toBe(true); };
export const LOOK = `machine ${MACHINE}\ncontainer ${C} sha256:${IMAGE} ${START} one\ngate ${G} sha256:${IMAGE} ${START}\n`, line = `DB_URL=${SECRET}\n`;

/** what the made-up folder and table of the sender have */
export const KEY = "Bearer Kp4sT8wV2nQx6Lz", ROW = `container vibea2 one sha256:${IMAGE} demo`, VALUE = "value demo DB_URL test demo/env#DB_URL", API = "key demo api.example.com dev demo/api-key X-Api-Key", BOTH = ["value DB_URL", "key api.example.com"];

/** home's side of a fill beside the made-up machine. fault: a change in the sender's text, planted */
export function home(fault: (text: string) => string = (t) => t) {
  const m = machine(), d = join(m.d, "sender"), bin = join(d, "bin"), place = join(d, "place"), at = join(place, "folder"), log = join(d, "log"); for (const x of [d, bin, place, at, join(at, "demo")]) mkdirSync(x);
  const put = (f: string, t: string) => writeFileSync(join(d, f), t), table = (...rows: string[]) => put("place/table", rows.join("\n") + "\n");
  put("log", ""); put("swaps", "Filename Type Size Used Priority\n"); put("core", "|/bin/false\n"); put("crash", "0\n"); put("crypttab", ""); table(ROW, VALUE, API); put("place/ssh", "Host vibea2\n  HostName 192.0.2.7\n");
  put("place/folder/demo/env", `OTHER=1\nDB_URL=${SECRET}\n# DB_URL=no\nMY_DB_URL=no\n`); put("place/folder/demo/api-key", KEY + "\n");
  let text = readFileSync(join(DIR, "send"), "utf8");
  for (const [a, b] of [["LC_ALL=C PATH=", `LC_ALL=C PATH=${bin}:`], ["/proc/swaps", join(d, "swaps")], ["/proc/sys/kernel/core_pattern", join(d, "core")], ["/sys/kernel/kexec_crash_loaded", join(d, "crash")], ["/etc/crypttab", join(d, "crypttab")]] as const) { expect([a, text.includes(a)]).toEqual([a, true]); text = text.replaceAll(a, b); }
  const file = join(d, "send"); writeFileSync(file, fault(text)); script(join(bin, "systemd-run"), readFileSync(join(m.d, "bin/systemd-run"), "utf8").replace("#!/bin/bash\n", "").replaceAll(join(m.d, "log"), log));
  // "cut" has the word of a request and where its way is cut: before the machine has it, or after it is done
  script(join(bin, "ssh"), `{ echo "ssh dumps $(ulimit -c) no-swap \${NO_SWAP:-0} \${*@Q}"; env; } >>"${log}"; [ ! -e "${d}/down" ] || { echo "no route" >&2; exit 255; }
while [[ $1 == -* ]]; do case $1 in -F | -o) shift 2 ;; *) shift ;; esac; done; [ "$*" = vibea2 ] || exit 255
IFS= read -r l; echo "asks \${l#* }" >>"${log}"; read -r w how 2>/dev/null <"${d}/cut"; r=(env -i "PATH=$PATH" "HOME=${m.env.HOME}" bash "${m.file}" one)
if [[ $l == *" $w "* ]] && [ -n "$w" ]; then [ "$how" = before ] || { echo "$l"; cat; } | "\${r[@]}" >/dev/null 2>&1; exit 255; fi
{ echo "$l"; cat; } | "\${r[@]}"; exit "\${PIPESTATUS[1]}"\n`); put("cut", "");
  const env = { PATH: process.env.PATH ?? "", HOME: m.env.HOME }, words = (what: string, names: string[]) => `${what} demo vibea2 ${names.length}\n${names.map((n) => n + "\n").join("")}`;
  const raw = (input: string, args = [place], more: Record<string, string> = {}) => { const r = spawnSync("bash", [file, ...args], { encoding: "utf8", input, env: { ...env, ...more } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  return { m, d, place, at, file, env, put, table, raw, words, log: () => readFileSync(log, "utf8"), read: (f: string) => readFileSync(join(d, f), "utf8"),
    /** without the line that says whose machine it is: an answer has it first, and a refusal has it when the table was read */
    ask: (what: string, names: string[] = BOTH) => { const r = raw(words(what, names)), out = r.out.split("\n").filter(Boolean), given = out[0] === "table demo vibea2"; expect([what, r.code, given || r.code === 2]).toEqual([what, r.code, true]); return [r.code, given ? out.slice(1) : out, r.err] as const; },
    /** the requests that reached the machine since the last call, without number and id */
    asks: (() => { let n = 0; return () => { const all = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("asks ")).map((l) => l.slice(5).replace(/ [0-9a-f]{64}/, "")), out = all.slice(n); n = all.length; return out; }; })(),
    /** what the record says, without number and time */
    record: () => (existsSync(join(place, "record")) ? readFileSync(join(place, "record"), "utf8").trim().split("\n").map((l) => l.split(" ").slice(2).join(" ")) : []) };
}
