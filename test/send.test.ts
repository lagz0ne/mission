// The sender (container/send): what goes to a machine and what the table, the record and the look keep back. The machine is the made-up one of
// fill-machine.ts with the real receiver on it; between them is a made-up ssh. The folder, the names and the values are made up.
import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { C, C2, DIR, G, G2, IMAGE, MACHINE, OTHER, POD2, SECRET, START, ends, machine, memory, script, sum, until } from "./fill-machine";

afterEach(() => { for (const e of ends.splice(0)) e(); });
const KEY = "Bearer Kp4sT8wV2nQx6Lz", ROW = `container vibea2 one sha256:${IMAGE} demo`, VALUE = "value demo DB_URL test demo/env#DB_URL", API = "key demo api.example.com dev demo/api-key X-Api-Key", BOTH = ["value DB_URL", "key api.example.com"];

/** home's side of a fill beside the made-up machine. fault: a change in the sender's text, planted */
function home(fault: (text: string) => string = (t) => t) {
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
    ask: (what: string, names: string[] = BOTH) => { const r = raw(words(what, names)); return [r.code, r.out.split("\n").filter(Boolean), r.err] as const; },
    /** the requests that reached the machine since the last call, without number and id */
    asks: (() => { let n = 0; return () => { const all = readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("asks ")).map((l) => l.slice(5).replace(/ [0-9a-f]{64}/, "")), out = all.slice(n); n = all.length; return out; }; })(),
    /** what the record says, without number and time */
    record: () => (existsSync(join(place, "record")) ? readFileSync(join(place, "record"), "utf8").trim().split("\n").map((l) => l.split(" ").slice(2).join(" ")) : []) };
}
const line = (kind: string, name: string, state: string, [c, g] = [C, G]) => `demo ${MACHINE} ${c} ${START} ${g} ${START} sha256:${IMAGE} ${kind} ${name} ${state}`;
const THERE = ["key api.example.com there", "value DB_URL there"], GO = ["key api.example.com would go", "value DB_URL would go"];

test.skipIf(!memory)("a fill sends what list and table allow, whole, and writes it down before and after; no value and no sum is told, logged, recorded or in an environment", () => {
  const h = home(); expect(h.ask("check")).toEqual([1, GO, ""]); expect([h.asks(), h.record()]).toEqual([["look"], []]);
  expect(h.ask("fill")).toEqual([0, THERE, ""]); expect(h.asks().sort()).toEqual(["key api.example.com X-Api-Key", "look", "put DB_URL"]);
  expect(h.m.c(C).get("DB_URL")).toBe(SECRET); expect(h.m.c(G).get("api.example.com")).toBe(`${KEY.length + 1} ${sum(KEY + "\n")}\n${KEY}\n`);
  const r = h.record(); for (const [k, n] of [["value", "DB_URL"], ["key", "api.example.com"]] as const) expect(r.filter((l) => l.includes(` ${k} `))).toEqual([line(k, n, "may-be-there"), line(k, n, "there")]);
  expect(h.ask("check")).toEqual([0, THERE, ""]); expect(h.asks()).toEqual(["look"]); expect(h.record()).toEqual(r);
  // the numbers go up, and are the ones of the clock
  const n = h.read("place/record").split("\n").filter(Boolean).map((l) => Number(l.split(" ")[0])); expect(n).toEqual([...n].sort((a, b) => a - b)); expect(Math.abs(n[0]! - Date.now())).toBeLessThan(600_000);
  expect(readdirSync(h.place).sort()).toEqual(["folder", "last", "lock", "record", "ssh", "table"]); for (const f of ["record", "last"]) expect(statSync(join(h.place, f)).mode & 0o777).toBe(0o600);
  // no dumps, also when its caller's may
  spawnSync("bash", ["-c", 'ulimit -S -c "$(ulimit -H -c)"; exec bash "$@"', "x", h.file, h.place], { input: h.words("check", BOTH), env: h.env });
  expect([...new Set(h.log().match(/^ssh dumps \S+ no-swap \S+/gm))]).toEqual(["ssh dumps 0 no-swap 1"]);
  // also when its caller has these names in its environment, and a trace on
  const loud = h.raw(h.words("fill", BOTH), undefined, { text: "x", line: "x", rest: "x", sum: "x", l: "x", SHELLOPTS: "xtrace" }); expect(loud.code).toBe(0);
  for (const s of [SECRET, KEY, sum(`DB_URL=${SECRET}\n`), sum(KEY + "\n")]) for (const [where, t] of [["log", h.log()], ["record", h.read("place/record")], ["machine", h.m.log()], ["trace", loud.err + loud.out]] as const) expect([where, t.includes(s)]).toEqual([where, false]);
}, 60_000);

