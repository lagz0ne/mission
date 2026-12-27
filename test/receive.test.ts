// The receiver (container/receive): what the machine of a container does with a request, on a made-up machine (fill-machine.ts). No ssh here, and
// no podman: those are looked at on a machine.
import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { C, C2, CLEAN, G, G2, IMAGE, LOOK, OTHER, POD, POD2, SECRET, START, ends, line, machine, memory, piece, script, sum, until } from "./fill-machine";

const PAIR = [C, G, START, START].join(" ");
afterEach(() => { for (const e of ends.splice(0)) e(); });

test.skipIf(!memory)("a value and a key go in and out by the ids that the look told, and by nothing else than the helper's full path; none of it is kept or told here", () => {
  const m = machine(); expect(m.ask("1 look\n")).toEqual({ code: 0, out: LOOK, err: "" });
  const key = piece(`Bearer ${SECRET}\n`), ok = { code: 0, out: "", err: "" };
  expect(m.ask(`2 put ${C} DB_URL\n` + piece(line))).toEqual(ok); expect(m.ask(`3 key ${G} api.example.com X-Api-Key\n` + key)).toEqual(ok);
  // the piece is passed on as it is: the look at it is the helper's
  expect([m.c(C).get("DB_URL"), m.c(G).get("api.example.com")]).toEqual([SECRET, key]);
  expect(m.ask("4 look\n")).toEqual({ code: 0, out: LOOK + "value DB_URL\nkey api.example.com\n", err: "" });
  const calls = () => m.log().split("\n").filter((l) => l.includes(" exec ")).map((l) => l.replace(/^.* exec -i /, "")); expect(calls().filter((l) => !l.endsWith(" names"))).toEqual([`${C} ${CLEAN} /usr/local/bin/mission-values put DB_URL`, `${G} ${CLEAN} /usr/local/bin/mission-gate put-key api.example.com X-Api-Key`]);
  expect(m.ask(`5 take ${C} DB_URL\n`)).toEqual(ok); expect(m.ask(`6 take-key ${G} api.example.com\n`)).toEqual(ok); expect(m.ask("7 look\n").out).toBe(LOOK);
  // its programs have no dumps, also when its caller's may, and no swap; its folder is the user's own and has no more than numbers and ids
  const loud = spawnSync("bash", ["-c", 'ulimit -S -c "$(ulimit -H -c)"; ulimit -c; exec bash "$@"', "x", m.file, "one"], { encoding: "utf8", input: "8 look\n", env: m.env }); expect([loud.status, loud.stdout.split("\n").slice(1).join("\n")]).toEqual([0, LOOK]); expect(loud.stdout.split("\n")[0]).not.toBe("0");
  expect(m.log().split("\n").filter((l) => l.startsWith("scope ")).slice(0, 2)).toEqual(["true", `${Bun.which("bash")} ${m.file} one no-swap`].map((x) => "scope --user --scope -q -p MemorySwapMax=0 " + x));
  expect([...new Set(m.log().match(/^dumps \S+ no-swap \S+/gm))]).toEqual(["dumps 0 no-swap 1"]); expect([m.state("last"), m.state("pair"), m.state("open"), statSync(m.at).mode & 0o777]).toEqual(["8", PAIR, null, 0o700]);
  expect(readdirSync(m.at).sort()).toEqual(["last", "lock", "pair"]); for (const s of [SECRET, sum(line), sum(`Bearer ${SECRET}\n`)]) expect(m.log().includes(s)).toBe(false);
}, 60_000);

