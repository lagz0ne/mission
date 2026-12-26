// The container of Mission (container/): what its scripts give to the engine and to Mission, with a made-up engine and a
// made-up mission command. The image itself is looked at by container/check, which runs in container/build.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", "container"), roots: string[] = [], ID = "sha256:" + "a".repeat(64);
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const folder = (at = tmpdir()) => { const d = mkdtempSync(join(at, "container-")); roots.push(d); return d; };
const script = (file: string, text: string) => { writeFileSync(file, "#!/bin/bash\n" + text); chmodSync(file, 0o755); };
/** a folder in memory, or none on this machine */
const memory = spawnSync("stat", ["-f", "-c", "%T", "/dev/shm"], { encoding: "utf8" }).stdout?.trim() === "tmpfs" ? "/dev/shm" : "";

/** container/run with an engine that writes down what it was given */
function machine(words: Record<string, string> = {}) {
  const d = folder(), bin = join(d, "bin"), home = join(d, "home"), file = join(d, "settings");
  mkdirSync(bin); mkdirSync(home);
  script(join(bin, "ip"), "echo 'default via 192.0.2.1 dev out0 proto dhcp metric 100'\n");
  for (const e of ["podman", "docker"]) script(join(bin, e), `echo "${e} $*" >>"${d}/calls"; echo ${e} >"${d}/seen"; printf '%s\\n' "$@" >>"${d}/seen"; [ "$1 $2" != "exec -i" ] || cat >"${d}/fed"\n`);
  const all: Record<string, string> = { IMAGE: ID, NAME: "try", HOME_DIR: home, ...words };
  writeFileSync(file, Object.entries(all).map(([k, v]) => k + "=" + v).join("\n") + "\n");
  return { d, home, file, calls: () => readFileSync(join(d, "calls"), "utf8").trim().split("\n"), fed: () => readFileSync(join(d, "fed"), "utf8"), run: (args: string[], input = "") => { const r = spawnSync("bash", [join(DIR, "run"), file, ...args], { encoding: "utf8", input, env: { PATH: bin + ":" + process.env.PATH, HOME: d } }); return { code: r.status, out: r.stdout + r.stderr }; }, seen: () => (existsSync(join(d, "seen")) ? readFileSync(join(d, "seen"), "utf8").trim().split("\n") : []) };
}

test("the scripts are bash that reads", () => {
  for (const f of ["browser", "build", "check", "gate", "run", "start", "values"]) expect([f, spawnSync("bash", ["-n", join(DIR, f)]).status]).toEqual([f, 0]);
});

