// The container of Mission (container/): what its scripts give to the engine and to Mission, with a made-up engine and a
// made-up mission command. The image itself is looked at by container/check, which runs in container/build.
import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LEAD_PORT } from "../server/host-list.ts";

const DIR = join(import.meta.dir, "..", "container"), CLEAN = ["/usr/bin/env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/nonexistent"], roots: string[] = [], ID = "sha256:" + "a".repeat(64);
const ends: (() => void)[] = [];
afterEach(() => { for (const e of ends.splice(0)) e(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const folder = (at = tmpdir()) => { const d = mkdtempSync(join(at, "container-")); roots.push(d); return d; };
const script = (file: string, text: string) => { writeFileSync(file, "#!/bin/bash\n" + text); chmodSync(file, 0o755); };
/** a folder in memory, or none on this machine */
const memory = spawnSync("stat", ["-f", "-c", "%T", "/dev/shm"], { encoding: "utf8" }).stdout?.trim() === "tmpfs" ? "/dev/shm" : "";

const sum = (b: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
/** a line as the two helpers take it: its count of bytes and its sha256 before it */
const piece = (line: string | Uint8Array) => { const b = Buffer.from(line as string); return Buffer.concat([Buffer.from(`${b.length} ${sum(b)}\n`), b]); };

/** container/run with an engine that writes down what it was given */
function machine(words: Record<string, string> = {}) {
  const d = folder(), bin = join(d, "bin"), home = join(d, "home"), file = join(d, "settings");
  mkdirSync(bin); mkdirSync(home);
  script(join(bin, "ip"), "echo 'default via 192.0.2.1 dev out0 proto dhcp metric 100'\n");
  // it keeps one pod: a file with its id and its label. fail: words of a call that goes wrong. taken: another makes a pod of that name just before
  for (const e of ["podman", "docker"]) script(join(bin, e), `echo "${e} $*" >>"${d}/calls"; echo ${e} >"${d}/seen"; printf '%s\\n' "$@" >>"${d}/seen"; [ "$1 $2" != "exec -i" ] || cat >"${d}/fed"
[ ! -f "${d}/fail" ] || [[ "$*" != *"$(cat "${d}/fail")"* ]] || exit 9
i= l=; [ ! -f "${d}/pod" ] || read -r i l <"${d}/pod"; for last; do :; done; its() { [ -n "$i" ] && { [ "$last" = try-pod ] || [ "$last" = "$i" ]; }; }
case "$1 $2" in "pod create") [ ! -f "${d}/taken" ] || { echo "0ther other" >"${d}/pod"; exit 125; }; echo "f00d $(echo "$*" | sed -n 's/.*--label mission=\\([^ ]*\\).*/\\1/p')" >"${d}/pod"; echo f00d ;; "pod exists") its ;; "pod rm") ! its || rm -f "${d}/pod" ;; "pod inspect") its && echo "$4" | sed "s/{{.Id}}/$i/; s/{{index .Labels \\"mission\\"}}/$l/" ;; esac\n`);
  const all: Record<string, string> = { IMAGE: ID, NAME: "try", HOME_DIR: home, ...words };
  writeFileSync(file, Object.entries(all).map(([k, v]) => k + "=" + v).join("\n") + "\n");
  return { d, home, file, pod: () => existsSync(join(d, "pod")), calls: () => readFileSync(join(d, "calls"), "utf8").trim().split("\n"), fed: () => readFileSync(join(d, "fed"), "utf8"), run: (args: string[], input: string | Buffer = "") => { const r = spawnSync("bash", [join(DIR, "run"), file, ...args], { encoding: "utf8", input, env: { PATH: bin + ":" + process.env.PATH, HOME: d } }); return { code: r.status, out: r.stdout + r.stderr }; }, seen: () => (existsSync(join(d, "seen")) ? readFileSync(join(d, "seen"), "utf8").trim().split("\n") : []) };
}

test("the scripts are bash that reads", () => {
  for (const f of ["browser", "build", "check", "gate", "launch", "receive", "run", "send", "start", "values"]) expect([f, spawnSync("bash", ["-n", join(DIR, f)]).status]).toEqual([f, 0]);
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

test("the port of the leads' broker is kept back where the network is made: at the container, with a gate at the pod and nowhere else", () => {
  const word = "--sysctl=net.ipv4.ip_local_reserved_ports=" + LEAD_PORT, lists = join(folder(), "gate"); mkdirSync(join(lists, "names"), { recursive: true }); for (const f of [lists, join(lists, "names")]) chmodSync(f, 0o755);
  for (const [words, at] of [[{}, "podman run "], [{ ENGINE: "docker" }, "docker run "], [{ GATE: lists }, "podman pod create "]] as const) {
    const m = machine(words); expect(m.run(["up"])).toEqual({ code: 0, out: "" });
    const c = m.calls().filter((x) => x.includes("--sysctl")); expect([at, c.length, c[0]?.startsWith(at), c[0]?.split(" ").includes(word)]).toEqual([at, 1, true, true]);
  }
}, 30_000);

test("with a gate: the rules of the network come first, then the gate with no rights, then Mission's container in that network with no way of its own", () => {
  const lists = join(folder(), "gate"); mkdirSync(join(lists, "names"), { recursive: true }); writeFileSync(join(lists, "names/all"), "github.com\n"); chmodSync(lists, 0o755); chmodSync(join(lists, "names"), 0o755); chmodSync(join(lists, "names/all"), 0o644);
  const m = machine({ GATE: lists }); expect(m.run(["up"])).toEqual({ code: 0, out: "" });
  const c = m.calls(), way = "--network=pasta:--ipv4-only,--outbound-if4,out0,--map-guest-addr,none", at = (s: string) => c.findIndex((x) => x.includes(s));
  const order = ["pod create", "mission-gate walls", "mission-gate up", "podman exec try-gate", "--name try "].map(at); expect(order).toEqual(order.map((_, i) => order[0]! + i)); expect(order[0]).toBeGreaterThan(at("pod exists"));
  const [pod, walls, up, , main] = order.map((i) => c[i]!), with_ = (s: string) => c.filter((x) => x.includes(s));
  expect(with_(way)).toEqual([pod!]); expect(with_("NET_ADMIN")).toEqual([walls!]); expect(pod).toContain("--label mission=try ");
  for (const x of [walls, up, main]) expect(x).toContain("--pod f00d "); expect(main).toContain("--user 1000:1000"); expect(main).not.toContain("--userns"); for (const x of [walls, up]) expect(x).toContain("--user 0:0 --read-only");
  // the pod ends with it, by its id
  expect(m.pod()).toBe(false); expect(with_("pod rm").every((x) => x.endsWith(" f00d"))).toBe(true); expect(with_("pod rm").length).toBe(1);
  // a key goes in by stdin; what the engine is told is the name of it only
  m.run(["put-key", "api.example.com", "Authorization"], piece("Bearer made-up\n")); expect([m.seen().slice(1), m.fed()]).toEqual([["exec", "-i", "try-gate", ...CLEAN, "/usr/local/bin/mission-gate", "put-key", "api.example.com", "Authorization"], piece("Bearer made-up\n").toString()]);
  // refused before anything starts
  chmodSync(join(lists, "names/all"), 0o600); const no = machine({ GATE: lists }); expect(no.run(["up"]).out).toContain("not readable for all"); expect(no.calls().join()).not.toContain("create");
  const d = machine({ GATE: lists, ENGINE: "docker" }); expect(d.run(["up"])).toEqual({ code: 2, out: "stop: GATE needs podman\n" }); expect(machine().run(["put-key", "a.b", "X"]).out).toContain("needs a gate");
}, 30_000);

test("only a pod of this container is taken away: another one with the name stays, and nothing starts", () => {
  const lists = join(folder(), "gate"); mkdirSync(join(lists, "names"), { recursive: true }); for (const f of [lists, join(lists, "names")]) chmodSync(f, 0o755);
  for (const w of [{}, { GATE: lists }]) for (const whose of ["", "other"]) {
    const m = machine(w as Record<string, string>); writeFileSync(join(m.d, "pod"), `0ther ${whose}\n`); const r = m.run(["up"]);
    expect([r.code, m.pod(), m.calls().filter((x) => /pod rm|pod create|podman run/.test(x))]).toEqual([2, true, []]); expect(r.out).toContain("a pod try-pod that this script did not make");
  }
  const s = machine({ GATE: lists }); writeFileSync(join(s.d, "pod"), "0ther other\n"); expect(s.run(["stop"]).code).toBe(2); expect(s.pod()).toBe(true);
  // its own, from a start before
  const o = machine(); writeFileSync(join(o.d, "pod"), "01d try\n"); expect(o.run(["up"])).toEqual({ code: 0, out: "" }); expect(o.pod()).toBe(false);
}, 30_000);

test("a start that fails takes its pod away; stop does it also when the container is gone or does not end", () => {
  const lists = join(folder(), "gate"); mkdirSync(join(lists, "names"), { recursive: true }); for (const f of [lists, join(lists, "names")]) chmodSync(f, 0o755);
  for (const [fail, code] of [["mission-gate walls", 2], ["mission-gate up", 9], ["--name try ", 9]] as const) {
    const m = machine({ GATE: lists }); writeFileSync(join(m.d, "fail"), fail); expect([fail, m.run(["up"]).code, m.pod(), m.calls().some((x) => x.includes("pod create"))]).toEqual([fail, code, false, true]);
  }
  const m = machine({ GATE: lists }); writeFileSync(join(m.d, "pod"), "01d try\n"); expect([m.run(["stop"]).code, m.pod()]).toEqual([0, false]); expect(m.calls()).toContain("podman stop -i -t 60 try");
  writeFileSync(join(m.d, "pod"), "01d try\n"); writeFileSync(join(m.d, "fail"), "stop -i"); expect([m.run(["stop"]).code, m.pod()]).toEqual([9, false]);
}, 30_000);

test("another's pod that takes the name in between stays, and an engine that does not say whose a pod is starts and stops nothing", () => {
  const lists = join(folder(), "gate"); mkdirSync(join(lists, "names"), { recursive: true }); for (const f of [lists, join(lists, "names")]) chmodSync(f, 0o755);
  const m = machine({ GATE: lists }); writeFileSync(join(m.d, "taken"), ""); expect([m.run(["up"]).code, m.pod()]).toEqual([125, true]); expect(m.calls().join("\n")).not.toMatch(/pod rm|podman run/);
  for (const fail of ["pod inspect", "pod exists"]) for (const word of ["up", "stop"]) {
    const n = machine({ GATE: lists }); writeFileSync(join(n.d, "pod"), "01d try\n"); writeFileSync(join(n.d, "fail"), fail); const r = n.run([word]);
    expect([fail, word, r.code, n.pod()]).toEqual([fail, word, 2, true]); expect(r.out).toContain("podman does not say"); expect(n.calls().join("\n")).not.toMatch(/pod rm|pod create|podman run|podman stop/);
  }
}, 30_000);

/** container/gate with lists of its own, and a made-up HAProxy that runs, takes every setting and answers with it. A file "way" or "keys" in
 *  "answers" is what that part says instead; an empty one: it says nothing */
/** the gate's script, or that of the values, with less time */
const quick = (what: string, seconds = 2) => { const f = join(folder(), what), t = readFileSync(join(DIR, what), "utf8"), u = t.replace(/^most=60/m, "most=" + seconds); expect(u).not.toBe(t); writeFileSync(f, u); return f; };
function gate(mode: string, names: Record<string, string>, file = join(DIR, "gate")) {
  const d = folder(), bin = join(d, "bin"), lists = join(d, "lists"), at = join(d, "at"); for (const x of [bin, join(lists, "names"), at]) mkdirSync(x, { recursive: true });
  // the part with the keys is there when its socket is; its other part is a program that does nothing on the signal for new settings
  const s = Bun.listen({ unix: join(d, "sock"), socket: { data() {} } }), pid = Number(spawnSync("bash", ["-c", "trap '' USR2; sleep 600 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).stdout);
  ends.push(() => { s.stop(true); try { process.kill(pid, "SIGKILL"); } catch {} }); writeFileSync(join(at, "pid"), pid + "\n"); mkdirSync(join(d, "answers"));
  script(join(bin, "haproxy"), `[[ "$*" != "-c -f "*/set/keys.* ]] || ln -f "${d}/sock" "${at}/own.sock"\n`);
  script(join(bin, "curl"), `for a; do case $a in *.ask) p=\${a##*/} p=\${p%.ask} ;; esac; done; c="${at}/$p.cfg"; [ "$p" != way ] || c="${at}/haproxy.cfg"; [ -f "$c" ] || exit 7; f="${d}/answers/$p"; [ -f "$f" ] || f=$(sed -n "s/^  http-request return .* file //p" "$c"); [ -s "$f" ] || exit 7; cat "$f"; [ ! -f "${d}/fails" ]\n`);
  writeFileSync(join(lists, "mode"), mode + "\n"); for (const [n, t] of Object.entries(names)) writeFileSync(join(lists, "names", n), t);
  const env = { PATH: bin + ":" + process.env.PATH, MISSION_GATE_LISTS: lists, MISSION_GATE: at, MISSION_GATE_RESOLV: join(d, "resolv") };
  const put = (f: string, text: string) => writeFileSync(join(lists, f), text);
  // a file of the settings is in the folder that the part's settings name
  const folderOf = (cfg: string) => /^  http-request return .* file (.*)\/said$/m.exec(existsSync(join(at, cfg)) ? readFileSync(join(at, cfg), "utf8") : "")?.[1] ?? join(at, "none");
  const place = (f: string) => (["exact", "below", "key-names", "way.said"].includes(f) ? join(folderOf("haproxy.cfg"), f.replace("way.", "")) : ["values", "keys.said"].includes(f) ? join(folderOf("keys.cfg"), f.replace("keys.", "")) : join(at, f));
  const g = { d, bin, lists, folderOf, env, put, at_: at, says: (part: string, text: string) => writeFileSync(join(d, "answers", part), text), has: (f: string) => existsSync(place(f)), at: (f: string) => readFileSync(place(f), "utf8"), key: (name: string, header: string, key: string) => g.run(["put-key", name, header], piece(key)), run: (args: string[], input: string | Buffer = "", more: Record<string, string> = {}) => { const r = spawnSync("bash", [file, ...args], { encoding: "utf8", input, env: { ...env, ...more } }); return { code: r.status, out: r.stdout + r.stderr }; } };
  return g;
}
const words = (g: ReturnType<typeof gate>, f = "haproxy.cfg") => g.at(f).split("\n").map((l) => l.trim()), CLOSED = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/3"];

test("the walls: 80 and 443 lead to the gate, every other port and the private networks are refused, and nothing goes past the gate", () => {
  const g = gate("stop", {}); writeFileSync(join(g.d, "resolv"), "search x\nnameserver 192.0.2.53\n"); script(join(g.bin, "nft"), `cat >"${g.d}/rules"\n`); expect(g.run(["walls"])).toEqual({ code: 0, out: "" });
  const all = readFileSync(join(g.d, "rules"), "utf8").split("\n").map((l) => l.trim()), chain = (name: string) => { const i = all.indexOf(`chain ${name} {`); return all.slice(i + 1, all.indexOf("}", i)).filter((l) => !l.startsWith("#")); };
  expect(chain("lead").slice(3)).toEqual(["meta nfproto ipv4 udp dport 53 dnat ip to 127.0.0.1:10053", "meta nfproto ipv4 tcp dport 53 dnat ip to 127.0.0.1:10053", "meta nfproto ipv4 tcp dport 80 dnat ip to 127.0.0.1:10080", "meta nfproto ipv4 tcp dport 443 dnat ip to 127.0.0.1:10443"]);
  expect(chain("keep")).toEqual(["type filter hook output priority filter; policy drop;", "ct state established,related accept", 'oifname "lo" accept', "ip daddr 127.0.0.0/8 accept", "meta skuid != 0 counter reject", "ip daddr 192.0.2.53 udp dport 53 accept", "ip daddr 192.0.2.53 tcp dport 53 accept", `ip daddr { ${CLOSED.join(", ")} } reject`, "meta skuid 0 accept"]);
});

test.skipIf(!Bun.which("openssl"))("the gate goes on to 443 and 80 only, never to a closed address, and with a key only to a service whose certificate is right", () => {
  const g = gate("stop", { all: "api.example.com\n" }); expect(g.key("api.example.com", "X-Key", "made-up\n").code).toBe(0); const way = words(g), keys = words(g, "keys.cfg"), servers = (l: string[]) => l.filter((x) => x.startsWith("server ")).map((x) => x.replace(/unix@\S*\//, "unix@"));
  expect(servers(way)).toEqual(["server any 0.0.0.0:443", "server own unix@own.sock", "server any 0.0.0.0:80", "server keys unix@keys.sock"]);
  expect(servers(keys)).toEqual(["server any 0.0.0.0:443 ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni var(txn.name) alpn h2,http/1.1"]);
  const deny = `http-request deny deny_status 403 content-type text/plain string "mission gate: a closed address" if { var(txn.ip) -m ip ${CLOSED.join(" ")} }`;
  for (const [l, rows] of [[way, [`acl closed var(txn.ip) -m ip ${CLOSED.join(" ")}`, "tcp-request content reject if closed", deny]], [keys, [deny]]] as const) for (const row of rows) expect(l).toContain(row);
  // the refusal comes before the address is taken
  for (const l of [way, keys]) expect(l.indexOf("http-request set-dst var(txn.ip)")).toBeGreaterThan(l.indexOf(deny)); expect(way.indexOf("tcp-request content set-dst var(txn.ip)")).toBeGreaterThan(way.indexOf("tcp-request content reject if closed"));
});

test.skipIf(!Bun.which("openssl"))("wrong lists are closed: the right lines count, the mode is stop until it is put right, and forget works all the same", () => {
  const g = gate("write", { all: "github.com\napi.example.com\n" }), stops = () => words(g).includes("tcp-request content reject if !listed"); expect(g.run(["again"])).toEqual({ code: 0, out: "" }); expect(stops()).toBe(false);
  expect(g.key("api.example.com", "X-Key", "made-up\n").code).toBe(0);
  for (const [f, text, why] of [["names/one", "one.example.net\nexample.test trailing garbage\n", "one, line 2 is not a name"], ["names/one", "one.example.net\n.partial.test", "one, line 2 has no end"], ["names/one", "one.example.net\n two.example.net\n", "one, line 2 is not a name"], ["mode", "wirte\n", "mode is write or stop"]] as const) {
    g.put("mode", "write\n"); g.put("names/one", "one.example.net\n"); expect(g.run(["again"]).code).toBe(0); expect(stops()).toBe(false);
    g.put(f, text); const r = g.run(["again"]); expect([why, r.code]).toEqual([why, 2]); expect(r.out).toContain(why);
    expect([stops(), g.at("exact"), g.at("below")]).toEqual([true, "github.com\napi.example.com\none.example.net\n", ""]);
  }
  const r = g.run(["forget"]); expect([r.code, g.at("key-names"), g.has("values"), g.has("keys.cfg"), stops()]).toEqual([0, "", false, false, true]);
  // settings that HAProxy does not take end the gate: no way out
  script(join(g.bin, "haproxy"), "exit 1\n"); expect(g.run(["again"]).out).toContain("there is no way out");
});

test.skipIf(!Bun.which("openssl"))("a zero byte in a list or in the mode, a folder or a dead link in place of a list, no lists at all: closed", () => {
  const all = "github.com\n", stops = (g: ReturnType<typeof gate>) => words(g).includes("tcp-request content reject if !listed");
  const wrong: [string, (g: ReturnType<typeof gate>) => void][] = [["one is not a file", (g) => g.put("names/one", "example.\0test\n")], ["one is not a file", (g) => mkdirSync(join(g.lists, "names/one"))], ["one is not a file", (g) => symlinkSync("nowhere", join(g.lists, "names/one"))], ["mode is write or stop", (g) => g.put("mode", "wri\0te\n")], ["names is not a folder", (g) => { rmSync(join(g.lists, "names"), { recursive: true }); g.put("names", all); }]];
  for (const [i, [why, put]] of wrong.entries()) {
    const g = gate("write", { all }); expect([g.run(["again"]).code, stops(g)]).toEqual([0, false]); put(g); const r = g.run(["again"]);
    expect([i, r.code, stops(g), g.at("exact")]).toEqual([i, 2, true, i === 4 ? "" : all]); expect(r.out).toContain(why);
  }
});

test.skipIf(!Bun.which("openssl"))("a stricter setting is there also when the part with the keys fails", () => {
  const g = gate("write", { all: "a.example.com\nb.example.com\n" }); for (const n of ["a", "b"]) expect(g.key(n + ".example.com", "X-Key", "made-up\n").code).toBe(0);
  script(join(g.bin, "haproxy"), `[[ "$*" != "-c -f "*/set/keys.* ]] || exit 1\n`); g.put("mode", "stop\n"); g.put("names/all", "a.example.com\nexample.test trailing garbage\n");
  const r = g.run(["again"]); expect(r.code).toBe(2); expect(r.out).toContain("no name has one");
  expect([words(g).includes("tcp-request content reject if !listed"), g.at("exact"), g.at("key-names"), g.has("keys.cfg")]).toEqual([true, "a.example.com\n", "a.example.com\n", false]);
});

test.skipIf(!Bun.which("openssl"))("the certificate of the gate is there before the first key, and stays the same with one", () => {
  const g = gate("stop", { all: "a.example.com\n" }), first = g.run(["ca"]); expect(first.code).toBe(0); expect(first.out).toMatch(/^-----BEGIN CERTIFICATE-----\n[^-]*-----END CERTIFICATE-----\n$/);
  expect(g.key("a.example.com", "X-Key", "made-up\n").code).toBe(0); expect(g.run(["ca"])).toEqual(first);
});

/** that gate, up, with parts that stay until they are ended. broken: a file that keeps the part with the keys from starting */
function live(g: ReturnType<typeof gate>) {
  const log = join(g.d, "told"), at = g.env.MISSION_GATE; writeFileSync(log, ""); rmSync(join(at, "pid"));
  // it stays until it is ended, as HAProxy does; the part with the keys makes its socket
  script(join(g.bin, "haproxy"), `[ "$1" != -c ] || exit 0; [ "$1" != -db ] || [ ! -f "${g.d}/broken" ] || exit 1; echo "start $1 $$" >>"${log}"; mkfifo "${g.d}/f$$"; exec 3<>"${g.d}/f$$"
if [ "$1" = -W ]; then trap 'echo again >>"${log}"' USR2; echo $$ >"$3"; else python3 -c 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])' "${at}/own.sock"; fi
while :; do read -t 0.1 -u 3; done\n`);
  script(join(g.bin, "dnsmasq"), "exec sleep 60\n");
  return { log, up: Bun.spawn(["bash", join(DIR, "gate"), "up"], { env: g.env, stdout: "ignore", stderr: "ignore" }) };
}

test.skipIf(!Bun.which("openssl") || !Bun.which("python3") || !Bun.which("pkill"))("forget ends the part with the keys before it says so, and the other part goes on with new lists", async () => {
  const g = gate("stop", { all: "a.example.com\nb.example.com\n" }), { log, up } = live(g);
  const told = () => readFileSync(log, "utf8").trim().split("\n"), alive = (pid: string) => { try { process.kill(Number(pid), 0); return !readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z "); } catch { return false; } };
  const last = () => told().findLast((l) => l.startsWith("start -db"))?.split(" ")[2] ?? "", until = async (is: () => boolean) => { for (let i = 0; i < 100 && !is(); i++) await Bun.sleep(50); expect(is()).toBe(true); };
  try {
    await until(() => g.has("pid")); const main = g.at("pid").trim(), agains = () => told().filter((l) => l === "again").length;
    for (const n of ["a", "b"]) expect(g.key(n + ".example.com", "X-Key", "made-up " + n + "\n").code).toBe(0);
    const both = last(); expect([alive(both), alive(main)]).toEqual([true, true]); await until(() => agains() > 0);
    // nothing of the keys has changed: that part stays as it is
    let n = agains(); expect(g.run(["again"]).code).toBe(0); expect([last(), alive(both)]).toEqual([both, true]); await until(() => agains() > n);
    // one of two keys, a changed key, a name that goes off the list, all keys: each time the old part is gone when the command comes back
    let was = both; const gone = (args: string[], input: string | Buffer = "") => { const r = g.run(args, input); expect([args, r.code, alive(was)]).toEqual([args, 0, false]); was = last(); return r.out; };
    gone(["forget", "a.example.com"]); expect(g.at("values")).toBe("b.example.com made-up b\n"); expect(alive(was)).toBe(true);
    gone(["put-key", "b.example.com", "X-Key"], piece("made-up c\n")); expect(alive(was)).toBe(true);
    g.put("names/all", "a.example.com\n"); expect(gone(["again"])).toContain("b.example.com is on no list now: its key is gone"); expect(g.at("key-names")).toBe("");
    expect(g.key("a.example.com", "X-Key", "made-up\n").code).toBe(0); was = last(); n = agains(); gone(["forget"]); await until(() => agains() > n);
    expect([alive(main), g.at("pid").trim()]).toEqual([true, main]);
  } finally { up.kill("SIGTERM"); await up.exited; spawnSync("pkill", ["-KILL", "-f", "--", g.bin]); }
}, 60_000);

test.skipIf(!Bun.which("openssl") || !Bun.which("python3") || !Bun.which("pkill"))("key says done only when the part with the keys is there, also the second time; when nothing shows that it has ended, the gate ends itself", async () => {
  const g = gate("stop", { all: "a.example.com\n" }, quick("gate")), broken = join(g.d, "broken"), key = () => { const r = g.key("a.example.com", "X-Key", "made-up\n"); return [r.code, r.out.includes("get the key")]; };
  writeFileSync(broken, ""); script(join(g.bin, "sleep"), `[ "$1" != 0.1 ] || set -- 0.01; exec ${Bun.which("sleep")} "$@"\n`); const { up } = live(g);
  try {
    for (let i = 0; i < 100 && !g.has("pid"); i++) await Bun.sleep(50);
    expect([key(), key()]).toEqual([[2, false], [2, false]]); rmSync(broken); expect(key()).toEqual([0, true]);
    // 3 is a fault of pkill, not the word that nothing is there
    script(join(g.bin, "pkill"), "exit 3\n"); const r = g.run(["forget"]); expect(r.code).toBe(2); expect(r.out).toContain("the gate ends itself"); expect(r.out).not.toContain("no request");
    expect(await Promise.race([up.exited, Bun.sleep(5000).then(() => "still there")])).toBe(1);
  } finally { up.kill("SIGTERM"); await up.exited; spawnSync("pkill", ["-KILL", "-f", "--", g.bin]); }
}, 60_000);

test.skipIf(!Bun.which("openssl"))("the gate joins the lists; in the mode stop a name that is not listed is refused, in the mode write it is only written down", () => {
  const names = { all: "# for all\ngithub.com\n.example.com\n", one: "Registry\n" }, wrong = gate("stop", names).run(["again"]); expect(wrong.code).toBe(2); expect(wrong.out).toContain("wrong: one, line 1 is not a name\n");
  const lines = (g: ReturnType<typeof gate>) => g.at("haproxy.cfg").split("\n").map((l) => l.trim()), refuse = ["tcp-request content reject if !listed", 'http-request deny deny_status 403 content-type text/plain string "mission gate: this name is not on the list" if !listed'];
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
  const g = gate("stop", { all: "api.example.com\n.below.example.net\n" }), r = g.key("api.example.com", "X-Api-Key", "made up key\n"); expect(r).toEqual({ code: 0, out: "mission-gate: requests to api.example.com get the key\n" });
  expect([g.at("key-names"), g.at("values")]).toEqual(["api.example.com\n", "api.example.com made up key\n"]); expect(g.at("keys.cfg")).toContain("set-header X-Api-Key %[var(txn.name),map("); for (const f of ["haproxy.cfg", "keys.cfg"]) expect(g.at(f)).not.toContain("made up"); expect(g.at("haproxy.cfg")).not.toContain("values");
  // a name that is on no list: refused in both modes, with words that say so
  for (const mode of ["stop", "write"]) { g.put("mode", mode + "\n"); for (const n of ["other.example.com", "xbelow.example.net", "sub.api.example.com"]) { const no = g.key(n, "X", "made-up\n"); expect(no.code).toBe(2); expect(no.out).toContain(n + " is on no list"); expect(g.at("key-names")).toBe("api.example.com\n"); } }
  expect(g.key("a.below.example.net", "X", "made-up\n").code).toBe(0); expect(g.run(["forget", "a.below.example.net"]).code).toBe(0); expect(g.at("key-names")).toBe("api.example.com\n");
  for (const [a, k] of [[["put-key", "api.example.com", "X Y"], "x\n"], [["put-key", "../x", "X"], "x\n"], [["put-key", "api.example.com", "X"], "made-up\r\n"], [["put-key", "api.example.com", "X"], "\n"]] as [string[], string][]) { const no = g.run(a, piece(k)); expect(no.code).toBe(2); expect(no.out).not.toContain("made-up"); }
  g.run(["forget"]); expect([g.at("key-names"), g.has("values"), g.has("keys.cfg")]).toEqual(["", false, false]);
});

test("values and forget go into the running container by stdin: no word of a value goes to the engine as a word or to the screen", () => {
  const m = machine(), r = m.run(["values", "FIRST"], piece("FIRST=made-up one\n"));
  expect(r).toEqual({ code: 0, out: "" });
  expect([m.seen(), m.fed()]).toEqual([["podman", "exec", "-i", "try", ...CLEAN, "/usr/local/bin/mission-values", "put", "FIRST"], piece("FIRST=made-up one\n").toString()]);
  expect(m.run(["forget"]).code).toBe(0); expect(m.seen()).toEqual(["podman", "exec", "try", ...CLEAN, "/usr/local/bin/mission-values", "forget"]);
});

/** container/values with a folder of its own, in memory if this machine has one */
function values(at = join(folder(memory || undefined), "v"), file = join(DIR, "values")) {
  const home = folder(), wanted = join(home, ".config/mission/values-wanted"); mkdirSync(join(wanted, ".."), { recursive: true }); mkdirSync(at, { recursive: true });
  const v = { at, wanted, put: (name: string, value: string, env: Record<string, string> = {}) => v.run(["put", name], piece(name + "=" + value + "\n"), env), run: (args: string[], input: string | Buffer = "", env: Record<string, string> = {}) => { const r = spawnSync("bash", [file, ...args], { encoding: "utf8", input, env: { PATH: process.env.PATH ?? "", HOME: home, MISSION_VALUES: at, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; } };
  return v;
}

test.skipIf(!memory)("a value is a file in memory for its owner only; the next command has it whole, and only names are printed", () => {
  const v = values(), odd = "made-up a=b 'c' \"$HOME\" `id` \\n ";
  expect([v.put("FIRST", odd), v.put("SECOND", "")]).toEqual([{ code: 0, out: "FIRST\n" }, { code: 0, out: "SECOND\n" }]);
  expect(readFileSync(join(v.at, "FIRST"), "utf8")).toBe(odd); expect(statSync(join(v.at, "FIRST")).mode & 0o777).toBe(0o600);
  expect(v.run(["run", "bash", "-c", 'printf "[%s][%s][%s]" "$FIRST" "${SECOND-none}" "$1"', "x", "a b"])).toEqual({ code: 0, out: "[" + odd + "][][a b]" });
  // a new one for the same name, and the exit of the command is the exit
  v.put("FIRST", "two"); expect(v.run(["run", "bash", "-c", "echo $FIRST; exit 7"])).toEqual({ code: 7, out: "two\n" });
  // a line of another form: nothing is taken, and the line is not printed
  const bad = v.run(["put", "THIRD"], piece("made-up line\n")); expect([bad.code, bad.out, v.run(["names"]).out]).toEqual([2, "stop: the line is not THIRD=value: nothing is taken\n", "FIRST\nSECOND\n"]);
  expect([v.run(["forget", "FIRST"]).code, v.run(["names"]).out, v.run(["forget"]).code, readdirSync(v.at)]).toEqual([0, "SECOND\n", 0, []]);
});

test.skipIf(!memory)("the names that are wanted and not there are told, with exit 1; none wanted is exit 0", () => {
  const v = values(); expect(v.run(["missing"])).toEqual({ code: 0, out: "" });
  writeFileSync(v.wanted, "# for one project\nFIRST\n\nSECOND"); v.put("FIRST", "x");
  expect(v.run(["missing"])).toEqual({ code: 1, out: "SECOND\n" });
  v.put("SECOND", "x"); expect(v.run(["missing"])).toEqual({ code: 0, out: "" });
});

test.skipIf(!memory)("a name that changes how Mission, an agent, git or a shell runs is refused, and never goes into a command", () => {
  const v = values(), all = ["PATH", "HOME", "LD_PRELOAD", "NODE_OPTIONS", "BASH_ENV", "GIT_SSH_COMMAND", "HTTPS_PROXY", "NO_PROXY", "MISSION_CONFIG", "PASEO_HOME", "CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "CODEX_HOME", "OPENAI_API_KEY", "UID", "XDG_CONFIG_HOME", "SHELL", "TMPDIR", "PYTHONPATH", "PYTHONSTARTUP", "PYTHONHOME", "PERL5OPT", "RUBYOPT", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE", "SSH_AUTH_SOCK", "NPM_CONFIG_REGISTRY", "BUN_INSTALL", "LC_ALL", "LANG", "LANGUAGE", "OPTIND", "OPTARG", "PS4", "GH_CONFIG_DIR", "TMOUT"];
  for (const n of all) { expect([n, v.put(n, "made-up")]).toEqual([n, { code: 2, out: `stop: ${n} is not a name for a project's value: nothing is taken\n` }]); expect(readdirSync(v.at)).toEqual([]); }
  // one that somebody else put there is not taken either
  writeFileSync(join(v.at, "GIT_DIR"), "made-up"); v.put("MY_PATH", "x"); v.put("GITHUB_ORG", "y");
  expect([v.run(["names"]).out, v.run(["run", "bash", "-c", "echo ${GIT_DIR-none}"]).out]).toEqual(["GITHUB_ORG\nMY_PATH\n", "none\n"]);
  writeFileSync(v.wanted, "PATH\nMY_PATH\nLD_PRELOAD\n"); expect([v.run(["missing"]), v.run(["never"])]).toEqual([{ code: 0, out: "" }, { code: 0, out: "PATH\nLD_PRELOAD\n" }]);
});

test.skipIf(!memory)("a name that is a folder or a link there: nothing is taken", () => {
  const v = values(), other = join(v.at, "..", "other"); mkdirSync(other); mkdirSync(join(v.at, "FOLDER")); symlinkSync(other, join(v.at, "LINK")); writeFileSync(join(other, "file"), "stays"); symlinkSync(join(other, "file"), join(v.at, "FILE")); symlinkSync(join(other, "nowhere"), join(v.at, "NOWHERE"));
  for (const n of ["FOLDER", "LINK", "FILE", "NOWHERE"]) expect([n, v.put(n, "made-up")]).toEqual([n, { code: 2, out: `stop: ${n} is there and is not a plain file: nothing is taken\n` }]);
  expect([v.run(["names"]).out, readdirSync(other), readFileSync(join(other, "file"), "utf8"), readdirSync(join(v.at, "FOLDER"))]).toEqual(["", ["file"], "stays", []]);
});

test.skipIf(!memory)("a name too long for a file: nothing is taken; a folder that comes in between gets nothing, and nothing half is left", () => {
  const v = values(), long = "A".repeat(255); expect(v.put(long + "A", "made-up")).toEqual({ code: 2, out: "stop: a name is longer than the name of a file may be: nothing is taken\n" }); expect(readdirSync(v.at)).toEqual([]);
  expect(v.put(long, "x")).toEqual({ code: 0, out: long + "\n" }); v.run(["forget"]);
  const bin = folder(); script(join(bin, "mktemp"), `mkdir "${v.at}/FIRST"; exec ${Bun.which("mktemp")} "$@"\n`);
  expect(v.put("FIRST", "made-up", { PATH: bin + ":" + process.env.PATH }).code).not.toBe(0); expect([readdirSync(v.at), readdirSync(join(v.at, "FIRST"))]).toEqual([["FIRST"], []]);
});

test.skipIf(!memory)("the command has its own environment and the values, and nothing else is changed for it", () => {
  const v = values(); v.put("MADE_UP", "x"); const env = (r: { out: string }) => r.out.split("\n").filter((l) => !/^(_|SHLVL|PWD|OLDPWD)=/.test(l)).sort();
  const plain = spawnSync("bash", ["-c", "exec env"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: "/h", LC_ALL: "C", line: "a line", all: "all of it", first: "1" } }).stdout, words = { line: "a line", all: "all of it", first: "1" }, home = { HOME: "/h", LC_ALL: "C", ...words };
  expect(env(v.run(["run", "env"], "", home)).filter((l) => !l.startsWith("MISSION_VALUES="))).toEqual([...env({ out: plain }), "MADE_UP=x"].sort());
  // a pipe that closes ends it quietly, as in a shell
  expect(v.run(["run", "bash", "-c", "trap -p PIPE; yes | head -1"]).out).toBe("y\n");
  expect([v.run(["run", "no-such-program"]).code, v.run(["run", v.at]).code]).toEqual([127, 126]);
});

test("each browser has a new, empty profile of its own, which is gone at the end", () => {
  const d = folder(); script(join(d, "chrome"), `for a; do case $a in --user-data-dir=*) p=\${a#*=}; echo "$p $(ls -A "$p" | wc -l) $(stat -c %a "$p")"; echo x >"$p/cookie" ;; esac; done; exit 7\n`);
  const one = () => spawnSync("bash", [join(DIR, "browser"), "about:blank"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_CHROME: join(d, "chrome") } }), runs = [one(), one()], dirs = runs.map((r) => r.stdout.split(" ")[0]!);
  for (const [i, r] of runs.entries()) { expect([r.status, r.stdout]).toEqual([7, dirs[i] + " 0 700\n"]); expect(dirs[i]).toMatch(/^\/tmp\/mission-browser\.\w{6}$/); expect(existsSync(dirs[i]!)).toBe(false); }
  expect(dirs[0]).not.toBe(dirs[1]);
});

test("put refuses a folder that is on a disk", () => {
  if (spawnSync("stat", ["-f", "-c", "%T", import.meta.dir], { encoding: "utf8" }).stdout.trim() === "tmpfs") return;
  const d = mkdtempSync(join(import.meta.dir, "container-disk-")); roots.push(d);
  const r = values(join(d, "v")).put("ONE", "made-up"); expect(r.code).toBe(2); expect(r.out).toContain("not in memory"); expect(readdirSync(join(d, "v"))).toEqual([]);
});

test("a name for the image, a word that is not known and a home that is not there are refused", () => {
  for (const [w, why] of [[{ IMAGE: "mission:latest" }, "not the id"], [{ TOKEN: "x" }, "not known: TOKEN"], [{ NAME: "a b" }, "NAME"], [{ ENGINE: "sh" }, "podman or docker"]] as [Record<string, string>, string][]) { const m = machine(w), r = m.run(["up"]); expect(r.code).toBe(2); expect(r.out).toContain(why); expect(m.seen()).toEqual([]); }
  const gone = machine({ HOME_DIR: "/no/such/folder" });
  expect(gone.run(["up"])).toEqual({ code: 2, out: "stop: no folder /no/such/folder\n" });
});

/** container/start with a made-up mission command, whose daemon is a sleep of ours */
function inside(o: { mission?: boolean; worker?: boolean; wanted?: string; npm?: string } = {}) {
  const d = folder(), bin = join(d, ".local/bin"), paseo = join(d, ".local/share/mission-daemon/home"), none = join(d, "none");
  for (const x of [bin, paseo, none, join(d, ".config/mission")]) mkdirSync(x, { recursive: true });
  script(join(bin, "mission-values"), `exec bash ${join(DIR, "values")} "$@"\n`);
  // npm says that somebody has set its place, so nothing is done for it, but where a test wants it otherwise
  script(join(bin, "npm"), o.npm ?? "echo 'prefix = \"/set\"'\n");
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

const PLACE = "prefix=${HOME}/.local\n", NOW = "mission-container: npm: what it installs for all goes to ~/.local from now on (~/.npmrc)\n";
test("start gives npm one place for what it installs for all, and leaves a prefix that is set, the other lines and what it cannot read", () => {
  const none = "echo '; node version = v1'; echo '; npm local prefix = /x'\n", file = (d: string) => join(d, ".npmrc"), read = (d: string) => (existsSync(file(d)) ? readFileSync(file(d), "utf8") : null);
  const start = (npm: string, had?: string) => { const c = inside({ worker: true, npm }); if (had !== undefined) writeFileSync(file(c.d), had); const r = c.run(); expect([r.code, r.out.endsWith("the old way\n")]).toEqual([0, true]); return { ...c, says: r.out.split("\n").filter((l) => l.includes("npm")).join("\n"), now: read(c.d) }; };
  // a new home, and one that has lines already, the last with no end
  const c = start(none); expect([c.says + "\n", c.now, existsSync(join(c.d, ".local/lib"))]).toEqual([NOW, PLACE, false]);
  const mine = "; my own words\n//r.example.com/:_authToken=made-up\nsave-exact=true"; for (const had of [mine, mine + "\n"]) { const x = start(none, had); expect([x.says + "\n", x.now]).toEqual([NOW, mine + "\n" + PLACE]); }
  // set by somebody, wherever npm has it from
  for (const had of [undefined, "prefix=/mine\n"]) { const x = start("echo '; \"global\" config from /g'; echo 'prefix = \"/mine\"'\n", had); expect([x.says, x.now]).toEqual(["", had ?? null]); }
  // what it cannot tell or write stays, and the start goes on
  expect([start("exit 1\n", mine).now, start("exit 1\n").says]).toEqual([mine, "mission-container: npm: it does not say where it installs, so that stays as it is"]);
  const part = start(none, mine + "\n[part]\na=b\n"); expect([part.now, part.says]).toEqual([mine + "\n[part]\na=b\n", expect.stringContaining("put this line at its top: prefix=${HOME}/.local")]);
  const no = inside({ worker: true, npm: none }); mkdirSync(file(no.d)); const r = no.run(); expect([r.code, r.out]).toEqual([0, expect.stringContaining("~/.npmrc could not be written")]);
}, 30_000);

/** the folder with container/launch under both names, in front of a home and of the image's own two, whose folder is a made-up one */
function launchers(d: string, path = process.env.PATH ?? "") {
  const first = join(d, "first"), image = join(d, "image"), at = join(d, "values"); for (const x of [first, image, at]) mkdirSync(x);
  for (const n of ["claude", "codex"]) { writeFileSync(join(first, n), readFileSync(join(DIR, "launch"), "utf8").replaceAll("/usr/local/bin/", image + "/")); chmodSync(join(first, n), 0o755); script(join(image, n), `exec mission-values run "${image}/real-${n}" "$@"\n`); script(join(image, "real-" + n), `echo "image ${n} $MADE_UP $*"; exit 7\n`); }
  script(join(image, "mission-values"), `exec bash "${join(DIR, "values")}" "$@"\n`); writeFileSync(join(at, "MADE_UP"), "one");
  return { image, env: { PATH: [first, join(d, ".local/bin"), image, path].join(":"), HOME: d, MISSION_VALUES: at } as Record<string, string> };
}
test("claude and codex are the home's when it has one that runs, else the image's, always with the values, and never go in a circle", () => {
  const d = folder(), bin = join(d, ".local/bin"); mkdirSync(bin, { recursive: true }); const { env } = launchers(d), run = (n: string, ...a: string[]) => { const r = spawnSync(n, a, { env, encoding: "utf8", timeout: 10_000 }); return [r.status, r.stdout + r.stderr]; };
  expect([run("claude", "a b", "c"), run("codex")]).toEqual([[7, "image claude one a b c\n"], [7, "image codex one \n"]]);
  // the home's by npm; an agent that it starts is the home's too
  for (const [n, pack] of [["claude", "@anthropic-ai/claude-code"], ["codex", "@openai/codex"]] as const) {
    const p = join(d, ".local/lib/node_modules", pack); mkdirSync(p, { recursive: true }); script(join(p, "run"), `echo "home ${n} $MADE_UP $*"; [ "$1" != child ] || bash -c '${n} "in it"'\n`); symlinkSync(join(p, "run"), join(bin, n));
    expect(run(n, "child")).toEqual([0, `home ${n} one child\nhome ${n} one in it\n`]);
    chmodSync(join(p, "run"), 0o644); expect(run(n)).toEqual([7, `image ${n} one \n`]); chmodSync(join(p, "run"), 0o755);
  }
  // the same for one by claude's own installer
  const v = join(d, ".local/share/claude/versions"); mkdirSync(v, { recursive: true }); script(join(v, "9.9.9"), `echo "own $MADE_UP $*"; [ "$1" != child ] || bash -c 'claude "in it"'\n`); rmSync(join(bin, "claude")); symlinkSync(join(v, "9.9.9"), join(bin, "claude"));
  expect(run("claude", "child")).toEqual([0, "own one child\nown one in it\n"]);
  // a person's own that calls the same name again, as itself or as a child, ends at the image's; the other name is not in it
  rmSync(join(bin, "claude")); for (const again of ['exec claude "$@"', 'claude "$@"; exit $?', 'echo "$(claude "$@")"; exit 7', 'bash -c "claude $*"; exit $?']) { script(join(bin, "claude"), `echo "mine $MADE_UP"; ${again}\n`); expect([again, run("claude", "x")]).toEqual([again, [7, "mine one\nimage claude one x\n"]]); }
  script(join(bin, "claude"), "codex y\n"); expect(run("claude")).toEqual([0, "home codex one y\n"]);
  // it goes from one to the other and back: that ends too
  rmSync(join(bin, "codex")); script(join(bin, "codex"), "claude z\n"); expect(run("claude")).toEqual([7, "image claude one z\n"]);
}, 30_000);
test("the launchers are the first folder on the PATH of the container, and in the image", () => {
  const m = machine({ INNER: "/home/other" }), first = "/usr/local/lib/mission-first", image = readFileSync(join(DIR, "Containerfile"), "utf8"), copied = [...image.matchAll(/^COPY (container\/\S+)/gm)].map((x) => x[1]!);
  expect(m.run(["up"]).code).toBe(0); expect(m.seen()).toContain(`PATH=${first}:/home/other/.local/bin:/usr/local/bin:/usr/bin:/bin`); expect(image).toContain(` PATH=${first}:/home/mission/.local/bin:/usr/local/bin:/usr/bin:/bin\n`);
  for (const n of ["claude", "codex"]) expect(image).toContain(`COPY container/launch ${first}/${n}\n`);
  const sent = /^tar -c (.*?) \|/m.exec(readFileSync(join(DIR, "build"), "utf8"))![1]!.split(" "); for (const c of copied) expect(sent).toContain(c);
});

/** needs npm itself; no network, and its own folder is a made-up one: PREFIX is where npm has its folder when nothing is set */
test.skipIf(!Bun.which("npm") || !Bun.which("node"))("the real npm: after a start an update by claude goes where the claude that runs is and keeps the values, with a new home and with one that has its claude already", () => {
  const real = Bun.which("npm")!;
  for (const had of [false, true]) {
    const c = inside({ worker: true, npm: `exec "${real}" "$@"\n` }), own = join(c.d, "runtime"), l = launchers(c.d), env = { ...l.env, PREFIX: own }, quiet = ["--offline", "--no-audit", "--no-fund", "--no-update-notifier"];
    const npm = (...a: string[]) => { const r = spawnSync("npm", [...a, ...quiet], { cwd: c.d, env, encoding: "utf8" }); expect([a[0], r.status, r.status ? r.stderr : ""]).toEqual([a[0], 0, ""]); return r.stdout.trim(); };
    const next = join(c.d, "next"), says = (v: string) => `[ "$1" = update ] || { echo "${v} $MADE_UP"; exit; }; npm install -g "$(cat "${next}")" ${quiet.join(" ")} >/dev/null\n`;
    const pack = (v: string) => { const p = join(c.d, "made", v); mkdirSync(p, { recursive: true }); writeFileSync(join(p, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-code", version: v, bin: { claude: "run" } })); script(join(p, "run"), says(v)); return join(c.d, npm("pack", p).split("\n").at(-1)!); };
    const claude = (...a: string[]) => { const r = spawnSync("claude", a, { cwd: c.d, env, encoding: "utf8" }); return [r.status, r.stdout.trim() + r.stderr]; }, at = [join(c.d, ".local/lib/node_modules/@anthropic-ai/claude-code"), join(own, "lib/node_modules/@anthropic-ai/claude-code")], there = () => at.map((p) => existsSync(p));
    script(join(l.image, "real-claude"), says("0.0.1")); if (had) npm("install", "-g", "--prefix", join(c.d, ".local"), pack("1.0.0"));
    expect([claude(), npm("config", "get", "prefix")]).toEqual([[0, had ? "1.0.0 one" : "0.0.1 one"], own]);
    // the start itself installs nothing, and a second one changes nothing
    const first = spawnSync("bash", [join(DIR, "start")], { encoding: "utf8", env }); expect([first.status, first.stdout.includes(NOW), there()]).toEqual([0, true, [had, false]]);
    expect(c.run().out).not.toContain("npm:"); expect(readFileSync(join(c.d, ".npmrc"), "utf8")).toBe(PLACE);
    for (const v of ["2.0.0", "3.0.0"]) { writeFileSync(next, pack(v)); expect([claude("update"), claude(), there()]).toEqual([[0, ""], [0, v + " one"], [true, false]]); }
  }
}, 120_000);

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

/** a made-up value that is found again in any text: no part of eight signs of it, of its sum or of what they are in base64 may be told */
const SECRET = "Zq7vK2mX9pLw4RtB8nHc3JdF6sGy1TaE";
function told(text: string, value: string, line: string) {
  const all = [value, sum(line), Buffer.from(value).toString("base64"), Buffer.from(line).toString("base64")];
  return all.some((s) => { for (let i = 0; i + 8 <= s.length; i++) if (text.includes(s.slice(i, i + 8))) return true; return false; }) || new RegExp(`\\b${Buffer.byteLength(line)}\\b`).test(text);
}

/** a folder for the PATH, whose programs write down their words and their environment before they are the real ones */
function watched(...before: string[]) {
  const d = folder(), log = join(d, "log"), bin = join(d, "bin"); mkdirSync(bin); writeFileSync(log, "");
  for (const p of ["awk", "base64", "cat", "chmod", "curl", "cut", "env", "find", "flock", "grep", "head", "kill", "logger", "ls", "mkdir", "mktemp", "mv", "od", "openssl", "paste", "pkill", "python3", "rm", "sed", "seq", "sha256sum", "sleep", "stat", "tail", "tee", "tr", "wc"]) {
    const real = Bun.which(p, { PATH: [...before, process.env.PATH].join(":") }); if (real) script(join(bin, p), `{ printf '%s ' "$0" "$@"; echo; tr '\\0' '\\n' </proc/$$/environ; } >>"${log}"; exec ${real} "$@"\n`.replace("tr '", Bun.which("tr") + " '"));
  }
  return { PATH: [bin, ...before, process.env.PATH].join(":"), log: () => readFileSync(log, "utf8") };
}

/** what is not one piece of this line, each with what is wrong */
function wrongs(line: string): [string, Buffer][] {
  const all = piece(line), n = Buffer.byteLength(line), s = sum(line), b = (t: string) => Buffer.from(t), other = (s[0] === "0" ? "1" : "0") + s.slice(1);
  return [
    ...Array.from({ length: all.length }, (_, i): [string, Buffer] => ["a cut after " + i, all.subarray(0, i)]),
    ["a sign too many", Buffer.concat([all, b("x")])], ["a line end too many", Buffer.concat([all, b("\n")])], ["a zero byte too many", Buffer.concat([all, b("\0")])], ["a line too many", Buffer.concat([all, b("MADE_UP=x\n")])], ["twice", Buffer.concat([all, all])],
    ["another sum", b(`${n} ${other}\n${line}`)], ["one byte less said", b(`${n - 1} ${s}\n${line}`)], ["one byte more said", b(`${n + 1} ${s}\n${line}`)], ["another byte", b(`${n} ${s}\n${line.replace(SECRET, SECRET.slice(1) + "x")}`)],
    ["no sum", b(`${n}\n${line}`)], ["no count", b(`${s}\n${line}`)], ["the old form", b(line)], ["a sum in big letters", b(`${n} ${s.toUpperCase()}\n${line}`)], ["a sign before", b(` ${n} ${s}\n${line}`)], ["a nought before", b(`0${n} ${s}\n${line}`)], ["a word more", b(`${n} ${s} x\n${line}`)], ["a line end of Windows", b(`${n} ${s}\r\n${line}`)], ["a line before", Buffer.concat([b("\n"), all])],
    // whole, but not one line
    ["whole, and nothing", piece("")], ["whole, and an empty line", piece("\n")], ["whole, with no end", piece(line.slice(0, -1))], ["whole, and two lines", piece(line + line)], ["whole, and a second line", piece(line + "MADE_UP=x\n")], ["whole, and an empty second line", piece(line + "\n")], ["whole, and a line with no end", piece(line + "x")], ["whole, with a zero byte", piece(line.slice(0, -1) + "\0\n")], ["whole, with a zero byte in it", piece(line.replace(SECRET, SECRET + "\0x"))], ["whole, with a zero byte first", piece("\0" + line)],
  ];
}

const both = !memory || !Bun.which("openssl"), OLD = "the old one, made up";

test.skipIf(!memory)("one piece: put keeps nothing of what is cut, too long, of another sum, not one line or of another name, and says so with no part of it", () => {
  const v = values(), line = `DB_URL=${SECRET}\n`, state = () => [readdirSync(v.at), readFileSync(join(v.at, "DB_URL"), "utf8")]; v.put("DB_URL", OLD); const before = state(); expect(before).toEqual([["DB_URL"], OLD]);
  const other = (l: string): [string, Buffer] => ["whole, and the line is " + l.replace(SECRET, "…"), piece(l)];
  for (const [why, input] of [...wrongs(line), ...[`DB_URLX=${SECRET}\n`, `DB_UR=${SECRET}\n`, ` DB_URL=${SECRET}\n`, `DB_URL ${SECRET}\n`, `db_url=${SECRET}\n`, `OTHER=DB_URL=${SECRET}\n`, `${SECRET}\n`].map(other)]) {
    const r = v.run(["put", "DB_URL"], input); expect([why, r.code, r.out, state(), told(r.out, SECRET, line)]).toEqual([why, 2, expect.stringMatching(/^stop: .*: nothing is taken\n$/), before, false]);
  }
  // one name and no more, and it is the one that is written
  for (const args of [[], ["DB_URL", "OTHER"], ["db"], ["../DB_URL"], [""]]) expect([args, v.run(["put", ...args], piece(line)).code, state()]).toEqual([args, 2, before]);
  expect([v.run(["put", "DB_URL"], piece(line)), state()]).toEqual([{ code: 0, out: "DB_URL\n" }, [["DB_URL"], SECRET]]);
  // bytes are counted, not letters, and a long one is whole
  const long = "ü€😀 a=b\t'\"$x` \xff".repeat(4_000), big = piece(Buffer.concat([Buffer.from("LONG=" + long), Buffer.from([0xff, 0xc3, 10])]));
  expect(v.run(["put", "LONG"], big, { LC_ALL: "C.UTF-8" })).toEqual({ code: 0, out: "LONG\n" }); expect(Buffer.compare(readFileSync(join(v.at, "LONG")), Buffer.concat([Buffer.from(long), Buffer.from([0xff, 0xc3])]))).toBe(0);
}, 120_000);

test.skipIf(!Bun.which("openssl"))("one piece: the gate takes no key of what is cut, too long, of another sum or not one line; the old key stays, and no part of it is told", () => {
  const g = gate("stop", { all: "a.example.com\nb.example.com\n" }), line = `Bearer ${SECRET}\n`, state = () => [readdirSync(join(g.at_, "keys")), g.at("keys/a.example.com"), g.at("values"), g.at("key-names")]; expect(g.key("a.example.com", "X-Key", OLD + "\n").code).toBe(0); const before = state();
  for (const name of ["a.example.com", "b.example.com"]) for (const [why, input] of name[0] === "a" ? wrongs(line) : wrongs(line).slice(-28)) {
    const r = g.run(["put-key", name, "X-Key"], input); expect([why, r.code, r.out, state(), told(r.out, SECRET, line)]).toEqual([why, 2, expect.stringMatching(/^mission-gate: stop: .*: nothing is taken\n$/), before, false]);
  }
  expect(g.run(["put-key", "a.example.com", "X-Key"], piece(line))).toEqual({ code: 0, out: "mission-gate: requests to a.example.com get the key\n" }); expect(state()).toEqual([["a.example.com"], "X-Key\n" + line, "a.example.com " + line, "a.example.com\n"]);
}, 120_000);

test.skipIf(both)("one piece: no part of a value or a key, no count and no sum is in the words of a program, in its environment or in the output; a fault that tells one is seen", () => {
  const faults = ["", `echo "$line" >&2`, 'echo "${line:4:12}"', `env true "$line"`, 'echo "sum ${BASH_REMATCH[2]}"', 'echo "${BASH_REMATCH[1]} bytes"', `printf %s "$line" | base64`, `export line; env true`, `set -x`, `printf %s "$line" | cat >&2`];
  for (const [what, line] of [["values", `DB_URL=${SECRET}\n`], ["gate", `Bearer ${SECRET}\n`]] as const) for (const fault of faults) for (const loud of fault ? [""] : ["", "xtrace:verbose"]) {
    const text = readFileSync(join(DIR, what), "utf8"), file = join(folder(), "it"); expect(text.split("\n  # it is whole\n").length).toBe(2); writeFileSync(file, text.replace("  # it is whole\n", () => "  " + fault + "\n"));
    const tell = (loud ? { SHELLOPTS: loud } : {}) as Record<string, string>; let r: { code: number | null; out: string }, w: ReturnType<typeof watched>, got: string;
    if (what === "values") { const v = values(undefined, file); w = watched(); r = v.run(["put", "DB_URL"], piece(line), { PATH: w.PATH, ...tell }); got = readFileSync(join(v.at, "DB_URL"), "utf8"); }
    else { const g = gate("stop", { all: "a.example.com\n" }, file); w = watched(g.bin); r = g.run(["put-key", "a.example.com", "X-Key"], piece(line), { PATH: w.PATH, ...tell }); got = g.at("values"); }
    expect([what, fault, loud, r.code, got.includes(SECRET), w.log().includes("/mktemp "), told(r.out + w.log(), SECRET, line)]).toEqual([what, fault, loud, 0, true, true, fault !== ""]);
  }
}, 120_000);

/** runs it with a new file that is a pipe, takes some of what is written, and ends it with no word while it writes. then: what comes after */
async function killed(file: string, args: string[], input: Buffer, env: Record<string, string>, at: string, begins: string) {
  const bin = folder(); script(join(bin, "mktemp"), `f=$(${Bun.which("mktemp")} "$@"); rm -f "$f"; mkfifo -m 600 "$f"; echo "$f"\n`);
  const p = spawn("bash", [file, ...args], { env: { ...env, PATH: bin + ":" + env.PATH }, stdio: ["pipe", "ignore", "ignore"] }), gone = new Promise<string | null>((done) => p.on("exit", (_, s) => done(s))); p.stdin.on("error", () => {}); p.stdin.end(input);
  const half = () => readdirSync(at).filter((f) => f.startsWith(begins) && statSync(join(at, f), { throwIfNoEntry: false })?.isFIFO()); for (let i = 0; i < 400 && !half().length; i++) await Bun.sleep(25);
  const f = openSync(join(at, half()[0]!), constants.O_RDONLY | constants.O_NONBLOCK); let some = 0; const b = Buffer.alloc(100);
  for (let i = 0; i < 400 && !some; i++) { try { some = readSync(f, b); } catch {} if (!some) await Bun.sleep(25); }
  p.kill("SIGKILL"); const how = await gone; closeSync(f); return { how, some: some > 0, half: half().length };
}

const LONG = "x".repeat(90_000);

test.skipIf(!memory)("one piece: a put that is killed while it writes, or before its last step, leaves the old value whole; the next word takes away what is half", async () => {
  const v = values(), env = { PATH: process.env.PATH!, HOME: "/nonexistent", MISSION_VALUES: v.at }, old = () => [v.run(["names"]).out, readFileSync(join(v.at, "DB_URL"), "utf8")]; v.put("DB_URL", OLD);
  for (const next of [["put", "OTHER"], ["forget", "OTHER"]]) {
    expect(await killed(join(DIR, "values"), ["put", "DB_URL"], piece("DB_URL=" + LONG + "\n"), env, v.at, ".new.")).toEqual({ how: "SIGKILL", some: true, half: 1 }); expect(old()).toEqual(["DB_URL\n", OLD]);
    expect(v.run(next, next[0] === "put" ? piece("OTHER=x\n") : "").code).toBe(0); expect(readdirSync(v.at).filter((f) => f.startsWith("."))).toEqual([]); v.run(["forget", "OTHER"]);
  }
  const bin = folder(), real = Bun.which("mv"), put = () => v.put("DB_URL", "new", { PATH: bin + ":" + process.env.PATH }).code;
  script(join(bin, "mv"), "kill -KILL $PPID\n"); expect(put()).not.toBe(0); expect(old()).toEqual(["DB_URL\n", OLD]);
  script(join(bin, "mv"), `${real} "$@"; kill -KILL $PPID\n`); expect(put()).not.toBe(0); expect(old()).toEqual(["DB_URL\n", "new"]);
  // one that cannot be written leaves the old one too; when the last step fails or is killed, that is not sure, and it says so
  const by = { PATH: bin + ":" + process.env.PATH }, unsure = { code: 3, out: "nothing says whether DB_URL changed: look at the names\n" };
  script(join(bin, "mv"), "exit 1\n"); script(join(bin, "mktemp"), "exit 1\n"); expect(v.put("DB_URL", "newer", by)).toEqual({ code: 2, out: "stop: DB_URL could not be written: it is as it was\n" }); rmSync(join(bin, "mktemp")); expect(v.put("DB_URL", "newer", by)).toEqual(unsure); expect([old(), readdirSync(v.at)]).toEqual([["DB_URL\n", "new"], ["DB_URL"]]);
  script(join(bin, "mv"), `${real} "$@"; kill -KILL $$\n`); expect(v.put("DB_URL", "newer", by)).toEqual({ code: 3, out: expect.stringContaining(unsure.out) }); expect([old(), readdirSync(v.at)]).toEqual([["DB_URL\n", "newer"], ["DB_URL"]]);
  script(join(bin, "rm"), `[[ "$*" == *DB_URL* ]] || exec ${Bun.which("rm")} "$@"; ${Bun.which("rm")} "$@"; kill -KILL $$\n`); expect(v.run(["forget", "DB_URL"], "", by)).toEqual({ code: 3, out: expect.stringContaining(unsure.out) }); expect(readdirSync(v.at)).toEqual([]);
  v.put("DB_URL", "x"); expect(v.run(["forget", "DB_URL", "no-name"])).toEqual({ code: 2, out: "stop: not a name: nothing is changed\n" }); expect(readdirSync(v.at)).toEqual(["DB_URL"]);
}, 60_000);

test.skipIf(!Bun.which("openssl"))("one piece: a key that is killed while it is written leaves the old key whole; the next word takes away what is half", async () => {
  const g = gate("stop", { all: "a.example.com\n" }), old = "X-Key\n" + OLD + "\n", key = () => g.at("keys/a.example.com"); g.key("a.example.com", "X-Key", OLD + "\n");
  expect(await killed(join(DIR, "gate"), ["put-key", "a.example.com", "X-Other"], piece(LONG + "\n"), g.env, g.at_, ".key.")).toEqual({ how: "SIGKILL", some: true, half: 1 }); expect([key(), readdirSync(join(g.at_, "keys"))]).toEqual([old, ["a.example.com"]]);
  expect(g.run(["again"]).code).toBe(0); expect([key(), readdirSync(g.at_).filter((f) => f.startsWith(".")), g.at("values")]).toEqual([old, [], "a.example.com " + OLD + "\n"]);
  const real = Bun.which("mv")!, mv = (then: string) => script(join(g.bin, "mv"), `[[ "$*" == *.key.* ]] || exec ${real} "$@"; ${then}\n`);
  mv("kill -KILL $PPID"); expect(g.key("a.example.com", "X-Key", "new\n").code).not.toBe(0); expect(key()).toBe(old);
  mv(real + ` "$@"; kill -KILL $PPID`); expect(g.key("a.example.com", "X-Key", "new\n").code).not.toBe(0); expect(key()).toBe("X-Key\nnew\n");
}, 60_000);

test("one piece: the two helpers read it with the same words", () => {
  const [a, b] = ["values", "gate"].map((f) => /\n(# The one form[^]*?\n}\n)/.exec(readFileSync(join(DIR, f), "utf8"))?.[1]); expect(a).toContain("piece() {"); expect(b).toBe(a);
});

test("one piece: run makes it of the line on stdin, and not of what is cut or has a zero byte", () => {
  const m = machine(), line = `DB_URL=${SECRET} ü\n`; expect(m.run(["piece"], line)).toEqual({ code: 0, out: piece(line).toString() }); expect(m.seen()).toEqual([]);
  for (const t of ["", "DB_URL=" + SECRET, `DB_URL=\0${SECRET}\n`]) { const r = m.run(["piece"], t); expect([t.length, r.code, told(r.out, SECRET, line)]).toEqual([t.length, 2, false]); }
});

/** the words that container/run gives to the engine, run here: the helper is a copy with these folders in place of the container's */
function called(m: ReturnType<typeof machine>, args: string[], input: Buffer, what: string, places: Record<string, string>, path = "/usr/local/bin:/usr/bin:/bin") {
  m.run(args); const all = m.seen(), words = all.slice(all.indexOf("/usr/bin/env")), file = "/usr/local/bin/mission-" + what, copy = join(folder(), "mission-" + what); expect([words.slice(0, 4), words[4]]).toEqual([CLEAN, file]);
  let text = readFileSync(join(DIR, what), "utf8"); for (const [a, b] of Object.entries(places)) text = text.replaceAll(a, b); writeFileSync(copy, text); chmodSync(copy, 0o755);
  words[2] = "PATH=" + path; words[4] = copy; const r = spawnSync(words[0]!, words.slice(1), { encoding: "utf8", input, env: { PATH: "/nowhere", HOME: "/nowhere", MISSION_VALUES: "/nowhere", MISSION_GATE: "/nowhere", BASH_ENV: "/nowhere" } }); return { code: r.status, out: r.stdout + r.stderr };
}

test.skipIf(both)("one piece: in the way it is called, by its full path and with an environment of its own, a value and a key get in", () => {
  const v = values(), m = machine({ GATE: "/lists" }), lists = { "/run/mission-values": v.at }, line = `DB_URL=${SECRET}\n`;
  expect(called(m, ["values", "DB_URL"], piece(line), "values", lists)).toEqual({ code: 0, out: "DB_URL\n" }); expect(readFileSync(join(v.at, "DB_URL"), "utf8")).toBe(SECRET);
  expect(called(m, ["values", "DB_URL"], piece(line).subarray(0, -1), "values", lists)).toEqual({ code: 2, out: "stop: it is cut short: nothing is taken\n" });
  expect(m.run(["values"]).code).toBe(2);
  const g = gate("stop", { all: "a.example.com\n" }), at = { "/run/mission-gate": g.at_, "/etc/mission-gate": g.lists }, path = g.bin + ":/usr/local/bin:/usr/bin:/bin";
  expect(called(m, ["put-key", "a.example.com", "X-Key"], piece(SECRET + "\n"), "gate", at, path)).toEqual({ code: 0, out: "mission-gate: requests to a.example.com get the key\n" }); expect(g.at("values")).toBe(`a.example.com ${SECRET}\n`);
  expect(called(m, ["gate", "names"], Buffer.alloc(0), "gate", at, path)).toEqual({ code: 0, out: "a.example.com\n" });
});

test.skipIf(!Bun.which("openssl"))("one piece: names tells what the gate that runs has, not the files there, and key says yes only when that gate has taken it", () => {
  const g = gate("stop", { all: "a.example.com\nb.example.com\n" }, quick("gate")), names = () => { const r = g.run(["names"]); return [r.code, r.out]; };
  g.run(["again"]); expect(names()).toEqual([0, ""]); expect(g.key("a.example.com", "X-Key", "made-up\n").code).toBe(0); expect(names()).toEqual([0, "a.example.com\n"]);
  // a file that no part has read is no name
  writeFileSync(join(g.at_, "keys/b.example.com"), "X-Key\nmade-up\n"); expect(names()).toEqual([0, "a.example.com\n"]);
  // to forget it takes also one that is stored and not in use, and is done when it is not there
  for (let i = 0; i < 2; i++) expect([g.run(["forget", "b.example.com"]).code, g.has("keys/b.example.com"), names()]).toEqual([0, false, [0, "a.example.com\n"]]);
  // one part still runs with what was before
  for (const part of ["way", "keys"]) {
    const was = g.at(part + ".said"); g.says(part, was); const r = g.key("b.example.com", "X-Key", "made-up\n"); expect([part, r.code, r.out]).toEqual([part, 2, expect.stringContaining("it is not known if the gate that runs has taken it")]); expect(names()).toEqual([0, "a.example.com\n"]);
    rmSync(join(g.d, "answers", part)); expect(names()).toEqual([0, "a.example.com\nb.example.com\n"]); expect(g.run(["forget", "b.example.com"]).code).toBe(0); expect(names()).toEqual([0, "a.example.com\n"]);
  }
  g.says("keys", ""); expect(names()).toEqual([2, "mission-gate: stop: the part with the keys does not answer: it is not known which name has a key\n"]); g.says("way", ""); expect(names()).toEqual([2, "mission-gate: stop: the gate does not answer: it is not known which name has a key\n"]);
  for (const p of ["way", "keys"]) rmSync(join(g.d, "answers", p)); expect(g.run(["forget"]).code).toBe(0); expect(names()).toEqual([0, ""]);
  // no gate runs: it takes no key and says no names
  rmSync(join(g.at_, "pid")); expect(names()).toEqual([2, "mission-gate: stop: the gate does not answer: it is not known which name has a key\n"]); const r = g.key("a.example.com", "X-Key", "made-up\n"); expect([r.code, r.out, readdirSync(join(g.at_, "keys"))]).toEqual([2, "mission-gate: stop: the gate does not run yet: nothing is taken\n", []]);
}, 60_000);

test("one piece: a reader that fails is a refusal, also when a whole piece came before it", () => {
  const bin = folder(), m = machine(), v = memory ? values() : null, g = Bun.which("openssl") ? gate("stop", { all: "a.example.com\n" }) : null, line = "DB_URL=made-up\n"; script(join(bin, "head"), `${Bun.which("head")} "$@"; exit 1\n`);
  if (v) { v.put("DB_URL", OLD); expect([v.run(["put", "DB_URL"], piece(line), { PATH: bin + ":" + process.env.PATH }), readFileSync(join(v.at, "DB_URL"), "utf8")]).toEqual([{ code: 2, out: "stop: it could not be read to its end: nothing is taken\n" }, OLD]); }
  if (g) expect([g.run(["put-key", "a.example.com", "X-Key"], piece("made-up\n"), { PATH: bin + ":" + g.env.PATH }), existsSync(join(g.at_, "keys"))]).toEqual([{ code: 2, out: "mission-gate: stop: it could not be read to its end: nothing is taken\n" }, false]);
  writeFileSync(join(m.d, "bin/head"), readFileSync(join(bin, "head"))); chmodSync(join(m.d, "bin/head"), 0o755); expect(m.run(["piece"], line)).toEqual({ code: 2, out: "stop: it could not be read to its end\n" });
});

test.skipIf(both)("one piece: no program gets a value by its environment, whatever the caller has set or exported", () => {
  for (const what of ["values", "gate", "run"] as const) for (const fault of [false, true]) {
    const real = readFileSync(join(DIR, what), "utf8"), bare = real.replace(/^\{ set \+axv; \} 2>\/dev\/null/m, ":").replace(/(^ *|; )export -n [a-z ]+$/m, "$1:"); expect(bare).not.toMatch(/set \+axv|export -n/); expect(real).toMatch(/^\{ set \+axv; \} 2>\/dev\/null/m);
    const text = fault ? bare : real, file = join(folder(), what), line = `DB_URL=${SECRET}\n`; writeFileSync(file, text);
    // every word that the script sets, as a variable of the caller; and a shell that exports all it sets
    const set = Object.fromEntries([...new Set([...real.matchAll(/(?:^|[\s;(])([a-z][a-z0-9_]*)=/g), ...real.matchAll(/(?:read -r(?: -d '')?|local|for) ([a-z]+)/g)].map((x) => x[1]!))].map((n) => [n, "made-up"])); expect(Object.keys(set)).toContain(what === "run" ? "l" : "line");
    for (const more of [set, { SHELLOPTS: "allexport" }]) {
      let w: ReturnType<typeof watched>, r: { code: number | null; out: string };
      if (what === "values") { const v = values(undefined, file); w = watched(); r = v.run(["put", "DB_URL"], piece(line), { ...more, PATH: w.PATH }); }
      else if (what === "gate") { const g = gate("stop", { all: "a.example.com\n" }, file); w = watched(g.bin); r = g.run(["put-key", "a.example.com", "X-Key"], piece(SECRET + "\n"), { ...more, PATH: w.PATH }); }
      else { const m = machine(); w = watched(); const p = spawnSync("bash", [file, m.file, "piece"], { encoding: "utf8", input: line, env: { ...more, PATH: w.PATH, HOME: m.d } }); r = { code: p.status, out: "" }; expect(p.stdout).toBe(piece(line).toString()); }
      expect([what, fault, Object.keys(more).length, r.code, told(r.out + w.log(), SECRET, what === "gate" ? SECRET + "\n" : line)]).toEqual([what, fault, Object.keys(more).length, 0, fault]);
    }
  }
}, 120_000);

test("one piece: run takes one line of a length that a program can start with, and one name", () => {
  const m = machine({ GATE: "/lists" }), line = (n: number) => `DB_URL=${"x".repeat(n)}\n`; expect(m.run(["piece"], line(100_000))).toEqual({ code: 0, out: piece(line(100_000)).toString() });
  for (const [t, why] of [["A=1\nB=2\n", "more than one line"], ["A=1\n\n", "more than one line"], [line(100_400), "too long"], [line(2_000_000), "too long"]] as const) expect(m.run(["piece"], t)).toEqual({ code: 2, out: expect.stringContaining(why) });
  for (const args of [["values"], ["values", "DB_URL", "OTHER"], ["put-key", "a.example.com"], ["put-key", "a.example.com", "X-Key", "more"]]) expect([args, m.run(args, piece("A=1\n")).code, m.seen()]).toEqual([args, 2, []]);
  // the word of before is no word any more: an image from before does not know the new one
  expect([m.run(["key", "a.example.com", "X-Key"], piece("x\n")).code, m.seen()]).toEqual([2, []]);
});

test.skipIf(!memory)("one piece: a value that no program could start with is refused; the longest that is taken starts one", () => {
  const v = values(), name = "A".repeat(255); expect(v.put(name, "ü".repeat(50_000)).code).toBe(0); expect(v.run(["run", "bash", "-c", `printf %s "\${${name}}" | wc -c`])).toEqual({ code: 0, out: "100000\n" });
  expect(v.put("DB_URL", "ü".repeat(50_000) + "x")).toEqual({ code: 2, out: "stop: the value has more than 100000 bytes: nothing is taken\n" }); expect(v.run(["names"]).out).toBe(name + "\n");
});

const later = (file: string, args: string[], input: Buffer | null, env: Record<string, string>) => { const p = spawn("bash", [file, ...args], { env, stdio: ["pipe", "pipe", "pipe"] }); let out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (x) => { out += x; }); p.stdin.on("error", () => {}); if (input) p.stdin.end(input); return new Promise<{ code: number | null; out: string }>((done) => p.on("close", (code) => { p.stdin.destroy(); done({ code, out }); })); };

test.skipIf(both)("one piece: two writers at once: each is whole, and the gate has both keys", async () => {
  const v = values(), env = { PATH: process.env.PATH!, HOME: "/nonexistent", MISSION_VALUES: v.at }, long = ["a", "b"].map((x) => x.repeat(80_000));
  for (let i = 0; i < 5; i++) { const all = await Promise.all(long.map((x) => later(join(DIR, "values"), ["put", "DB_URL"], piece(`DB_URL=${x}\n`), env))); expect(all).toEqual(Array(2).fill({ code: 0, out: "DB_URL\n" })); expect(long).toContain(readFileSync(join(v.at, "DB_URL"), "utf8")); expect(readdirSync(v.at)).toEqual(["DB_URL"]); }
  const g = gate("stop", { all: ".example.com\n" }), names = ["a", "b", "c"].map((x) => x + ".example.com"), got = await Promise.all(names.map((n) => later(join(DIR, "gate"), ["put-key", n, "X-Key"], piece(`key of ${n}\n`), g.env)));
  expect(got.map((r) => r.code)).toEqual([0, 0, 0]); expect(g.run(["names"])).toEqual({ code: 0, out: names.join("\n") + "\n" }); expect(g.at("values")).toBe(names.map((n) => `${n} key of ${n}\n`).join(""));
}, 60_000);

test.skipIf(both)("one piece: a change has an end: what is in the way, does not answer or does not come to its end is refused, or said as not known", async () => {
  const v = values(undefined, quick("values")), g = gate("stop", { all: "a.example.com\n" }, quick("gate")), env = { PATH: process.env.PATH!, HOME: "/nonexistent", MISSION_VALUES: v.at }, file = (what: string) => quick(what), t0 = Date.now();
  // an input that is whole, and does not end
  for (const [f, args, e, line] of [[file("values"), ["put", "DB_URL"], env, "DB_URL=x\n"], [file("gate"), ["put-key", "a.example.com", "X-Key"], g.env, "x\n"]] as const) {
    const p = spawn("bash", [f, ...args], { env: e, stdio: ["pipe", "ignore", "pipe"] }); let err = ""; p.stderr.on("data", (x) => { err += x; }); p.stdin.write(piece(line)); const code = await new Promise((done) => p.on("exit", done)); p.stdin.destroy(); expect([code, err]).toEqual([2, expect.stringContaining("could not be read to its end")]);
  }
  // another change holds the lock
  for (const [lock, run] of [[v.at, () => v.put("DB_URL", "x")], [join(g.at_, "lock"), () => g.key("a.example.com", "X-Key", "x\n")], [join(g.at_, "lock"), () => g.run(["names"])], [join(g.at_, "lock"), () => g.run(["forget"])]] as const) {
    g.run(["again"]); const h = spawn("bash", ["-c", `exec 9<"${lock}"; flock 9; echo; exec sleep 60`], { stdio: ["ignore", "pipe", "ignore"] }); await new Promise((done) => h.stdout.once("data", done)); const r = run(); h.kill("SIGKILL"); expect([r.code, r.out]).toEqual([2, expect.stringMatching(/another change .*does not end: nothing is changed/)]);
  }
  expect([v.run(["names"]).out, readdirSync(join(g.at_, "keys"))]).toEqual(["", []]);
  // the settings are not looked at in time: those from before stay
  const was = g.at("haproxy.cfg"); script(join(g.bin, "haproxy"), "exec sleep 60\n"); const slow = g.run(["again"]); expect([slow.code, slow.out, g.at("haproxy.cfg")]).toEqual([2, expect.stringContaining("goes on with those from before"), was]);
  // nor is a certificate made in time: the gate's own, and the one for the names with a key
  for (const slow of ["ca.key", "own.key"]) {
    const h = gate("stop", { all: "a.example.com\n" }, quick("gate", 4)); script(join(h.bin, "openssl"), `[[ "$*" != *"-keyout "*/${slow}* ]] || exec sleep 60; exec ${Bun.which("openssl")} "$@"\n`);
    const r = h.key("a.example.com", "X-Key", "x\n"); expect([slow, r.code, r.out, h.has("keys.cfg")]).toEqual([slow, 2, expect.stringContaining("could not be made, or not in time"), false]);
  }
  expect(Date.now() - t0).toBeLessThan(50_000);
}, 90_000);

test.skipIf(!memory)("one piece: the pipe of the README ends, also when the line is there and its writer does not close", async () => {
  const v = values(undefined, quick("values", 4)), m = machine(), run = join(folder(), "run"), text = readFileSync(join(DIR, "run"), "utf8"), short = text.replace("timeout --foreground 30 head", "timeout --foreground 1 head"); expect(short).not.toBe(text); writeFileSync(run, short); v.put("DB_URL", OLD);
  // the engine runs the helper here, with this folder
  const helper = join(folder(), "helper"); writeFileSync(helper, readFileSync(quick("values", 4), "utf8").replaceAll("/run/mission-values", v.at)); script(join(m.d, "bin/podman"), `shift 3; a=("$@"); a[2]="PATH=$PATH"; a[4]="${helper}"; exec "\${a[@]:0:4}" bash "\${a[@]:4}"\n`);
  const pipe = async (close: boolean, line: string) => { const p = spawn("bash", ["-c", 'set -o pipefail; bash "$1" "$2" piece | bash "$1" "$2" values DB_URL', "x", run, m.file], { env: { PATH: join(m.d, "bin") + ":" + process.env.PATH, HOME: m.d }, stdio: ["pipe", "pipe", "pipe"] }); let out = ""; for (const s of [p.stdout, p.stderr]) s.on("data", (x) => { out += x; }); if (close) p.stdin.end(line); else p.stdin.write(line); const code = await new Promise((done) => p.on("close", done)); p.stdin.destroy(); return { code, out, now: readFileSync(join(v.at, "DB_URL"), "utf8") }; };
  const t0 = Date.now(), open = await pipe(false, "DB_URL=new\n"); expect([open.code, open.now]).toEqual([2, OLD]); expect(open.out).toContain("stop: it could not be read to its end\n"); expect(Date.now() - t0).toBeLessThan(10_000);
  expect(await pipe(true, "DB_URL=new\n")).toEqual({ code: 0, out: "DB_URL\n", now: "new" });
}, 30_000);

test.skipIf(!Bun.which("openssl"))("one piece: a file that could not be searched is not one with nothing in it: the folder in use stays, and the names are not known", () => {
  const g = gate("stop", { all: "a.example.com\n" }), real = Bun.which("grep"); expect(g.key("a.example.com", "X-Key", "x\n").code).toBe(0); whole(g);
  script(join(g.bin, "grep"), `[[ "$*" != *"/set/way."* ]] || exit 2; exec ${real} "$@"\n`); expect(g.run(["names"])).toEqual({ code: 0, out: "a.example.com\n" }); whole(g);
  script(join(g.bin, "grep"), `[[ "$1" != -xF ]] || exit 2; exec ${real} "$@"\n`); expect(g.run(["names"])).toEqual({ code: 2, out: "mission-gate: stop: the two answers could not be compared: it is not known which name has a key\n" });
  // a folder that the settings do not name goes
  rmSync(join(g.bin, "grep")); mkdirSync(join(g.at_, "set/way.0")); expect(g.run(["names"]).code).toBe(0); expect(existsSync(join(g.at_, "set/way.0"))).toBe(false); whole(g);
});

test.skipIf(!Bun.which("openssl"))("one piece: an answer counts only when the request went well and it has its form", () => {
  const g = gate("stop", { all: "a.example.com\n" }, quick("gate")); expect(g.key("a.example.com", "X-Key", "x\n").code).toBe(0); expect(g.run(["names"])).toEqual({ code: 0, out: "a.example.com\n" }); const good = g.at("way.said");
  for (const t of ["hello\n", "", "a.example.com\n", good.slice(1), good.replace("\n", " "), good + "<html>\n", good.toUpperCase()]) { g.says("way", t); expect([t, g.run(["names"]).code]).toEqual([t, 2]); }
  rmSync(join(g.d, "answers/way")); expect(g.run(["names"]).code).toBe(0); writeFileSync(join(g.d, "fails"), ""); expect(g.run(["names"]).out).toContain("not known"); expect(g.key("a.example.com", "X-Key", "x\n")).toEqual({ code: 2, out: expect.stringContaining("it is not known if") });
}, 60_000);

/** the settings that are at their place now: each part's are whole, of one folder, and its answer is what it runs with */
function whole(g: ReturnType<typeof gate>) {
  for (const cfg of ["haproxy.cfg", "keys.cfg"]) {
    if (!g.has(cfg)) continue; const dir = g.folderOf(cfg), text = g.at(cfg), files = [...text.matchAll(/(\/[^\s()]*\/set\/[^\s()]+)/g)].map((x) => x[1]!); expect(files.length).toBeGreaterThan(3); for (const f of files) expect([cfg, f, f.startsWith(dir + "/") && existsSync(f)]).toEqual([cfg, f, true]);
    const said = readFileSync(join(dir, "said"), "utf8").split("\n"), names = said.slice(1).filter(Boolean); expect(said[0]).toBe(dir.split(".").at(-1)!); expect([cfg, readFileSync(join(dir, "key-names"), "utf8").split("\n").filter(Boolean)]).toEqual([cfg, names]);
    if (cfg === "keys.cfg") { expect(readFileSync(join(dir, "values"), "utf8").trim().split("\n").map((l) => l.split(" ")[0])).toEqual(names); expect([...text.matchAll(/-m str (\S+) }$/gm)].map((x) => x[1]).filter((x) => x!.includes("."))).toEqual(names); }
  }
}
test.skipIf(!Bun.which("openssl"))("one piece: a forget that is killed at any step leaves settings that are of one folder, and the key can be sent again", async () => {
  const g = gate("stop", { all: "a.example.com\nb.example.com\n" }), names = ["a.example.com", "b.example.com"]; for (const n of names) expect(g.key(n, "X-Key", "key of " + n + "\n").code).toBe(0); whole(g);
  // each program it starts counts, and the one with the number that is asked for ends the gate's shell
  const bin = folder(); for (const p of ["cat", "curl", "flock", "grep", "haproxy", "ls", "mkdir", "mv", "od", "openssl", "paste", "pkill", "rm", "sed", "tr"]) script(join(bin, p), `echo ${p} >>"${bin}/ran"; mapfile -t r <"${bin}/ran"; [ \${#r[@]} -lt "$(<"${bin}/n")" ] || kill -KILL "$(<"${bin}/pid")"; exec ${Bun.which(p, { PATH: g.env.PATH })} "$@"\n`);
  let steps = 0, done = false; for (; steps < 200 && !done; steps++) {
    writeFileSync(join(bin, "n"), steps + 1 + "\n"); writeFileSync(join(bin, "ran"), ""); const r = spawnSync("bash", ["-c", `echo $$ >"${bin}/pid"; exec bash "${join(DIR, "gate")}" forget a.example.com`], { env: { ...g.env, PATH: bin + ":" + g.env.PATH }, encoding: "utf8" }); done = r.status === 0; expect([steps, r.signal ?? r.status]).toEqual([steps, done ? 0 : "SIGKILL"]); whole(g);
    const again = g.key("a.example.com", "X-Key", "key of a.example.com\n"); expect([steps, again.code, g.at("values")]).toEqual([steps, 0, names.map((n) => `${n} key of ${n}\n`).join("")]); whole(g);
  }
  expect(done).toBe(true); expect(steps).toBeGreaterThan(20);
}, 240_000);

const size = (count: number, bytes: number) => Array.from({ length: count }, (_, i) => { const end = `.${"x".repeat(20)}.example.com`, n = Math.floor(bytes / count) - 1; return String(i).padStart(n - end.length, "0") + end; });
test.skipIf(!Bun.which("openssl"))("one piece: the names with a key have a limit, and a key that is there can always be changed", () => {
  const names = size(200, 12_000), g = gate("stop", { all: ".example.com\n" }); g.run(["again"]); expect(names.join("\n").length + 1).toBe(12_000); for (const n of names) writeFileSync(join(g.at_, "keys", n), "X-Key\nold\n");
  expect(g.key("a.example.com", "X-Key", "new\n")).toEqual({ code: 2, out: "mission-gate: stop: there are too many names with a key: nothing is taken\n" }); expect(g.key(names[7]!, "X-Key", "new\n").code).toBe(0); expect(g.at("values")).toContain(names[7] + " new\n");
  expect(g.run(["forget", names[0]!]).code).toBe(0); expect(g.key("a.example.com", "X-Key", "new\n").code).toBe(0);
  // a name that is on no list now has no place in it, also before "again"
  const h = gate("stop", { all: names.join("\n") + "\n" }); h.run(["again"]); for (const n of names) writeFileSync(join(h.at_, "keys", n), "X-Key\nold\n"); const other = "z" + names[0]!.slice(1);
  h.put("names/all", [...names, other].join("\n") + "\n"); expect(h.key(other, "X-Key", "new\n").out).toContain("too many names"); h.put("names/all", [...names.slice(1), other].join("\n") + "\n"); expect(h.key(other, "X-Key", "new\n").code).toBe(0); expect(h.at("key-names").split("\n").filter(Boolean).sort()).toEqual([...names.slice(1), other].sort());
}, 60_000);

/** needs HAProxy itself: it is in the image, not on every machine. The real service is a made-up one here, with no certificate */
test.skipIf(!Bun.which("haproxy") || !Bun.which("openssl") || !Bun.which("curl"))("one piece: the real HAProxy: a request has the new key and no more the old one, and the names are what runs", async () => {
  const port = () => { const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }), p = s.port; s.stop(true); return String(p); }, web = port(), service = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (r) => { const say = "key: " + r.headers.get("x-key"); if (!r.url.endsWith("/long")) return new Response(say); let t: ReturnType<typeof setInterval>; return new Response(new ReadableStream({ start(c) { t = setInterval(() => { try { c.enqueue(new TextEncoder().encode(say + "\n")); } catch { clearInterval(t); } }, 50); }, cancel() { clearInterval(t); } })); } }); ends.push(() => { void service.stop(true); });
  let text = readFileSync(join(DIR, "gate"), "utf8"); const file = join(folder(), "gate");
  for (const [a, b] of [["most=60", "most=15"], ["127.0.0.1:10080", "127.0.0.1:" + web], ["127.0.0.1:10443", "127.0.0.1:" + port()], ["do-resolve(txn.ip,net,ipv4) var(txn.name)\n  http-request", "set-var(txn.ip) str(192.0.2.1)\n  http-request"], ["  http-request set-dst var(txn.ip)\n", ""], ["server any 0.0.0.0:443 ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni var(txn.name) alpn h2,http/1.1", "server any 127.0.0.1:" + service.port], ["server any 0.0.0.0:80\n", "server any 127.0.0.1:" + service.port + "\n"]] as const) { expect([a, text.includes(a)]).toEqual([a, true]); text = text.replaceAll(a, b); }
  writeFileSync(file, text); const g = gate("stop", { all: ".example.com\n" }, file); for (const p of ["haproxy", "curl"]) rmSync(join(g.bin, p)); rmSync(join(g.at_, "pid")); script(join(g.bin, "dnsmasq"), "exec sleep 600\n");
  const told = join(g.d, "told"), up = Bun.spawn(["bash", file, "up"], { env: g.env, stdout: "ignore", stderr: Bun.file(told) }), names = () => { const r = g.run(["names"]); return [r.code, r.out]; }, A = "a.example.com", B = "b.example.com";
  const ask = async (name: string) => { try { return await (await fetch(`http://127.0.0.1:${web}/`, { headers: { Host: name, "X-Key": "of the caller" } })).text(); } catch { return "cut"; } }, key = (n: string, k: string) => later(file, ["put-key", n, "X-Key"], piece(k + "\n"), g.env);
  try {
    for (let i = 0; i < 200 && names()[0] !== 0; i++) await Bun.sleep(50); expect([names(), names()[0] === 0 ? "" : readFileSync(told, "utf8")]).toEqual([[0, ""], ""]); expect(await ask("example.org")).toContain("not on the list");
    for (const n of [A, B]) expect(await key(n, "old " + n)).toEqual({ code: 0, out: `mission-gate: requests to ${n} get the key\n` }); expect(names()).toEqual([0, A + "\n" + B + "\n"]); expect([await ask(A), await ask(B)]).toEqual(["key: old " + A, "key: old " + B]);
    // an answer that goes on and on: a changed key cuts the one of a name with a key, and not the one of a name with none
    const long = async (name: string) => { const r = (await fetch(`http://127.0.0.1:${web}/long`, { headers: { Host: name, "X-Key": "of the caller" } })).body!.getReader(), s = { text: "", cut: false, stop: () => r.cancel().catch(() => {}) }; void (async () => { try { for (;;) { const x = await r.read(); if (x.done) break; s.text += new TextDecoder().decode(x.value); } } catch {} s.cut = true; })(); return s; };
    const withKey = await long(A), other = await long("c.example.com"); for (let i = 0; i < 100 && !(withKey.text && other.text); i++) await Bun.sleep(50); expect([withKey.text.split("\n")[0], other.text.split("\n")[0], withKey.cut, other.cut]).toEqual(["key: old " + A, "key: of the caller", false, false]);
    expect((await key(A, "changed")).code).toBe(0); const had = other.text.length; for (let i = 0; i < 100 && !withKey.cut; i++) await Bun.sleep(20); await Bun.sleep(500); expect([withKey.cut, withKey.text.includes("changed"), other.cut, other.text.length > had]).toEqual([true, false, false, true]); await other.stop(); expect((await key(A, "old " + A)).code).toBe(0);
    // while it changes a request gets the old one, the new one or none; when it is said, only the new one
    for (let i = 1; i <= 3; i++) {
      let on = true; const seen = new Set<string>(), asking = (async () => { while (on) { seen.add(await ask(A)); await Bun.sleep(5); } })(); const r = await key(A, "new " + i); on = false; expect(r.code).toBe(0); const now = await Promise.all(Array.from({ length: 20 }, () => ask(A))); expect(new Set(now)).toEqual(new Set(["key: new " + i])); await asking;
      expect([...seen].filter((s) => s.startsWith("key: ") && s !== "key: new " + i && s !== (i === 1 ? "key: old " + A : "key: new " + (i - 1)))).toEqual([]); expect(await ask(B)).toBe("key: old " + B);
    }
    // a forget that is killed when it has its names: the part with the keys starts again, and what it says is what it does
    const cut = join(folder(), "gate"), stop = text.replace("again() { held; way;", "again() { held; kill -KILL $$; way;"); expect(stop).not.toBe(text); writeFileSync(cut, stop); expect((await later(cut, ["forget", A], null, g.env)).code).not.toBe(0);
    spawnSync("pkill", ["-KILL", "-f", "--", `haproxy .*-f ${g.at_}/keys.cfg$`]); for (let i = 0; i < 100 && names()[0] !== 0; i++) await Bun.sleep(50); expect(names()).toEqual([0, A + "\n" + B + "\n"]); expect([await ask(A), await ask(B)]).toEqual(["key: new 3", "key: old " + B]);
    expect((await key(A, "new 3")).code).toBe(0); expect([await ask(A), await ask(B)]).toEqual(["key: new 3", "key: old " + B]);
    expect(g.run(["forget", A]).code).toBe(0); expect(names()).toEqual([0, B + "\n"]); expect(await ask(A)).toBe("key: of the caller"); writeFileSync(join(g.at_, "keys", A), "X-Key\nmade-up\n"); expect(names()).toEqual([0, B + "\n"]); expect(g.run(["forget", A]).code).toBe(0);
    // the part that leads to the keys does not take its new settings
    const main = Number(g.at("pid")); process.kill(main, "SIGSTOP"); let r; try { r = await key(A, "late"); } finally { process.kill(main, "SIGCONT"); } expect([r.code, r.out]).toEqual([2, expect.stringContaining("it is not known if")]);
    for (let i = 0; i < 100 && names()[1] !== A + "\n" + B + "\n"; i++) await Bun.sleep(100); expect(names()).toEqual([0, A + "\n" + B + "\n"]); expect(await ask(A)).toBe("key: late");
    // the longest list of names that is taken
    expect(g.run(["forget"]).code).toBe(0); const many = size(200, 12_000); for (const n of many) writeFileSync(join(g.at_, "keys", n), "X-Key\nmany\n"); expect(await key(many[9]!, "one of many")).toEqual({ code: 0, out: `mission-gate: requests to ${many[9]} get the key\n` }); expect(names()).toEqual([0, many.join("\n") + "\n"]); expect([await ask(many[9]!), await ask(many[8]!)]).toEqual(["key: one of many", "key: many"]);
    expect(g.run(["forget"]).code).toBe(0); for (let i = 0; i < 100 && names()[1] !== ""; i++) await Bun.sleep(100); expect(names()).toEqual([0, ""]);
  } finally { up.kill("SIGTERM"); await up.exited; spawnSync("pkill", ["-KILL", "-f", "--", g.at_]); }
}, 180_000);