test("what is no request is refused before the engine is asked, and its number does not count", () => {
  const m = machine(), p = piece(line); m.ask("1 look\n"); const calls = m.log().split("podman").length;
  for (const t of ["", "look\n", "2\n", "2 look", "02 look\n", "0 look\n", "-2 look\n", "2 look x\n", " 2 look\n", "2  look\n", "2 look \n", "2\tlook\n", "2 look\r\n", "9999999999999999 look\n", "2 up\n", "2 LOOK\n", `2 put one DB_URL\n${p}`, `2 put ${C}\n${p}`, `2 put ${C} db\n${p}`, `2 put ${C} A=B\n${p}`, `2 put ${C} DB_URL x\n${p}`, `2 put ${C} ../x\n${p}`, `2 put ${C.slice(1)} DB_URL\n${p}`, `2 put ${C} ${"A".repeat(256)}\n${p}`, `2 key ${G} api.example.com\n${p}`, `2 key ${G} api.example.com X Y\n${p}`, `2 key ${G} api X-Key\n${p}`, `2 key ${G} -a.example.com X-Key\n${p}`, `2 key ${G} *.example.com X-Key\n${p}`, `2 take ${C} $(id)\n`, `2 take-key ${G} a;b.example.com\n`, "2 look" + " ".repeat(2000) + "\n"]) {
    const r = m.ask(t); expect([t.slice(0, 90), r.code, r.out, m.state("last")]).toEqual([t.slice(0, 90), 2, "", "1"]);
  }
  expect(m.log().split("podman").length).toBe(calls);
  // the key's line names the container; the one that calls cannot start a command
  for (const args of [[], ["../one"], ["a b"], [""]]) expect([args, m.ask("2 look\n", args).code]).toEqual([args, 2]);
  expect(m.ask("2 look\n", ["one"], { SSH_ORIGINAL_COMMAND: "bash -i" })).toEqual({ code: 2, out: "", err: "mission-receive: stop: this key starts no command\n" }); expect(m.ask("2 look\n", ["two"]).err).toContain("there is no two");
  m.put("no-scope", ""); expect(m.ask("2 look\n")).toEqual({ code: 2, out: "", err: expect.stringContaining("out of swap") }); expect(m.state("last")).toBe("1");
}, 120_000);

test.skipIf(!memory)("a number that is not higher than the last is refused, also when that one did nothing", () => {
  const m = machine(); expect(m.ask("10 look\n").code).toBe(0); const p = piece(line);
  for (const n of [1, 9, 10]) expect([n, m.ask(`${n} put ${C} DB_URL\n${p}`), m.c(C).values()]).toEqual([n, { code: 2, out: "", err: "mission-receive: stop: the number is not higher than the last one\n" }, []]);
  expect(m.ask(`12 put ${C2} DB_URL\n${p}`).code).toBe(2); expect(m.ask(`12 put ${C} DB_URL\n${p}`).code).toBe(2); expect(m.ask(`13 put ${C} DB_URL\n${p}`).code).toBe(0); expect(m.state("last")).toBe("13");
  writeFileSync(join(m.at, "last"), "x\n"); expect(m.ask("14 look\n")).toEqual({ code: 2, out: "", err: expect.stringContaining("does not read") });
});

test.skipIf(!memory)("a piece that is cut or is of another name is refused by the helper: exit 2, and the old value stays", () => {
  const m = machine(), p = piece(line); m.ask("1 look\n"); m.ask(`2 put ${C} DB_URL\n${piece("DB_URL=old\n")}`); let n = 2;
  for (const t of ["", p.slice(0, 5), p.slice(0, 70), p.slice(0, -1), p + "x", piece("OTHER=x\n"), line]) { const r = m.ask(`${++n} put ${C} DB_URL\n${t}`); expect([r.code, r.err.includes("nothing is taken"), m.c(C).get("DB_URL"), m.state("open")]).toEqual([2, true, "old", null]); expect(r.err).not.toContain(SECRET.slice(0, 8)); }
  // a last step that was cut can have been done
  const v = join(m.d, "c", C, "bin/mission-values"), was = readFileSync(v, "utf8"); writeFileSync(v, was.replace('mv -T "$new" "$f" ||', 'mv -T "$new" "$f"; false ||')); expect(m.ask(`${++n} put ${C} DB_URL\n${p}`)).toEqual({ code: 3, out: "", err: "nothing says whether DB_URL changed: look at the names\nmission-receive: nothing says how it ended: look\n" }); expect(m.c(C).get("DB_URL")).toBe(SECRET);
  // the gate's no can come after it has changed something
  script(join(m.d, "c", G, "bin/mission-gate"), "echo 'not taken' >&2; exit 2\n"); expect(m.ask(`${++n} key ${G} api.example.com X-Key\n${p}`)).toEqual({ code: 3, out: "", err: "not taken\nmission-receive: nothing says how it ended: look\n" });
}, 60_000);