test.skipIf(!Bun.which("ssh"))("the real ssh takes the options, and they win over the file's", () => {
  const h = home(), place = join(h.d, "a place"); symlinkSync(h.place, place); h.raw(h.words("check", BOTH), [place]); const a = h.log().match(/^ssh dumps \S+ no-swap \S+ (.*) 'vibea2'$/m)![1]!;
  h.put("place/ssh", "Host vibea2\n  HostName 192.0.2.7\n  User box\n  ForwardAgent yes\n  StrictHostKeyChecking no\n  ProxyJump other\n  ControlMaster auto\n  ControlPath /tmp/x\n  LocalForward 1234 localhost:1\n  RequestTTY force\n  UserKnownHostsFile /dev/null\n  IdentityAgent /tmp/agent\n");
  const r = spawnSync("bash", ["-c", `ssh -G ${a} vibea2`], { encoding: "utf8" }), is = r.stdout.split("\n"); expect([r.status, r.stderr]).toEqual([0, ""]);
  for (const l of ["hostname 192.0.2.7", "user box", "batchmode yes", "forwardagent no", "forwardx11 no", "stricthostkeychecking true", "controlmaster false", "requesttty false", "clearallforwardings yes", "identitiesonly yes", "updatehostkeys false", "identityagent none", `userknownhostsfile ${place}/known_hosts`, "globalknownhostsfile /dev/null", `identityfile ${place}/key`]) expect([l, is.includes(l)]).toEqual([l, true]);
  expect(is.filter((l) => /^(proxyjump|proxycommand|controlpath|localforward) (?!none)/.test(l))).toEqual([]);
});

test("a request that is not whole, or none, is refused before the machine is asked", () => {
  const h = home(); for (const t of ["", "check\n", "check demo vibea2\n", "check demo vibea2 1\n", "check demo vibea2 2\nvalue DB_URL\n", "look demo vibea2 0\n", "check demo -oX 0\n", "check ../x vibea2 0\n", "check demo vibea2 01\n", "check demo vibea2 0 x\n", "check demo vibea2 0", "fill demo vibea2 1\nvalue db\n", "fill demo vibea2 1\nkey x\n", "fill demo vibea2 1\nvalue A B\n", "fill demo vibea2 1\nDB_URL\n", "fill demo vibea2 1\nvalue DB_URL", "fill demo vibea2 0\nvalue DB_URL\n", "fill demo vibea2 0\n\n", "fill demo vibea2 0\n\0", "fill demo vibea2 1\nvalue DB_URL\nkey api.example.com\n", "fill demo vibea2 1\nvalue " + "A".repeat(2000) + "\n"]) { const r = h.raw(t); expect([t.slice(0, 60), r.code, r.out]).toEqual([t.slice(0, 60), 2, ""]); }
  // ssh would read these in the path of the place
  for (const x of ["%h", '"', "$x", "\\"]) { const at = join(h.d, "p" + x); symlinkSync(h.place, at); expect([x, h.raw(h.words("check", BOTH), [at])]).toEqual([x, { code: 2, out: "", err: expect.stringContaining("a sign that ssh reads") }]); }
  // an input that is a file ends the same
  writeFileSync(join(h.d, "in"), h.words("check", BOTH)); expect(spawnSync("bash", ["-c", 'exec bash "$0" "$1" <"$2"', h.file, h.place, join(h.d, "in")], { encoding: "utf8", env: h.env }).stdout.split("\n").length).toBe(3); writeFileSync(join(h.d, "log"), "");
  for (const a of [[], ["place"], [h.d + "/none"]]) expect([a, h.raw("check demo vibea2 0\n", a).code]).toEqual([a, 2]); expect(h.log()).not.toContain("ssh ");
}, 60_000);