test("every version is one number, the base goes by its digest, and what is loaded by hand has a checksum", () => {
  const v = Object.fromEntries(readFileSync(join(DIR, "versions"), "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  expect(v.BASE).toMatch(/@sha256:[0-9a-f]{64}$/);
  for (const n of ["NODE", "BUN", "GH", "JQ"]) expect(v[n + "_SHA256"]).toMatch(/^[0-9a-f]{64}$/);
  for (const [k, x] of Object.entries(v)) if (k !== "BASE" && !k.endsWith("_SHA256")) expect([k, x]).toEqual([k, expect.stringMatching(/^\d+\.\d+\.\d+$/)]);
  // the container's Paseo is the one that Mission talks to
  const pack = JSON.parse(readFileSync(join(DIR, "..", "package.json"), "utf8"));
  expect(({ ...pack.dependencies, ...pack.devDependencies })["@getpaseo/client"]).toBe(v.PASEO);
});

test("up gives the engine a container with its home, its limits and no more", () => {
  const m = machine(), r = m.run(["up"]), s = m.seen();
  expect(r).toEqual({ code: 0, out: "" });
  expect(s.slice(0, 2)).toEqual(["podman", "run"]);
  for (const o of ["--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pull=never", "--http-proxy=false", "--network=pasta:--ipv4-only,--outbound-if4,out0,--map-guest-addr,none", "--hosts-file=none", "--userns=keep-id:uid=1000,gid=1000"]) expect(s).toContain(o);
  const after = (o: string) => s.filter((_, i) => s[i - 1] === o);
  expect([after("--cpus"), after("--memory"), after("--memory-swap"), after("--pids-limit")]).toEqual([["3"], ["12g"], ["12g"], ["2048"]]);
  expect([after("-v"), after("--tmpfs").at(-1)]).toEqual([[m.home + ":/home/mission"], "/run/mission-values:rw,noexec,nosuid,nodev,mode=1777,size=1m"]);
  expect(s.at(-1)).toBe(ID);
});

test("with a gate: the rules of the network come first, then the gate with no rights, then Mission's container in that network with no way of its own", () => {
  const lists = join(folder(), "gate"); mkdirSync(join(lists, "names"), { recursive: true }); writeFileSync(join(lists, "names/all"), "github.com\n"); chmodSync(lists, 0o755); chmodSync(join(lists, "names"), 0o755); chmodSync(join(lists, "names/all"), 0o644);
  const m = machine({ GATE: lists }); expect(m.run(["up"])).toEqual({ code: 0, out: "" });
  const c = m.calls(), way = "--network=pasta:--ipv4-only,--outbound-if4,out0,--map-guest-addr,none", at = (s: string) => c.findIndex((x) => x.includes(s));
  expect([at("pod rm"), at("pod create"), at("mission-gate walls"), at("mission-gate up"), at("podman exec try-gate"), at("--name try ")]).toEqual([0, 1, 2, 3, 4, 5]);
  expect(c.map((x) => x.includes(way))).toEqual([false, true, false, false, false, false]);
  expect(c.map((x) => x.includes("NET_ADMIN"))).toEqual([false, false, true, false, false, false]);
  expect(c[5]).toContain("--pod try-pod"); expect(c[5]).toContain("--user 1000:1000"); expect(c[5]).not.toContain("--userns"); for (const x of [2, 3]) expect(c[x]).toContain("--user 0:0 --read-only");
  // a key goes in by stdin; what the engine is told is the name of it only
  m.run(["key", "api.example.com", "Authorization"], "Bearer made-up\n"); expect([m.seen().slice(1), m.fed()]).toEqual([["exec", "-i", "try-gate", "mission-gate", "key", "api.example.com", "Authorization"], "Bearer made-up\n"]);
  m.run(["stop"]); expect(m.calls().slice(-2)).toEqual(["podman stop -t 60 try", "podman pod rm -f -i -t 5 try-pod"]);
  // refused before anything starts
  chmodSync(join(lists, "names/all"), 0o600); const no = machine({ GATE: lists }); expect(no.run(["up"]).out).toContain("not readable for all"); expect(no.calls().length).toBe(1);
  const d = machine({ GATE: lists, ENGINE: "docker" }); expect(d.run(["up"])).toEqual({ code: 2, out: "stop: GATE needs podman\n" }); expect(machine().run(["key", "a.b", "X"]).out).toContain("needs a gate");
}, 30_000);

/** container/gate with lists of its own, and a made-up HAProxy that takes every setting */
function gate(mode: string, names: Record<string, string>) {
  const d = folder(), bin = join(d, "bin"), lists = join(d, "lists"), at = join(d, "at"); for (const x of [bin, join(lists, "names"), at]) mkdirSync(x, { recursive: true });
  script(join(bin, "haproxy"), "exit 0\n"); writeFileSync(join(lists, "mode"), mode + "\n"); for (const [n, t] of Object.entries(names)) writeFileSync(join(lists, "names", n), t);
  return { at: (f: string) => readFileSync(join(at, f), "utf8"), run: (args: string[], input = "") => { const r = spawnSync("bash", [join(DIR, "gate"), ...args], { encoding: "utf8", input, env: { PATH: bin + ":" + process.env.PATH, MISSION_GATE_LISTS: lists, MISSION_GATE: at } }); return { code: r.status, out: r.stdout + r.stderr }; } };
}

test.skipIf(!Bun.which("openssl"))("the gate joins the lists; in the mode stop a name that is not listed is refused, in the mode write it is only written down", () => {
  const names = { all: "# for all\ngithub.com\n.example.com", one: "Registry\n" }, wrong = gate("stop", names).run(["again"]); expect(wrong).toEqual({ code: 2, out: "mission-gate: stop: one has a line that is not a name\n" });
  const lines = (g: ReturnType<typeof gate>) => g.at("haproxy.cfg").split("\n").map((l) => l.trim()), refuse = ["tcp-request content reject if !listed", 'http-request deny deny_status 403 content-type text/plain string "mission gate: this name is not on the list" if !keyed !listed'];
  for (const mode of ["stop", "write"]) {
    const g = gate(mode, { ...names, one: "registry.npmjs.org\n" }); expect(g.run(["again"])).toEqual({ code: 0, out: "" });
    expect([g.at("exact"), g.at("below")]).toEqual(["github.com\nregistry.npmjs.org\n", ".example.com\n"]);
    expect(refuse.map((r) => lines(g).includes(r))).toEqual([mode === "stop", mode === "stop"]);
    // the real HAProxy reads a comma in str() as a second word and refuses the file
    expect(g.at("haproxy.cfg")).not.toMatch(/\bstr\([^)]*,/);
  }
  expect(gate("off", {}).run(["again"]).out).toContain("mode is write or stop");
});

test.skipIf(!Bun.which("openssl"))("a key is in the gate's memory for its one name, and is never printed", () => {
  const g = gate("stop", {}), r = g.run(["key", "api.example.com", "X-Api-Key"], "made up key\n"); expect(r).toEqual({ code: 0, out: "" });
  expect([g.at("key-names"), g.at("values")]).toEqual(["api.example.com\n", "api.example.com made up key\n"]); expect(g.at("haproxy.cfg")).toContain("set-header X-Api-Key %[var(txn.name),map("); expect(g.at("haproxy.cfg")).not.toContain("made up");
  for (const [a, k] of [[["key", "api.example.com", "X Y"], "x"], [["key", "../x", "X"], "x"], [["key", "a.example.com", "X"], "made-up\r"], [["key", "a.example.com", "X"], ""]] as [string[], string][]) { const no = g.run(a, k); expect(no.code).toBe(2); expect(no.out).not.toContain("made-up"); }
  g.run(["forget"]); expect([g.at("key-names"), g.at("values")]).toEqual(["", ""]);
});

test("values and forget go into the running container by stdin: no word of a value goes to the engine as a word or to the screen", () => {
  const m = machine(), r = m.run(["values"], "FIRST=made-up one\n");
  expect(r).toEqual({ code: 0, out: "" });
  expect([m.seen(), m.fed()]).toEqual([["podman", "exec", "-i", "try", "mission-values", "put"], "FIRST=made-up one\n"]);
  expect(m.run(["forget"]).code).toBe(0); expect(m.seen()).toEqual(["podman", "exec", "try", "mission-values", "forget"]);
});

/** container/values with a folder of its own, in memory if this machine has one */
function values(at = join(folder(memory || undefined), "v")) {
  const home = folder(), wanted = join(home, ".config/mission/values-wanted"); mkdirSync(join(wanted, ".."), { recursive: true }); mkdirSync(at, { recursive: true });
  return { at, wanted, run: (args: string[], input = "", env: Record<string, string> = {}) => { const r = spawnSync("bash", [join(DIR, "values"), ...args], { encoding: "utf8", input, env: { PATH: process.env.PATH ?? "", HOME: home, MISSION_VALUES: at, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; } };
}

test.skipIf(!memory)("a value is a file in memory for its owner only; the next command has it whole, and only names are printed", () => {
  const v = values(), odd = "made-up a=b 'c' \"$HOME\" `id` \\n ";
  expect(v.run(["put"], "FIRST=" + odd + "\nSECOND=\n")).toEqual({ code: 0, out: "FIRST\nSECOND\n" });
  expect(readFileSync(join(v.at, "FIRST"), "utf8")).toBe(odd); expect(statSync(join(v.at, "FIRST")).mode & 0o777).toBe(0o600);
  expect(v.run(["run", "bash", "-c", 'printf "[%s][%s][%s]" "$FIRST" "${SECOND-none}" "$1"', "x", "a b"])).toEqual({ code: 0, out: "[" + odd + "][][a b]" });
  // a new one for the same name, and the exit of the command is the exit
  v.run(["put"], "FIRST=two"); expect(v.run(["run", "bash", "-c", "echo $FIRST; exit 7"])).toEqual({ code: 7, out: "two\n" });
  // one bad line: nothing of it is taken, and the line is not printed
  const bad = v.run(["put"], "THIRD=x\nmade-up line\n"); expect([bad.code, bad.out, v.run(["names"]).out]).toEqual([2, "stop: a line on stdin is not NAME=value: nothing is taken\n", "FIRST\nSECOND\n"]);
  expect([v.run(["forget", "FIRST"]).code, v.run(["names"]).out, v.run(["forget"]).code, readdirSync(v.at)]).toEqual([0, "SECOND\n", 0, []]);
});

test.skipIf(!memory)("the names that are wanted and not there are told, with exit 1; none wanted is exit 0", () => {
  const v = values(); expect(v.run(["missing"])).toEqual({ code: 0, out: "" });
  writeFileSync(v.wanted, "# for one project\nFIRST\n\nSECOND"); v.run(["put"], "FIRST=x\n");
  expect(v.run(["missing"])).toEqual({ code: 1, out: "SECOND\n" });
  v.run(["put"], "SECOND=x\n"); expect(v.run(["missing"])).toEqual({ code: 0, out: "" });
});

test.skipIf(!memory)("a name that changes how Mission, an agent, git or a shell runs is refused, and never goes into a command", () => {
  const v = values(), all = ["PATH", "HOME", "LD_PRELOAD", "NODE_OPTIONS", "BASH_ENV", "GIT_SSH_COMMAND", "HTTPS_PROXY", "NO_PROXY", "MISSION_CONFIG", "PASEO_HOME", "CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "CODEX_HOME", "OPENAI_API_KEY", "UID"];
  for (const n of all) { expect([n, v.run(["put"], "FIRST=x\n" + n + "=made-up\n")]).toEqual([n, { code: 2, out: `stop: ${n} is not a name for a project's value: nothing is taken\n` }]); expect(readdirSync(v.at)).toEqual([]); }
  // one that somebody else put there is not taken either
  writeFileSync(join(v.at, "GIT_DIR"), "made-up"); v.run(["put"], "MY_PATH=x\nGITHUB_ORG=y\n");
  expect([v.run(["names"]).out, v.run(["run", "bash", "-c", "echo ${GIT_DIR-none}"]).out]).toEqual(["GITHUB_ORG\nMY_PATH\n", "none\n"]);
  writeFileSync(v.wanted, "PATH\nMY_PATH\nLD_PRELOAD\n"); expect([v.run(["missing"]), v.run(["never"])]).toEqual([{ code: 0, out: "" }, { code: 0, out: "PATH\nLD_PRELOAD\n" }]);
});

test("put refuses a folder that is on a disk", () => {
  if (spawnSync("stat", ["-f", "-c", "%T", import.meta.dir], { encoding: "utf8" }).stdout.trim() === "tmpfs") return;
  const d = mkdtempSync(join(import.meta.dir, "container-disk-")); roots.push(d);
  const r = values(join(d, "v")).run(["put"], "ONE=made-up\n"); expect(r.code).toBe(2); expect(r.out).toContain("not in memory"); expect(readdirSync(join(d, "v"))).toEqual([]);
});

test("a name for the image, a word that is not known and a home that is not there are refused", () => {
  for (const [w, why] of [[{ IMAGE: "mission:latest" }, "not the id"], [{ TOKEN: "x" }, "not known: TOKEN"], [{ NAME: "a b" }, "NAME"], [{ ENGINE: "sh" }, "podman or docker"]] as [Record<string, string>, string][]) { const m = machine(w), r = m.run(["up"]); expect(r.code).toBe(2); expect(r.out).toContain(why); expect(m.seen()).toEqual([]); }
  const gone = machine({ HOME_DIR: "/no/such/folder" });
  expect(gone.run(["up"])).toEqual({ code: 2, out: "stop: no folder /no/such/folder\n" });
});

/** container/start with a made-up mission command, whose daemon is a sleep of ours */
function inside(o: { mission?: boolean; worker?: boolean; wanted?: string } = {}) {
  const d = folder(), bin = join(d, ".local/bin"), paseo = join(d, ".local/share/mission-daemon/home"), none = join(d, "none");
  for (const x of [bin, paseo, none, join(d, ".config/mission")]) mkdirSync(x, { recursive: true });
  script(join(bin, "mission-values"), `exec bash ${join(DIR, "values")} "$@"\n`);
  if (o.mission) script(join(bin, "mission"), `echo "$*" >>"${d}/told"; if [ "$2" = start ]; then sleep 1 >/dev/null 2>&1 & echo "{\\"pid\\":$!}" >"${paseo}/paseo.pid"; fi\n`);
  if (o.worker) writeFileSync(join(d, "start-worker"), "echo the old way\n");
  if (o.wanted) writeFileSync(join(d, ".config/mission/values-wanted"), o.wanted);
  const r = () => { const p = spawnSync("bash", [join(DIR, "start")], { encoding: "utf8", timeout: 20_000, env: { PATH: bin + ":" + process.env.PATH, HOME: d, MISSION_VALUES: none } }); return { code: p.status, out: p.stdout + p.stderr }; };
  return { d, paseo, run: r, told: () => readFileSync(join(d, "told"), "utf8").trim().split("\n") };
}

test("start names the values that are wanted and not here, starts Mission all the same, and ends when Mission's Paseo ends", () => {
  const c = inside({ mission: true, wanted: "MADE_UP\nNODE_OPTIONS\nOTHER\n" });
  writeFileSync(join(c.paseo, "paseo.pid"), '{"pid":1}');
  const r = c.run();
  expect(r.code).toBe(1);
  expect(c.told()).toEqual(["daemon start"]);
  expect(r.out).toContain("values: wanted, not here until home sends them: MADE_UP OTHER\n"); expect(r.out).toContain("values: never taken, so not in the wanted ones either: NODE_OPTIONS\n");
  expect(readFileSync(join(c.paseo, "paseo.pid.previous"), "utf8")).toBe('{"pid":1}');
}, 30_000);

test("a start script of the home goes before", () => {
  const c = inside({ mission: true, worker: true });
  expect(c.run()).toEqual({ code: 0, out: "mission-container: values: none are wanted\nmission-container: goes on with ~/start-worker\nthe old way\n" });
  expect(existsSync(join(c.d, "told"))).toBe(false);
});

/** a file as the engine writes an image, with these files in its one layer */
function image(files: Record<string, string>, config: object = {}) {
  const d = folder(), l = join(d, "layer"), i = join(d, "image"), t = join(d, "scratch");
  for (const x of [l, i, t]) mkdirSync(x);
  for (const [f, text] of Object.entries(files)) { mkdirSync(join(l, f, ".."), { recursive: true }); writeFileSync(join(l, f), text); }
  spawnSync("tar", ["-cf", join(i, "one.tar"), "-C", l, "."]);
  writeFileSync(join(i, "config.json"), JSON.stringify(config)); writeFileSync(join(i, "manifest.json"), JSON.stringify([{ Config: "config.json", Layers: ["one.tar"] }]));
  spawnSync("tar", ["-cf", join(d, "image.tar"), "-C", i, "."]);
  const r = spawnSync("bash", [join(DIR, "check"), join(d, "image.tar")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", TMPDIR: t } });
  return { code: r.status, out: r.stdout + r.stderr, left: readdirSync(t) };
}

test("check finds a secret in a file and in the image's words, a login, a clone and Mission, and never prints the secret", () => {
  const key = "sk-" + "ant-oat01-" + "Zz9".repeat(20);
  expect(image({ "etc/os-release": "x", "home/mission/.bashrc": "x" })).toEqual({ code: 0, out: "looked through 1 layers: no secret, no login, no clone, no Mission\n", left: [] });
  for (const [files, where] of [[{ "opt/x/env": "TOKEN=" + key }, "opt/x/env"], [{ "opt/r/.git/HEAD": "x" }, ".git"], [{ "opt/.credentials.json": "{}" }, ".credentials.json"], [{ "usr/local/bin/mission": "x" }, "bin/mission"], [{ "root/notes": "x" }, "root/notes in a home"]] as [Record<string, string>, string][]) {
    const r = image(files); expect([where, r.code]).toEqual([where, 1]); expect(r.out).toContain(where); expect(r.out).not.toContain(key); expect(r.left).toEqual([]);
  }
  // the letters of a library's table are no key; the same letters in a text are
  const table = "AKIA" + "ISLANDISSHARITAL";
  expect(image({ "usr/lib/x.so": "\x7fELF" + table }).code).toBe(0); expect(image({ "usr/lib/x.so": "\x7fELF" + key }).code).toBe(1); expect(image({ "etc/x": table }).code).toBe(1);
  const words = image({ "etc/x": "x" }, { config: { Env: ["A=" + key] } });
  expect(words.code).toBe(1); expect(words.out).not.toContain(key);
});