/** a put whose receiver and whose podman are killed while the helper has its whole piece */
async function left(m: ReturnType<typeof machine>) {
  m.ask("1 look\n"); m.c(C).slow(); const p = spawn("bash", [m.file, "one"], { env: m.env, stdio: ["pipe", "ignore", "ignore"], detached: true }), gone = new Promise((done) => p.on("exit", done)); p.stdin.end(`2 put ${C} DB_URL\n${piece(line)}`);
  await until(() => m.has("whole")); process.kill(-p.pid!, "SIGKILL"); spawnSync("pkill", ["-KILL", "-f", "--", m.d + "/bin/podman"]); await gone; expect(m.c(C).values()).toEqual([]);
}
const ask = (m: ReturnType<typeof machine>, input: string) => { const p = spawn("bash", [m.file, "one"], { env: m.env, stdio: ["pipe", "ignore", "pipe"] }); let err = ""; p.stderr.on("data", (x) => { err += x; }); p.stdin.end(input); return new Promise<{ code: number | null; err: string }>((done) => p.on("close", (code) => done({ code, err }))); };
test.skipIf(!memory || !Bun.which("pgrep"))("a late write does not come after a take-away: the take waits for the helper that a killed receiver left", async () => {
  const m = machine(); await left(m); expect(m.state("open")).toBe(C); const take = ask(m, `3 take ${C} DB_URL\n`); await Bun.sleep(1000); m.put("go", ""); expect(await take).toEqual({ code: 0, err: "" }); expect([m.c(C).values(), m.state("open")]).toEqual([[], null]);
  // without that wait the value is there at the end: this test sees it
  const bad = machine((t) => { const u = t.replace('if [ -e "$at/open" ]', "if false"); expect(u).not.toBe(t); return u; }); await left(bad); expect((await ask(bad, `3 take ${C} DB_URL\n`)).code).toBe(0); bad.put("go", ""); await until(() => bad.c(C).values().includes("DB_URL")); expect(bad.c(C).get("DB_URL")).toBe(SECRET);
}, 60_000);

test.skipIf(!memory || !Bun.which("pkill"))("nor when podman had not started the helper yet: the take waits for that podman", async () => {
  const run = async (fault?: (t: string) => string) => {
    const m = machine(fault); m.ask("1 look\n"); m.put("late", ""); const p = spawn("bash", [m.file, "one"], { env: m.env, stdio: ["pipe", "ignore", "ignore"] }), gone = new Promise((done) => p.on("exit", done)); p.stdin.end(`2 put ${C} DB_URL\n${piece(line)}`);
    await until(() => m.has("begun")); spawnSync("pkill", ["-KILL", "-f", "--", m.file]); await gone; let ended = false; const take = ask(m, `3 take ${C} DB_URL\n`).then((r) => { ended = true; return r; });
    await Bun.sleep(1000); const early = ended; m.put("go", ""); expect(await take).toEqual({ code: 0, err: "" }); return { m, early };
  };
  const { m, early } = await run(); expect([early, m.c(C).values(), m.state("open")]).toEqual([false, [], null]);
  // without the lock the take ends first and the value comes after it: this test sees it
  const bad = await run((t) => { const u = t.replace('"$@" 3<&-; }', '"$@" 3<&- 9>&-; }'); expect(u).not.toBe(t); return u; }); expect(bad.early).toBe(true); await until(() => bad.m.c(C).values().includes("DB_URL")); expect(bad.m.c(C).get("DB_URL")).toBe(SECRET);
}, 60_000);