test("a table that is not there, not readable or not right: nothing goes, nothing is taken away, and the line is told by its number alone", () => {
  const h = home(), id = "sha256:" + IMAGE, no = (rows: string[], n: number | string) => { h.table(...rows); const [code, out, err] = h.ask("fill"); expect([rows, code, out]).toEqual([rows, 2, []]); expect(err).toContain(typeof n === "number" ? `line ${n} of the table` : n); expect(err).not.toContain("hush"); expect(err.split("\n").length).toBe(2); };
  no([ROW, VALUE, VALUE], 3); no(["# hush", "", ROW, API, "key demo api.example.com test demo/hush X-Hush"], 5); no([ROW, ROW], 2); no([ROW, `container vibea2 hush ${id} other`], 2); no([`container vibea2 one ${id} demo hush`], 1); no([`container vibea2 one ${id} demo,hush`], 1); no([`container vibea2 one ${id}`], 1); no(["container vibea2 one hush demo"], 1); no([`container hush${"/"}x one ${id} demo`], 1);
  no([ROW, "value demo hush test demo/env"], 2); no([ROW, "value demo DB_URL"], 2); no([ROW, "value demo DB_URL test demo/env hush"], 2); no([ROW, "key demo api.example.com test demo/hush"], 2); no([ROW, "key demo hush test demo/x X-Key"], 2); no([ROW, "key demo api.example.com test demo/x X-Key: hush"], 2); no([ROW, "valeu demo DB_URL test hush"], 2);
  no([VALUE], "no container for demo on vibea2"); no([`container vibea2 one ${id} other`, VALUE], "no container for demo on vibea2"); no([`container box one ${id} demo`, VALUE], "no container for demo on vibea2");
  rmSync(join(h.place, "table")); expect(h.ask("fill")).toEqual([2, [], expect.stringContaining("nothing is taken away")]); mkdirSync(join(h.place, "table")); expect(h.ask("forget", [])[0]).toBe(2); expect(h.log()).not.toContain("ssh ");
  // rows of another project do not matter, nor a last line with no end
  rmSync(join(h.place, "table"), { recursive: true }); h.put("place/table", `${ROW}\nvalue other hush\nvalue other DB_URL test x\n  ${VALUE}`); expect(h.ask("check", ["value DB_URL"])).toEqual([1, ["value DB_URL would go"], ""]);
}, 60_000);

test.skipIf(!memory)("dev and test go; any other word, or none, never does; a name goes only when it is in both, the list and the table", () => {
  const h = home(); h.put("place/folder/demo/env", ["A", "B", "D", "E", "F", "G"].map((n) => n + "=x" + n).join("\n")); h.table(ROW, ...[["A", "test"], ["B", "dev"], ["D", "production"], ["E", "Test"], ["G", "test"]].map(([n, k]) => `value demo ${n} ${k} demo/env#${n}`), "value demo F demo/env#F", "key demo api.example.com demo/api-key X-Key", `container box two sha256:${IMAGE} demo`);
  expect(h.ask("fill", ["value A", "value B", "value D", "value E", "value F", "value H", "key api.example.com"])).toEqual([1, ["key api.example.com marked production", "value A there", "value B there", "value D marked production", "value E marked production", "value F marked production", "value H not allowed"], ""]);
  expect(h.asks().sort()).toEqual(["look", "put A", "put B"]); expect(h.m.c(C).values()).toEqual(["A", "B"]);
}, 60_000);

