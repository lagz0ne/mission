// The container of Mission (container/): what its scripts give to the engine and to Mission, with a made-up engine and a
// made-up mission command. The image itself is looked at by container/check, which runs in container/build.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  const d = folder(), bin = join(d, "bin"), home = join(d, "home"), values = join(memory ? folder(memory) : d, "values"), file = join(d, "settings");
  mkdirSync(bin); mkdirSync(home);
  script(join(bin, "ip"), "echo 'default via 192.0.2.1 dev out0 proto dhcp metric 100'\n");
  for (const e of ["podman", "docker"]) script(join(bin, e), `echo ${e} >"${d}/seen"; printf '%s\\n' "$@" >>"${d}/seen"\n`);
  const all: Record<string, string> = { IMAGE: ID, NAME: "try", HOME_DIR: home, VALUES: values, ...words };
  writeFileSync(file, Object.entries(all).map(([k, v]) => k + "=" + v).join("\n") + "\n");
  return { d, home, values, file, run: (args: string[], input = "") => { const r = spawnSync("bash", [join(DIR, "run"), file, ...args], { encoding: "utf8", input, env: { PATH: bin + ":" + process.env.PATH, HOME: d } }); return { code: r.status, out: r.stdout + r.stderr }; }, seen: () => (existsSync(join(d, "seen")) ? readFileSync(join(d, "seen"), "utf8").trim().split("\n") : []) };
}

test("the scripts are bash that reads", () => {
  for (const f of ["build", "check", "run", "start"]) expect([f, spawnSync("bash", ["-n", join(DIR, f)]).status]).toEqual([f, 0]);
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

test.skipIf(!memory)("up gives the engine a container with its home, its limits and no more", () => {
  const m = machine(), r = m.run(["up"]), s = m.seen();
  expect(r).toEqual({ code: 0, out: "" });
  expect(s.slice(0, 2)).toEqual(["podman", "run"]);
  for (const o of ["--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pull=never", "--http-proxy=false", "--network=pasta:--ipv4-only,--outbound-if4,out0,--map-guest-addr,none", "--hosts-file=none", "--userns=keep-id:uid=1000,gid=1000"]) expect(s).toContain(o);
  const after = (o: string) => s.filter((_, i) => s[i - 1] === o);
  expect([after("--cpus"), after("--memory"), after("--memory-swap"), after("--pids-limit")]).toEqual([["3"], ["12g"], ["12g"], ["2048"]]);
  expect(after("-v")).toEqual([m.home + ":/home/mission", m.values + ":/run/mission-values:ro"]);
  expect(s.at(-1)).toBe(ID);
});

test.skipIf(!memory)("a value goes to a file in memory; no word of it goes to the engine or to the screen, and forget takes it away", () => {
  const m = machine(), r = m.run(["values"], "FIRST=made-up one=1\nSECOND=\n");
  expect(r).toEqual({ code: 0, out: "FIRST\nSECOND\n" });
  expect(readFileSync(join(m.values, "FIRST"), "utf8")).toBe("made-up one=1");
  m.run(["up"]);
  expect(m.seen().join("\n")).not.toContain("made-up");
  expect(m.run(["values"], "not a name\n").code).toBe(2);
  expect(m.run(["forget"]).code).toBe(0);
  expect(readdirSync(m.values)).toEqual([]);
});

test("up and values refuse a folder for the values that is on a disk", () => {
  if (spawnSync("stat", ["-f", "-c", "%T", import.meta.dir], { encoding: "utf8" }).stdout.trim() === "tmpfs") return;
  const d = mkdtempSync(join(import.meta.dir, "container-disk-")); roots.push(d);
  const m = machine({ VALUES: join(d, "values") });
  for (const a of ["up", "values"]) { const r = m.run([a], "ONE=made-up\n"); expect(r.code).toBe(2); expect(r.out).toContain("not in memory"); }
  expect(m.seen()).toEqual([]);
  expect(readdirSync(join(d, "values"))).toEqual([]);
});

test("a name for the image, a word that is not known and a home that is not there are refused", () => {
  for (const [w, why] of [[{ IMAGE: "mission:latest" }, "not the id"], [{ TOKEN: "x" }, "not known: TOKEN"], [{ NAME: "a b" }, "NAME"], [{ ENGINE: "sh" }, "podman or docker"]] as [Record<string, string>, string][]) { const m = machine(w), r = m.run(["up"]); expect(r.code).toBe(2); expect(r.out).toContain(why); expect(m.seen()).toEqual([]); }
  if (!memory) return;
  const gone = machine({ HOME_DIR: "/no/such/folder" });
  expect(gone.run(["up"])).toEqual({ code: 2, out: "stop: no folder /no/such/folder\n" });
});

/** container/start with a made-up mission command, whose daemon is a sleep of ours */
function inside(o: { mission?: boolean; worker?: boolean } = {}) {
  const d = folder(), bin = join(d, ".local/bin"), values = join(d, "values"), paseo = join(d, ".local/share/mission-daemon/home");
  for (const x of [bin, values, paseo]) mkdirSync(x, { recursive: true });
  if (o.mission) script(join(bin, "mission"), `echo "$* ${"$"}{MADE_UP:-none}" >>"${d}/told"; if [ "$2" = start ]; then sleep 1 >/dev/null 2>&1 & echo "{\\"pid\\":$!}" >"${paseo}/paseo.pid"; fi\n`);
  if (o.worker) writeFileSync(join(d, "start-worker"), "echo the old way $MADE_UP\n");
  const r = () => { const p = spawnSync("bash", [join(DIR, "start")], { encoding: "utf8", timeout: 20_000, env: { PATH: bin + ":" + process.env.PATH, HOME: d, MISSION_VALUES: values } }); return { code: p.status, out: p.stdout + p.stderr }; };
  return { d, values, paseo, run: r, told: () => readFileSync(join(d, "told"), "utf8").trim().split("\n") };
}

test("start gives the values to Mission, prints only their names, and ends when Mission's Paseo ends", () => {
  const c = inside({ mission: true });
  writeFileSync(join(c.values, "MADE_UP"), "a b=c"); writeFileSync(join(c.values, "bad-name"), "made-up-bad");
  writeFileSync(join(c.paseo, "paseo.pid"), '{"pid":1}');
  const r = c.run();
  expect(r.code).toBe(1);
  expect(c.told()).toEqual(["daemon start a b=c"]);
  expect(r.out).toContain("values: MADE_UP\n"); expect(r.out).toContain("bad-name");
  expect(r.out).not.toContain("a b=c"); expect(r.out).not.toContain("made-up-bad");
  expect(readFileSync(join(c.paseo, "paseo.pid.previous"), "utf8")).toBe('{"pid":1}');
}, 30_000);

test("a start script of the home goes before", () => {
  const c = inside({ mission: true, worker: true });
  writeFileSync(join(c.values, "MADE_UP"), "x");
  expect(c.run()).toEqual({ code: 0, out: "mission-container: values: MADE_UP\nmission-container: goes on with ~/start-worker\nthe old way x\n" });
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