test.skipIf(!memory || !Bun.which("pgrep"))("a helper that does not end: the next request is refused; one whose container is gone holds nothing", async () => {
  const m = machine((t) => t.replace("-lt 30 ]", "-lt 1 ]")); await left(m); expect(await ask(m, `3 take ${C} DB_URL\n`)).toEqual({ code: 2, err: "mission-receive: stop: a helper of an earlier request still runs\n" }); expect(m.state("open")).toBe(C);
  m.c(C).gone(); m.c(G).gone(); m.make(C2, G2, POD2); expect((await ask(m, "4 look\n")).code).toBe(0); expect([m.state("open"), m.state("pair")]).toEqual([null, PAIR.replace(C, C2).replace(G, G2)]);
}, 60_000);

test.skipIf(!memory)("two at once: the second waits until the first has ended", async () => {
  const m = machine(); m.ask("1 look\n"); m.c(C).slow(); const one = ask(m, `2 put ${C} DB_URL\n${piece(line)}`); await until(() => m.has("whole")); let ended = false; const two = ask(m, `3 take ${C} DB_URL\n`).then((r) => { ended = true; return r; });
  await Bun.sleep(700); expect([ended, m.state("last")]).toEqual([false, "2"]); m.put("go", ""); expect([await one, await two, m.c(C).values()]).toEqual([{ code: 0, err: "" }, { code: 0, err: "" }, []]);
}, 60_000);

test.skipIf(!memory)("another container of the same name and the same image after the look: refused, and it holds nothing", () => {
  const m = machine(); m.ask("1 look\n"); m.c(C).gone(); m.c(G).gone(); m.make(C2, G2, POD2);
  expect(m.ask(`2 put ${C} DB_URL\n${piece(line)}`)).toEqual({ code: 2, out: "", err: "mission-receive: stop: it is gone since the look, or started again: look again\n" });
  // a look that is refused changes nothing
  const v = join(m.d, "c", C2, "bin/mission-values"), was = readFileSync(v, "utf8"); script(v, "exit 1\n"); expect(m.ask("3 look\n")).toEqual({ code: 2, out: "", err: "mission-receive: stop: one does not say which values it has\n" }); expect(m.state("pair")).toBe(PAIR); script(v, "echo no-name\n"); expect(m.ask("4 look\n")).toEqual({ code: 2, out: "", err: "mission-receive: stop: one says a name that is none\n" }); expect(m.state("pair")).toBe(PAIR); writeFileSync(v, was);
  // its id is not taken before a look has found it, and the old one not after
  for (const [n, id] of [[5, C2], [6, G2], [7, G]] as const) expect(m.ask(`${n} put ${id} DB_URL\n${piece(line)}`).err).toContain("not what the last look found"); expect([m.c(C2).values(), m.c(G2).values()]).toEqual([[], []]);
  expect(m.ask("8 look\n").out).toContain("container " + C2); expect(m.ask(`9 put ${C} DB_URL\n${piece(line)}`).code).toBe(2); expect(m.ask(`10 put ${C2} DB_URL\n${piece(line)}`).code).toBe(0); expect(m.c(C2).values()).toEqual(["DB_URL"]);
}, 60_000);

test.skipIf(!memory)("the same container, started again after the look: its memory is another one, and nothing goes there before a new look", () => {
  const m = machine(), no = { code: 2, out: "", err: "mission-receive: stop: it is gone since the look, or started again: look again\n" }; m.ask("1 look\n"); m.c(C).restart(); expect(m.ask(`2 put ${C} DB_URL\n${piece(line)}`)).toEqual(no); expect(m.ask(`3 key ${G} api.example.com X-Key\n${piece(line)}`).code).toBe(0); m.c(G).restart(); expect(m.ask(`4 take-key ${G} api.example.com\n`)).toEqual(no);
  expect(m.ask("5 look\n").out).toBe(LOOK.replaceAll(START, String(BigInt(START) + 7n))); expect(m.ask(`6 put ${C} DB_URL\n${piece(line)}`).code).toBe(0); expect(m.c(C).values()).toEqual(["DB_URL"]);
  // to take away what is not there is done
  expect([m.ask(`7 take ${C} OTHER\n`), m.ask(`8 take ${C} DB_URL\n`), m.ask(`9 take ${C} DB_URL\n`)].map((r) => r.code)).toEqual([0, 0, 0]);
}, 60_000);