test.skipIf(!memory)("a value comes from a plain file in the folder, with no link on the way: the whole file or its one line, as it stands there", () => {
  const h = home(), f = (n: string, t: string) => h.put("place/folder/demo/" + n, t), at = (where: string) => { h.table(ROW, "value demo DB_URL test " + where); const [code, out, err] = h.ask("fill", ["value DB_URL"]); expect(err).toBe(""); const is = code === 0 ? h.m.c(C).get("DB_URL") : out[0]; h.ask("forget", []); return is; }, NONE = "value DB_URL no value at its place";
  f("one", "the whole\n"); f("bare", "no end"); f("odd", `A="1 $(id) ${"`"}id${"`"} \\n"\r\nexport B=2\nC=1\nC=2\nD=\nE=a=b #c\nF=last`); f("two", "a\nb\n"); f("none", ""); f("zero", "a\0b"); f("big", "x".repeat(65537)); f("full", "x".repeat(65536)); writeFileSync(join(h.d, "out"), "DB_URL=out"); symlinkSync("one", join(h.at, "demo/link")); symlinkSync("demo", join(h.at, "way")); symlinkSync(join(h.d, "out"), join(h.at, "away")); mkdirSync(join(h.at, "dir")); f("shut", "x"); chmodSync(join(h.at, "demo/shut"), 0); spawnSync("mkfifo", [join(h.at, "pipe")]);
  for (const [where, is] of [["demo/one", "the whole"], ["demo/bare", "no end"], ["demo/odd#A", '"1 $(id) `id` \\n"\r'], ["demo/odd#E", "a=b #c"], ["demo/odd#F", "last"], ["demo/full", "x".repeat(65536)]] as const) expect([where, at(where)]).toEqual([where, is]);
  for (const where of ["demo/odd#B", "demo/odd#C", "demo/odd#D", "demo/odd#", "demo/odd#.", "demo/odd#A#A", "demo/two", "demo/none", "demo/zero", "demo/zero#a", "demo/big", "demo/link", "way/one", "away", "away#DB_URL", "dir", "dir/", "pipe", "demo/shut", "demo/no", "../../out", "../folder/demo/one", "demo/../demo/one", join(h.d, "out"), "demo/*"]) expect([where, at(where)]).toEqual([where, NONE]);
  // the folder can be a link: the human's word where it is
  symlinkSync(h.at, join(h.d, "real")); spawnSync("mv", [h.at, join(h.d, "elsewhere")]); expect(at("demo/one")).toBe(NONE); symlinkSync(join(h.d, "elsewhere"), h.at); expect(at("demo/one")).toBe("the whole");
}, 240_000);

test.skipIf(!memory)("list and table end access: the next fill takes away what one of them has no more, and nothing before it does; forget takes all, and a check then says what would come back", () => {
  const h = home(); h.ask("fill"); h.asks(); h.table(ROW, VALUE); expect(h.ask("check")).toEqual([1, ["key api.example.com not allowed", "value DB_URL there"], ""]); expect([h.asks(), h.m.c(G).values()]).toEqual([["look"], ["api.example.com"]]);
  expect(h.ask("fill")).toEqual([1, ["key api.example.com not allowed", "value DB_URL there"], ""]); expect(h.asks()).toEqual(["look", "take-key api.example.com", "put DB_URL"]); expect(h.m.c(G).values()).toEqual([]); expect(h.record()).toContain(line("key", "api.example.com", "gone"));
  h.table(ROW, VALUE, API); h.ask("fill"); expect(h.ask("check", ["value DB_URL"])).toEqual([1, ["key api.example.com not allowed", "value DB_URL there"], ""]); expect(h.ask("fill", ["value DB_URL"])).toEqual([0, ["key api.example.com not allowed", "value DB_URL there"], ""]);
  // a mark that is changed takes it away too; an empty list takes away all
  h.table(ROW, VALUE.replace("test", "production"), API); expect(h.ask("fill")).toEqual([1, ["key api.example.com there", "value DB_URL marked production"], ""]); expect(h.m.c(C).values()).toEqual([]);
  h.table(ROW, VALUE, API); h.ask("fill"); expect(h.ask("fill", [])[0]).toBe(0); expect([h.m.c(C).values(), h.m.c(G).values()]).toEqual([[], []]);
  h.ask("fill"); h.asks(); expect(h.ask("forget", [])).toEqual([0, GO, ""]); expect(h.asks().sort()).toEqual(["look", "take DB_URL", "take-key api.example.com"]); expect([h.m.c(C).values(), h.m.c(G).values()]).toEqual([[], []]); expect(h.ask("forget", [])).toEqual([0, [], ""]); expect(h.ask("check")).toEqual([1, GO, ""]);
}, 120_000);