test("the look takes only the two that run in the one pod of container/run, with their folders in memory", () => {
  const m = machine(), bad = (why: string, change: () => void, back: () => void) => { change(); const r = m.ask(`${++n} look\n`); expect([why, r.code, r.out, r.err.includes(why), m.state("pair")]).toEqual([why, 2, "", true, null]); back(); }; let n = 0;
  for (const x of [C, G]) for (const [f, t, was, why] of [["runs", "false", "true", "does not run"], ["tmpfs", "", "rw", "not in memory"], ["pod", POD2, POD, "not in the one pod"], ["pod", "", POD, "does not say what"], ["image", "latest", IMAGE, "does not say what"], ["started", "-62135596800000000000", START, "does not say when"], ["started", "", START, "does not say when"]] as const) bad(why, () => m.c(x).set(f, t + "\n"), () => m.c(x).set(f, was + "\n"));
  bad("not in the one pod", () => m.put("pods/" + POD, POD + " other\n"), () => m.put("pods/" + POD, POD + " one\n")); for (const x of [C, G]) bad("there is no one", () => renameSync(join(m.d, "c", x), join(m.d, "away")), () => renameSync(join(m.d, "away"), join(m.d, "c", x)));
  expect(m.ask("50 look\n").code).toBe(0); m.c(G).set("image", OTHER + "\n"); expect(m.ask("51 look\n").out).toContain(`gate ${G} sha256:${OTHER} ${START}\n`);
  m.put("mute", ""); expect(m.ask("52 look\n").out).toEndWith("keys no-answer\n");
}, 60_000);

test("the look tells what can bring a value to a disk of this machine", () => {
  const m = machine(); let n = 0; const disk = () => { const r = m.ask(`${++n} look\n`); expect(r.code).toBe(0); return r.out.split("\n").filter((l) => l.startsWith("disk ")).map((l) => l.slice(5)); }; expect(disk()).toEqual([]);
  const head = "Filename Type Size Used Priority\n"; m.put("swaps", head + "/dev/sda4 partition 1 1 -2\n/dev/sdb4 partition 1 1 -3\n"); expect(disk()).toEqual(["swap"]); m.put("swaps", head + "/dev/dm-0 partition 1 1 -2\n"); expect(disk()).toEqual(["swap"]);
  m.put("crypttab", "swap0 /dev/sda4 /etc/a-key swap\n"); expect(disk()).toEqual(["swap"]); m.put("crypttab", "# x\nswap0 /dev/sda4 /dev/urandom swap\n"); expect(disk()).toEqual([]); m.put("swaps", head + "/dev/dm-0 partition 1 1 -2\n/swapfile file 1 1 -3\n"); expect(disk()).toEqual(["swap"]); m.put("swaps", head);
  const systemd = "|/usr/lib/systemd/systemd-coredump %P %u\n"; for (const [core, conf, is] of [["core\n", "", ["dumps"]], ["|/usr/bin/other %P\n", "Storage=none\n", ["dumps"]], [systemd, "#Storage=none\n", ["dumps"]], [systemd, "Storage=none\n[Coredump]\nStorage=external\n", ["dumps"]], [systemd, "[Coredump]\nStorage=none\n\n# a drop-in\n[Coredump]\n\t Storage = external\n", ["dumps"]], [systemd, "Storage=external\n Storage = none\n", []], [systemd, "Storage=external\nStorage=none\n", []]] as const) { m.put("core", core); m.put("coredump", conf); expect([core, conf, disk()]).toEqual([core, conf, [...is]]); }
  m.put("crash", "1\n"); expect(disk()).toEqual(["crash-kernel"]); rmSync(join(m.d, "crash")); expect(disk()).toEqual([]);
}, 60_000);