test.skipIf(!memory)("a name that is there and not in the record is not Mission's: never written over, never taken away, and a fill that wants it sends nothing", () => {
  const h = home(), own = (n: string) => writeFileSync(join(h.m.c(C).at, n), "theirs"); own("DB_URL"); own("MINE");
  const is = ["key api.example.com would go", "value DB_URL not Mission's", "value MINE not Mission's"]; for (const what of ["check", "fill"]) expect([what, h.ask(what)]).toEqual([what, [1, is, "mission-send: nothing is sent: value DB_URL is there and is not Mission's\n"]]);
  expect(h.ask("forget", [])[0]).toBe(0); expect(h.asks()).toEqual(["look", "look", "look"]); expect([h.m.c(C).get("DB_URL"), h.m.c(C).get("MINE"), h.record()]).toEqual(["theirs", "theirs", []]);
  // one that nobody asked for is told and is in nobody's way
  rmSync(join(h.m.c(C).at, "DB_URL")); expect(h.ask("fill")).toEqual([0, [...THERE, "value MINE not Mission's"], ""]); expect(h.m.c(C).get("MINE")).toBe("theirs");
}, 60_000);

test.skipIf(!memory)("a cut leaves \"may be there\", which is not \"there\"; the next fill sends again, and a take-away is not said before it is so", () => {
  for (const how of ["before", "after"]) {
    const h = home(); h.put("cut", "put " + how); const lost = "mission-send: vibea2 does not answer any more\n"; expect([how, h.ask("fill", ["value DB_URL"])]).toEqual([how, [1, ["value DB_URL may be there"], lost]]); expect(h.record()).toEqual([line("value", "DB_URL", "may-be-there")]);
    h.put("cut", ""); expect(h.ask("check", ["value DB_URL"])).toEqual([1, ["value DB_URL may be there"], ""]); expect(h.ask("fill", ["value DB_URL"])).toEqual([0, ["value DB_URL there"], ""]);
    h.put("cut", "take " + how); expect(h.ask("forget", [])).toEqual([1, ["value DB_URL may be there"], lost]); h.put("cut", ""); expect(h.ask("forget", [])[0]).toBe(0); expect(h.m.c(C).values()).toEqual([]);
  }
  // a key that the gate holds and does not use yet: the look has no such name. It is told until a take of it is done, and none is left for a later reload
  for (const [what, names] of [["fill", []], ["forget", []]] as const) {
    const g = home(); g.put("cut", "key after"); g.ask("fill", ["key api.example.com"]); g.put("cut", ""); g.m.c(G).hide("api.example.com"); expect(g.ask("check", [])).toEqual([1, ["key api.example.com may be there"], ""]); g.put("cut", "take-key before"); expect(g.ask(what, [...names])[0]).toBe(1); g.put("cut", ""); g.asks();
    expect(g.ask(what, [...names])).toEqual([0, ["key api.example.com " + (what === "fill" ? "not allowed" : "would go")], ""]); expect([g.asks(), g.m.c(G).hidden()]).toEqual([["look", "take-key api.example.com"], []]); expect(g.ask("check", [])).toEqual([0, [], ""]);
  }
  // no: the one before stays, and is known
  const h = home(); h.ask("fill", ["value DB_URL"]); const bad = join(h.m.d, "c", C, "bin/mission-values"), was = readFileSync(bad, "utf8"); script(bad, was.replace("#!/bin/bash\n", "").replace("case $what in\n", "[ $what != put ] || stop full\ncase $what in\n")); expect(h.ask("fill", ["value DB_URL"])).toEqual([1, ["value DB_URL pending"], "stop: full\n"]); expect(h.ask("check", ["value DB_URL"])).toEqual([0, ["value DB_URL there"], ""]);
}, 120_000);

test.skipIf(!memory)("a new container has another id: what the record says of the old one counts no more. Another image is refused until the human's row has it", () => {
  const h = home(); h.ask("fill"); h.m.c(C).gone(); h.m.c(G).gone(); h.m.make(C2, G2, POD2); expect(h.ask("check")).toEqual([1, GO, ""]);
  const theirs = join(h.m.c(C2).at, "DB_URL"); writeFileSync(theirs, "theirs"); expect(h.ask("check", ["value DB_URL"])[1]).toEqual(["value DB_URL not Mission's"]); rmSync(theirs); expect(h.ask("fill")).toEqual([0, THERE, ""]); expect(h.record()).toContain(line("value", "DB_URL", "there", [C2, G2]));
  for (const x of [G2, C2]) { h.m.c(x).set("image", OTHER + "\n"); h.asks(); for (const what of ["check", "fill"]) { const [code, out, err] = h.ask(what); expect([code, out, err.includes("sha256:" + IMAGE), err.includes("sha256:" + OTHER), err.split("\n").length]).toEqual([2, [], true, true, 2]); } expect(h.asks()).toEqual(["look", "look"]); }
  expect(h.ask("forget", [])[0]).toBe(0); expect([h.m.c(C2).values(), h.m.c(G2).values()]).toEqual([[], []]);
}, 60_000);

test.skipIf(!memory)("the same container started again has an empty memory: what the record had counts no more, and a name put there by hand is not Mission's", () => {
  const h = home(); h.ask("fill"); h.m.c(C).restart(); expect(h.ask("check")).toEqual([1, ["key api.example.com there", "value DB_URL would go"], ""]); const at = join(h.m.c(C).at, "DB_URL"); writeFileSync(at, "theirs");
  expect(h.ask("check")[1]).toEqual(["key api.example.com there", "value DB_URL not Mission's"]); expect(h.ask("fill")[0]).toBe(1); expect(h.ask("forget", [])).toEqual([0, ["key api.example.com would go", "value DB_URL not Mission's"], ""]); expect(readFileSync(at, "utf8")).toBe("theirs");
  h.ask("fill", ["key api.example.com"]); h.m.c(G).restart(); expect(h.ask("check", ["key api.example.com"])[1]).toContain("key api.example.com would go");
}, 60_000);

test.skipIf(!memory)("a key for ssh that leads to another container than the row's: nothing goes and nothing is taken away", () => {
  const h = home(); h.ask("fill"); h.asks(); h.table(ROW.replace(" one ", " two "), VALUE, API); for (const what of ["check", "fill", "forget"]) expect(h.ask(what)).toEqual([2, [], "mission-send: stop: the key for vibea2 leads to one: the table has two\n"]); expect([h.asks(), h.m.c(C).values()]).toEqual([["look", "look", "look"], ["DB_URL"]]);
}, 60_000);

test.skipIf(!memory)("a fill that did not send a name is not done, also when an older one is there, and says so; a check says what is there", () => {
  const h = home(), older = (n: string) => `mission-send: not sent now, the older one is still there: ${n}\n`; h.ask("fill"); h.put("place/folder/demo/env", "OTHER=1\n"); expect(h.ask("fill")).toEqual([1, THERE, older("value DB_URL")]); expect(h.ask("check")).toEqual([0, THERE, ""]);
  h.put("core", "core\n"); const [code, out, err] = h.ask("fill"); expect([code, out, err.split("\n")[0], err.split("\n")[1] + "\n"]).toEqual([1, THERE, expect.stringContaining("could reach a disk"), older("key api.example.com, value DB_URL")]); expect(h.m.c(C).get("DB_URL")).toBe(SECRET);
}, 60_000);

test.skipIf(!memory)("the sender is killed before or after the first, a middle or the last request: what is there is known or \"may be there\", and the next fill or forget ends it", () => {
  const names = ["value A", "value B", "value D"], at = (n: number, when: "before" | "after") => home((t) => { const [a, b] = when === "before" ? ['request "$@" || c=$?\n', `[ $((++asks)) != ${n} ] || kill -KILL $$; request "$@" || c=$?\n`] : ['request "$@" || c=$?\n', `request "$@" || c=$?; [ $((++asks)) != ${n} ] || kill -KILL $$\n`]; expect(t.split("note $k may-be-there; " + a).length).toBe(2); return t.replace("note $k may-be-there; " + a, () => "note $k may-be-there; " + b).replace("\ncid= ", "\nasks=0 cid= "); });
  for (const n of [1, 2, 3]) for (const when of ["before", "after"] as const) for (const then of ["fill", "forget"]) {
    const h = at(n, when), why = [n, when, then]; h.put("place/folder/demo/env", "A=1\nB=2\nD=3\n"); h.table(ROW, ...["A", "B", "D"].map((x) => `value demo ${x} test demo/env#${x}`)); const [code, out] = h.ask("fill", names); expect([why, code, out]).toEqual([why, null, []]); expect([why, h.m.c(C).values().length]).toEqual([why, when === "before" ? n - 1 : n]);
    writeFileSync(h.file, readFileSync(h.file, "utf8").replace(/kill -KILL \$\$/g, ":")); const [, now] = h.ask("check", names); expect([why, now.filter((l) => l.endsWith(" there")).length, now.filter((l) => l.endsWith("may be there")).length, now.filter((l) => l.endsWith("would go")).length]).toEqual([why, n, 1, 3 - n]);
    const [end] = h.ask(then, then === "fill" ? names : []); expect([why, end, h.m.c(C).values()]).toEqual([why, 0, then === "fill" ? ["A", "B", "D"] : []]);
  }
}, 240_000);

test.skipIf(!memory)("no answer is no yes: of the machine, or of the gate", () => {
  const h = home(), wait = ["key api.example.com pending", "value DB_URL pending"], no = "no route\nmission-send: vibea2 does not answer, or not as it should\n"; h.ask("fill"); h.put("down", ""); for (const what of ["check", "fill"]) expect(h.ask(what)).toEqual([1, wait, no]); expect(h.ask("forget", [])).toEqual([1, [], no]); rmSync(join(h.d, "down"));
  h.m.put("mute", ""); h.asks(); for (const what of ["check", "fill"]) expect(h.ask(what)).toEqual([1, ["key api.example.com pending", "value DB_URL there"], ""]); expect(h.asks()).toEqual(["look", "look", "put DB_URL"]); expect(h.ask("forget", [])).toEqual([1, ["key api.example.com pending", "value DB_URL would go"], ""]);
  rmSync(join(h.m.d, "mute")); expect(h.ask("forget", [])[0]).toBe(0); expect(h.m.c(G).values()).toEqual([]);
  // an answer that is none
  const bad = home(); writeFileSync(bad.m.file, "echo machine x; exit 0\n"); expect(bad.ask("check")).toEqual([1, wait, "mission-send: vibea2 does not answer, or not as it should\n"]);
}, 60_000);

test.skipIf(!memory)("where a value could reach a disk, here or there, none goes; what has to go away still does; the human's word disk-ok lets test values go", () => {
  const h = home(), swap = "Filename Type Size Used Priority\n/dev/sda4 partition 1 1 -2\n", none = swap.split("\n")[0] + "\n"; h.ask("fill", ["value DB_URL"]); h.asks();
  h.m.put("swaps", swap); h.m.put("crash", "1\n"); expect(h.ask("fill", ["key api.example.com"])).toEqual([1, ["key api.example.com would go", "value DB_URL not allowed"], "mission-send: nothing is sent: a value could reach a disk. Open here: nothing; on vibea2: swap crash-kernel\n"]); expect([h.asks(), h.m.c(C).values()]).toEqual([["look", "take DB_URL"], []]);
  h.m.put("swaps", none); h.m.put("crash", "0\n"); h.put("swaps", swap); h.put("core", "core\n"); for (const what of ["check", "fill"]) expect(h.ask(what)).toEqual([1, GO, "mission-send: nothing is sent: a value could reach a disk. Open here: swap dumps; on vibea2: nothing\n"]); expect(h.asks()).toEqual(["look", "look"]);
  h.table(ROW + " disk-ok", VALUE, API); expect(h.ask("fill")).toEqual([0, THERE, ""]);
  // both sides look at the same things in the same way
  const text = (f: string) => readFileSync(join(DIR, f), "utf8").match(/\ndisk\(\) \{\n[^]*?\n\}\n/)![0]; expect(text("send")).toBe(text("receive"));
}, 60_000);

test.skipIf(!memory)("the number goes up also when its file was lost; one that does not read, a record that cannot be written, or no way to stay out of swap: nothing goes", () => {
  const h = home(); h.put("place/last", "900000000000000\n"); expect(h.ask("check")[0]).toBe(1); expect(h.read("place/last")).toBe("900000000000001\n");
  const g = home(); g.ask("fill"); rmSync(join(g.place, "last")); expect(g.ask("fill")).toEqual([0, THERE, ""]); g.asks();
  g.put("place/last", "x\n"); expect(g.ask("fill")).toEqual([2, [], expect.stringContaining("does not read")]); rmSync(join(g.place, "last")); expect(g.asks()).toEqual([]);
  const kept = g.read("place/record"); appendFileSync(join(g.place, "record"), "123 cut"); expect(g.ask("check")).toEqual([0, THERE, ""]); expect(g.read("place/record")).toBe(kept + "123 cut\n"); g.asks();
  // a last line that was cut in its state leaves the state before it: there, gone, and none
  const cut = (n: string, s: string) => appendFileSync(join(g.place, "record"), "1 T " + line("value", n, s)); cut("DB_URL", "g"); expect(g.ask("check")).toEqual([0, THERE, ""]); g.ask("forget", []); writeFileSync(join(g.m.c(C).at, "DB_URL"), "theirs"); for (const s of ["g", "th", "may", "there x", ""]) { cut("DB_URL", s); expect([s, g.ask("check", ["value DB_URL"])[1]]).toEqual([s, ["value DB_URL not Mission's"]]); } rmSync(join(g.m.c(C).at, "DB_URL")); g.ask("fill"); g.asks();
  chmodSync(join(g.place, "record"), 0o400); expect(g.ask("fill")).toEqual([2, [], expect.stringContaining("the record cannot be written")]); expect(g.asks()).toEqual(["look"]);
  g.m.put("no-scope", ""); const s = home(); s.m.put("no-scope", ""); expect(s.ask("fill")).toEqual([2, [], expect.stringContaining("out of swap")]); expect(s.log()).not.toContain("ssh ");
}, 60_000);

test.skipIf(!memory)("two fills at once go one after the other", async () => {
  const h = home(); h.m.c(C).slow(); const go = (what: string) => { const p = spawn("bash", [h.file, h.place], { env: h.env, stdio: ["pipe", "pipe", "ignore"] }); let out = ""; p.stdout.on("data", (x) => { out += x; }); p.stdin.end(h.words(what, what === "fill" ? ["value DB_URL"] : [])); return new Promise<string>((done) => p.on("close", (code) => done(code + " " + out))); };
  const one = go("fill"); await until(() => h.m.has("whole")); let ended = false; const two = go("forget").then((r) => { ended = true; return r; }); await Bun.sleep(700); expect([ended, h.asks()]).toEqual([false, ["look", "put DB_URL"]]);
  h.m.put("go", ""); expect(await one).toBe("0 value DB_URL there\n"); expect(await two).toBe("0 value DB_URL would go\n"); expect(h.m.c(C).values()).toEqual([]);
}, 60_000);
