// The builder's side of the login layer: the real installer and launcher, under another uid, with the services' folder
// shut to them. The codex here is a stand-in that says what it was given and what it can reach.
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locked } from "../login-layer/common.ts";
import { end, grant, release, setRoute, setup, start, verify } from "../login-layer/layer.ts";

const from = join(import.meta.dir, "../login-layer"),
  json = JSON.stringify,
  route = { project: "toy", mission: "one", role: "doer", login: "a", models: ["gpt-5.4"] };
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of undo.splice(0).toReversed()) await f();
});

const files = (d: string) =>
  readdirSync(d, { recursive: true, encoding: "utf8" })
    .filter((f) => lstatSync(join(d, f)).isFile())
    .toSorted()
    .map((f) => [f, readFileSync(join(d, f), "utf8")] as const);

function world() {
  const top = mkdtempSync(join(tmpdir(), "launch-")),
    services = join(top, "services"),
    side = join(top, "builder"),
    bin = join(top, "bin");
  undo.push(() => rmSync(top, { recursive: true, force: true }));
  mkdirSync(bin);
  // the running Bun can have another file name
  symlinkSync(process.execPath, join(bin, "bun"));
  // The operator's folder as prepare.sh leaves it, without the proxy binary.
  setup(services, [{ name: "a", provider: "codex" }]);
  for (const f of ["kit.ts", "layer.ts", "outcomes.ts", "common.ts", "control", "certificates.sh"]) copyFileSync(join(from, f), join(services, f));
  symlinkSync(process.execPath, join(services, "bun"));
  execFileSync("bash", [join(services, "certificates.sh")], { stdio: "pipe" });
  writeFileSync(join(services, "auth", "a.json"), json({ type: "codex", access_token: "made-up", refresh_token: "made-up", prefix: "a" }), { mode: 0o600 });
  writeFileSync(join(services, "blocked", "b"), "401", { mode: 0o600 });

  writeFileSync(
    join(bin, "codex"),
    `#!${process.execPath}
const { readFileSync, readdirSync } = require("node:fs"), { spawnSync } = require("node:child_process");
const services = ${json(services)}, tried = (f) => { try { f(); return "open"; } catch (e) { return e.code; } };
if (process.argv.includes("--wait")) { console.log(process.env.MISSION_ROUTE_KEY); await new Promise((r) => setTimeout(r, 60000)); }
const { MISSION_ROUTE_KEY: key, CODEX_HOME: home, CODEX_CA_CERTIFICATE: ca } = process.env;
const turn = async () => (await fetch(/base_url = "(.+)"/.exec(readFileSync(home + "/config.toml", "utf8"))[1] + "/responses", { method: "POST",
  tls: { ca: readFileSync(ca, "utf8") }, headers: { authorization: "Bearer " + key }, body: JSON.stringify({ model: "gpt-5.4", stream: true }) })).status;
console.log(JSON.stringify({ env: process.env, uid: process.getuid(), args: process.argv.slice(2), turn: key ? await turn() : 0,
  reach: ["", "auth/a.json", "internal", "management", "agents/one", "keys", "tickets/one", "blocked/b", "layer.key"].map((f) => tried(() => f === "" || f === "keys" ? readdirSync(services + "/" + f) : readFileSync(services + "/" + f))),
  operator: ["route", "clear", "grant", "end"].map((task) => spawnSync(services + "/control", [task, "one", "toy", "one", "doer", "a", "gpt-5.4"]).error?.code) }));
`,
    { mode: 0o700 },
  );
  const PATH = bin + ":/usr/bin:/bin";
  execFileSync("bash", [join(from, "prepare-builder.sh"), side], { env: { PATH }, stdio: "pipe" });

  const proxy = Bun.serve({
    tls: { key: readFileSync(join(services, "proxy.key")), cert: readFileSync(join(services, "proxy.pem")) },
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (req.url.includes("/usage-queue") ? Response.json([]) : new Response("data: {}\n\n")),
  });
  const layer = start(services, 0, proxy.port!);
  const stop = () => layer.stop(true);
  undo.push(() => proxy.stop(true), stop);

  const done = async (cmd: string[], input: string, env: Record<string, string> = {}) => {
    const child = Bun.spawn(cmd, { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe", env: { PATH, ...env } });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, out, err: err.trim() };
  };
  // Another uid. The services' folder is there and shut, as a 0700 folder of another account is.
  const box = ["bwrap", "--die-with-parent", "--unshare-user", "--uid", "4242", "--gid", "4242", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc",
    "--bind", side, side, "--perms", "0000", "--tmpfs", services, "--"];
  const launch = (args: string[], input = "", env = {}) => done([...box, join(side, "launch"), ...args], input, env);
  const control = (...args: string[]) => done([join(services, "control"), ...args], "");
  const give = (agent: string) => launch(["accept", agent], json(grant(services, agent, layer.port)));
  /** A session that stays: its key, and the stop that Paseo sends. */
  const open = async (agent: string) => {
    const child = Bun.spawn([join(side, "launch"), "run", agent, "app-server", "--wait"], { stdout: "pipe", stderr: "pipe", env: { PATH: "/usr/bin:/bin" } });
    undo.push(() => child.kill("SIGKILL"));
    const key = new TextDecoder().decode((await child.stdout.getReader().read()).value).trim();
    const stop = async () => {
      child.kill("SIGTERM");
      return { code: await child.exited, err: await new Response(child.stderr).text() };
    };
    return { key, stop };
  };
  const turn = async (key: string) =>
    (
      await fetch(layer.url + "v1/responses", {
        method: "POST",
        tls: { ca: readFileSync(join(services, "layer-ca.pem"), "utf8") },
        headers: { authorization: "Bearer " + key },
        body: json({ model: "gpt-5.4", stream: true }),
      })
    ).status;
  return { services, side, bin, layer, stop, launch, control, give, done, open, turn };
}

test("a builder starts, works and stops with the services' folder shut to it", async () => {
  const w = world();
  setRoute(w.services, "one", route);
  const said = await w.control("grant", "one");
  expect(said).toMatchObject({ code: 0, err: "" });
  const given = JSON.parse(said.out);
  expect(given).toMatchObject({ agent: "one", port: 18316, owner: process.getuid!() });
  expect(await w.launch(["accept", "one"], json({ ...given, port: w.layer.port }))).toEqual({ code: 0, out: "", err: "" });
  expect(JSON.parse((await w.launch(["entry", "one"])).out)).toEqual({
    "layer-one": {
      enabled: true,
      extends: "codex",
      label: "Mission builder one",
      command: [join(w.side, "launch"), "run", "one"],
      env: { CODEX_HOME: join(w.side, "profiles", "one") },
    },
  });

  const before = files(w.services);
  const ran = await w.launch(["run", "one", "app-server", "--flag"], "", {
    HOME: "/home/person",
    PASEO_HOME: "/paseo",
    PASEO_AGENT_ID: "agent",
    CLAUDE_CODE_OAUTH_TOKEN: "secret",
    OPENAI_API_KEY: "secret",
    CODEX_HOME: "/other",
    HTTPS_PROXY: "http://127.0.0.1:1",
  });
  expect(ran).toMatchObject({ code: 0, err: "" });
  const codex = JSON.parse(ran.out);
  expect(codex).toMatchObject({ uid: 4242, args: ["app-server", "--flag"], turn: 200 });
  expect(codex.reach).toEqual(Array(9).fill("EACCES"));
  expect(codex.operator).toEqual(Array(4).fill("EACCES"));
  expect(codex.env).toMatchObject({
    HOME: "/home/person",
    PASEO_HOME: "/paseo",
    PASEO_AGENT_ID: "agent",
    CODEX_HOME: join(w.side, "profiles", "one"),
    CODEX_CA_CERTIFICATE: join(w.side, "profiles", "one", "layer-ca.pem"),
  });
  expect(codex.env.MISSION_ROUTE_KEY).toMatch(/^one\.[0-9a-f]{64}$/);
  for (const hidden of ["secret", "HTTPS_PROXY", given.ticket]) expect(json(codex.env)).not.toContain(hidden);
  // The session is over and left nothing with the services but the layer's own note on limits and its record of the request.
  expect(readdirSync(join(w.services, "keys"))).toEqual([]);
  expect(files(w.services).filter(([f]) => f !== "limits.jsonl" && !/^outcomes-.*\.jsonl$/.test(f!))).toEqual(before);

  const config = readFileSync(join(w.side, "profiles", "one", "config.toml"), "utf8");
  for (const line of ["supports_websockets = false", 'exclude = ["MISSION_ROUTE_KEY", "CODEX_CA_CERTIFICATE"]']) expect(config).toContain(line);
  for (const [f] of files(w.side).filter(([f]) => /^(grants|profiles)/.test(f))) expect(statSync(join(w.side, f)).mode & 0o777).toBe(0o600);
}, 30000);

test("the launcher has no operator command, and refuses the account that owns the services", async () => {
  const w = world();
  setRoute(w.services, "one", route);
  for (const task of ["route", "clear", "grant", "sign-in", "activate", "init", "serve", "proxy", "stats", ""])
    expect(await w.launch([task, "one"])).toEqual({ code: 1, out: "", err: "Unknown launcher operation. Use accept, entry, check, run or end." });
  // The layer has no such call either, also for a ticket that is good.
  const authorization = "Bearer " + grant(w.services, "one", w.layer.port).ticket;
  for (const task of ["stats", "route", "clear", "grant"])
    expect((await fetch(w.layer.url + "builder/" + task, { method: "POST", tls: { ca: readFileSync(join(w.services, "layer-ca.pem"), "utf8") }, headers: { authorization } })).status).toBe(404);
  const same = await w.done([join(w.side, "launch"), "accept", "one"], json(grant(w.services, "one", w.layer.port)));
  expect(same).toMatchObject({ code: 1, err: "The services run in this account, so a builder can read the logins. Move them to a separate OS account." });
  expect(existsSync(join(w.side, "grants"))).toBe(false);
  for (const text of ["", "{}", json({ ...grant(w.services, "one"), ca: "none" })])
    expect(await w.launch(["accept", "one"], text)).toMatchObject({ code: 1, err: "Expected a grant from the operator." });
  expect(await w.launch(["accept", "two"], json(grant(w.services, "one")))).toMatchObject({ code: 1, err: "This grant is for another profile." });
  expect((await w.launch(["accept", "../one"], "{}")).err).toBe("Invalid name.");
}, 30000);

test("one profile comes and goes, and the other keeps its files, its grant and its turns", async () => {
  const w = world(),
    turn = async (agent: string) => JSON.parse((await w.launch(["run", agent, "app-server"])).out).turn;
  setRoute(w.services, "one", route);
  setRoute(w.services, "two", route);
  await w.give("two");
  expect(await turn("two")).toBe(200);
  const two = () =>
      [...files(w.side), ...files(w.services)].filter(([f, text]) => /(^|\/)two(\/|$)/.test(f) || (f.startsWith("tickets") && text.includes('"two"'))),
    before = two();
  expect(before.map(([f]) => f)).toEqual(["grants/two", "profiles/two/config.toml", "profiles/two/layer-ca.pem", "agents/two", expect.stringMatching(/^tickets\//)]);

  await w.give("one");
  expect(await turn("one")).toBe(200);
  expect(await w.launch(["end", "one"])).toEqual({ code: 0, out: "", err: "" });
  // The builder gave up its grant. The assignment is the operator's to end.
  expect(existsSync(join(w.services, "agents", "one"))).toBe(true);
  expect(await w.launch(["run", "one", "app-server"])).toEqual({ code: 1, out: "", err: "No grant for one. Ask the operator for one." });
  await w.give("one");
  expect(await turn("one")).toBe(200);
  expect((await w.control("end", "one")).code).toBe(0);
  setRoute(w.services, "one", route);
  expect(await w.launch(["run", "one", "app-server"])).toEqual({ code: 1, out: "", err: "The grant for one has ended. Ask the operator for a new one." });
  expect((await w.launch(["end", "one"])).code).toBe(0);

  expect(two()).toEqual(before);
  expect(await turn("two")).toBe(200);
}, 30000);

test("launch check says one state of the assignment, and nothing but this makes it succeed", async () => {
  const w = world(),
    check = () => w.launch(["check", "one"]),
    failed = (err: string) => ({ code: 1, out: "", err }),
    said = async () => {
      const { code, out, err } = await check();
      expect([code, err, out.split("\n").length]).toEqual([0, "", 2]);
      return JSON.parse(out);
    },
    assignment = { project: "toy", mission: "one", role: "doer", models: ["gpt-5.4"] };
  setRoute(w.services, "one", route);
  expect(await check()).toEqual(failed("No grant for one. Ask the operator for one."));
  await w.give("one");
  const before = [files(w.services), files(w.side)];
  expect(await said()).toEqual({ ...assignment, state: "ready" });
  // It starts no session and leaves nothing.
  expect([files(w.services), files(w.side)]).toEqual(before);
  const at = Date.now() + 3_600_000;
  writeFileSync(join(w.services, "full-a"), String(at));
  expect(await said()).toEqual({ ...assignment, state: "full", until: new Date(at).toISOString() });
  writeFileSync(join(w.services, "full-a"), "?");
  expect(await said()).toEqual({ ...assignment, state: "unknown" });
  writeFileSync(join(w.services, "blocked", "a"), "401");
  expect(await said()).toEqual({ ...assignment, state: "blocked" });
  setRoute(w.services, "one", { ...route, login: "" });
  expect(await said()).toEqual({ ...assignment, state: "no-route" });
  // The name is used again, and this grant is for the one before.
  end(w.services, "one");
  const ended = failed("The grant for one has ended. Ask the operator for a new one.");
  expect(await check()).toEqual(ended);
  setRoute(w.services, "one", { ...route, mission: "two" });
  expect(await check()).toEqual(ended);
  await w.give("one");
  expect((await said()).mission).toBe("two");
  await w.stop();
  expect(await check()).toEqual(failed("Cannot reach the login layer. Ask the operator to check the service and its certificate."));
}, 30000);

test("launch check takes only a state that it knows, and shows no other field", async () => {
  const w = world();
  setRoute(w.services, "one", route);
  const good = { project: "toy", mission: "one", role: "doer", models: ["gpt-5.4"], state: "ready" };
  let answer = () => Response.json({ ...good, login: "a" });
  const layer = Bun.serve({
    tls: { key: readFileSync(join(w.services, "layer.key")), cert: readFileSync(join(w.services, "layer.pem")) },
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => answer(),
  });
  undo.push(() => layer.stop(true));
  await w.launch(["accept", "one"], json(grant(w.services, "one", layer.port!)));
  expect(JSON.parse((await w.launch(["check", "one"])).out)).toEqual(good);
  for (const bad of [
    // A layer from before the check, or one that failed.
    () => Response.json({ error: { type: "http-responses-only" } }, { status: 404 }),
    () => Response.json(good, { status: 500 }),
    () => new Response("ready"),
    () => Response.json(null),
    () => Response.json({ ...good, state: "fine" }),
    () => Response.json({ ...good, state: "full" }),
    () => Response.json({ ...good, mission: undefined }),
    () => Response.json({ ...good, models: "gpt-5.4" }),
  ]) {
    answer = bad;
    expect(await w.launch(["check", "one"])).toEqual({ code: 1, out: "", err: "The login layer gave no state." });
  }
}, 30000);

test("a stop from Paseo closes the session", async () => {
  const w = world();
  setRoute(w.services, "one", route);
  await w.give("one");
  const s = await w.open("one");
  expect(await w.turn(s.key)).toBe(200);
  expect(readdirSync(join(w.services, "keys"))).toHaveLength(1);
  expect(await s.stop()).toEqual({ code: 0, err: "" });
  expect(await w.turn(s.key)).toBe(401);
  expect(readdirSync(join(w.services, "keys"))).toEqual([]);
}, 30000);

test("a revocation that the services could not make keeps the grant, and the next end makes it", async () => {
  const w = world(),
    local = join(w.side, "grants", "one"),
    tickets = join(w.services, "tickets");
  setRoute(w.services, "one", route);
  await w.give("one");
  const s = await w.open("one");
  for (const mode of [0o500, 0]) {
    chmodSync(tickets, mode);
    const said = await w.launch(["end", "one"]);
    chmodSync(tickets, 0o700);
    expect(said).toEqual({ code: 1, out: "", err: "The login layer could not end the grant. It still works: run end again." });
    expect([existsSync(local), await w.turn(s.key)]).toEqual([true, 200]);
  }
  // The services made the end and the answer was lost: the local grant is still there, and end says the truth.
  const { ticket } = JSON.parse(readFileSync(local, "utf8"));
  release(w.services, verify(w.services, ticket)!);
  expect(await w.turn(s.key)).toBe(401);
  expect(await w.launch(["end", "one"])).toEqual({ code: 0, out: "", err: "" });
  expect([existsSync(local), await w.turn(s.key)]).toEqual([false, 401]);
  expect((await s.stop()).err).toBe("");
}, 30000);

// The layer answers an end late. Meanwhile the operator hands over the next grant.
for (const when of ["before", "after"] as const)
  test("a newer grant that comes in while the old one ends stays and works: " + when + " the layer ends it", async () => {
    const w = world(),
      local = () => JSON.parse(readFileSync(join(w.side, "grants", "one"), "utf8")).ticket;
    setRoute(w.services, "one", route);
    let newer = "";
    const replace = async () => {
      const g = grant(w.services, "one", w.layer.port);
      newer = g.ticket;
      expect((await w.launch(["accept", "one"], json(g))).code).toBe(0);
    };
    const slow = Bun.serve({
      tls: { key: readFileSync(join(w.services, "layer.key")), cert: readFileSync(join(w.services, "layer.pem")) },
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        if (when === "before") await replace();
        const { status } = await fetch(w.layer.url + "builder/end", {
          method: "POST",
          tls: { ca: readFileSync(join(w.services, "layer-ca.pem"), "utf8") },
          headers: { authorization: req.headers.get("authorization")! },
        });
        if (when === "after") await replace();
        return new Response(null, { status });
      },
    });
    undo.push(() => slow.stop(true));
    const old = grant(w.services, "one", slow.port!);
    await w.launch(["accept", "one"], json(old));
    expect(await w.launch(["end", "one"])).toEqual({ code: 0, out: "", err: "" });
    expect(newer).not.toBe("");
    expect(local()).toBe(newer);
    expect(JSON.parse((await w.launch(["run", "one", "app-server"])).out).turn).toBe(200);
  }, 30000);

/** The operator's grant command, each in a process of its own, with the clock at a time that the test gives it. */
function clock(w: ReturnType<typeof world>) {
  const preload = join(w.bin, "clock.ts");
  writeFileSync(preload, "Date.now = () => Number(process.env.TEST_CLOCK);");
  return async (agent: string, at: number) => {
    const said = await w.done([join(w.services, "control"), "grant", agent], "", { BUN_OPTIONS: "--preload " + preload, TEST_CLOCK: String(at) });
    expect(said).toMatchObject({ code: 0, err: "" });
    return { ...JSON.parse(said.out), port: w.layer.port } as ReturnType<typeof grant>;
  };
}
const held = (w: ReturnType<typeof world>, agent: string) => readFileSync(join(w.side, "grants", agent), "utf8");
const late = { code: 1, out: "", err: "A newer grant for one is here already. It stays." };

test("grant order: operators at the same moment get different places, and the live grant wins any delivery", async () => {
  const w = world(),
    give = clock(w);
  setRoute(w.services, "one", route);
  const grants = (await Promise.all(Array.from({ length: 6 }, () => give("one", 5000)))).toSorted((a, b) => a.order - b.order);
  expect(grants.map((g) => g.order)).toEqual([5000, 5001, 5002, 5003, 5004, 5005]);
  // Only the last one in that order still works at the services.
  expect(grants.map((g) => !!verify(w.services, g.ticket))).toEqual([false, false, false, false, false, true]);
  const newest = grants.at(-1)!;
  for (const g of [newest, ...grants.slice(0, -1)]) expect(await w.launch(["accept", "one"], json(g))).toEqual(g === newest ? { code: 0, out: "", err: "" } : late);
  expect(held(w, "one")).toBe(json(newest));
  // All at once, on a builder's side that has none.
  rmSync(join(w.side, "grants", "one"));
  await Promise.all(grants.map((g) => w.launch(["accept", "one"], json(g))));
  expect(held(w, "one")).toBe(json(newest));
  expect(JSON.parse((await w.launch(["run", "one", "app-server"])).out).turn).toBe(200);
}, 30000);

test("grant order: it goes up when the clock goes back, for each profile and when a name is used again", async () => {
  const w = world(),
    give = clock(w),
    name = (mission: string) => setRoute(w.services, "one", { ...route, mission });
  name("first");
  setRoute(w.services, "two", route);
  const first = await give("one", 9000);
  expect((await w.launch(["accept", "one"], json(first))).code).toBe(0);
  const peer = await give("two", 3000);
  await w.launch(["accept", "two"], json(peer));
  end(w.services, "one");
  name("second");
  const second = await give("one", 1000),
    third = await give("one", 0);
  expect([first, peer, second, third].map((g) => g.order)).toEqual([9000, 9001, 9002, 9003]);
  // The grant of the next assignment replaces the old one. No earlier one comes back, from either assignment.
  expect((await w.launch(["accept", "one"], json(third))).code).toBe(0);
  for (const g of [first, second]) expect(await w.launch(["accept", "one"], json(g))).toEqual(late);
  expect([held(w, "one"), held(w, "two")]).toEqual([json(third), json(peer)]);
  for (const agent of ["one", "two"]) expect(JSON.parse((await w.launch(["run", agent, "app-server"])).out).turn).toBe(200);
}, 30000);

test("grant order: the same grant again changes nothing, and one that only shares its place is refused", async () => {
  const w = world();
  setRoute(w.services, "one", route);
  const g = grant(w.services, "one", w.layer.port),
    accept = (text: string) => w.launch(["accept", "one"], text);
  expect((await accept(json(g))).code).toBe(0);
  const path = join(w.side, "grants", "one"),
    file = () => [statSync(path).ino, readFileSync(path, "utf8")],
    before = file(),
    { key } = await w.open("one");
  expect(await w.turn(key)).toBe(200);
  expect(await accept(json(g))).toEqual({ code: 0, out: "", err: "" });
  expect(await accept(json({ ...g, ticket: "one." + "0".repeat(64) }))).toEqual(late);
  for (const order of [undefined, "7", 1.5]) expect((await accept(json({ ...g, order }))).err).toBe("Expected a grant from the operator.");
  expect(file()).toEqual(before);
  expect(await w.turn(key)).toBe(200);

  // A place that nobody can read gives no grant, and the one before stays.
  for (const text of ["", "x", "-1", "1e99", '"9"']) {
    writeFileSync(join(w.services, "order"), text);
    const kept = files(w.services);
    expect((await w.control("grant", "one")).code).toBe(1);
    expect(files(w.services).filter(([f]) => f !== "lock")).toEqual(kept.filter(([f]) => f !== "lock"));
  }
  expect(await w.turn(key)).toBe(200);
}, 30000);

test("a newer grant and an end take turns at the file, and neither waits for the other's network or input", async () => {
  const w = world(),
    file = join(w.side, "grants", "one"),
    next = () => json(grant(w.services, "one", w.layer.port));
  setRoute(w.services, "one", route);
  const old = JSON.parse(next());
  await w.launch(["accept", "one"], json(old));
  // This test holds the lock, as a launch that is in the middle of its accept does.
  const holder = Bun.spawn(["flock", join(w.side, "lock"), "sh", "-c", "echo held; read x"], { stdin: "pipe", stdout: "pipe" });
  undo.push(() => holder.kill("SIGKILL"));
  await holder.stdout.getReader().read();
  const ending = w.launch(["end", "one"]);
  while (verify(w.services, old.ticket)) await Bun.sleep(10);
  // The layer has ended the old grant, and end waits at the file. The holder writes the newer one.
  await Bun.sleep(300);
  expect(JSON.parse(readFileSync(file, "utf8")).ticket).toBe(old.ticket);
  const newer = next();
  writeFileSync(file, newer);
  const accepting = w.launch(["accept", "one"], next());
  await Bun.sleep(300);
  expect(readFileSync(file, "utf8")).toBe(newer);
  holder.stdin.end();
  expect((await ending).code).toBe(0);
  expect((await accepting).code).toBe(0);
  expect(JSON.parse((await w.launch(["run", "one", "app-server"])).out).turn).toBe(200);

  // An accept that still waits for its input holds nobody up.
  const waiting = Bun.spawn([join(w.side, "launch"), "accept", "one"], { stdin: "pipe", stdout: "ignore", stderr: "ignore", env: { PATH: "/usr/bin:/bin" } });
  undo.push(() => waiting.kill("SIGKILL"));
  expect(await w.launch(["end", "one"])).toEqual({ code: 0, out: "", err: "" });
  expect(existsSync(file)).toBe(false);
}, 30000);

test("the operator's commands take turns, so a newer grant leaves one live ticket", async () => {
  const w = world();
  setRoute(w.services, "one", route);
  writeFileSync(join(w.services, "blocked", "a"), "401", { mode: 0o600 });
  const old = grant(w.services, "one", w.layer.port),
    before = files(w.services);
  for (const command of [["grant", "one"], ["clear", "a"], ["end", "one"], ["route", "two", "toy", "two", "doer", "a", "gpt-5.4"]]) {
    const holder = Bun.spawn(["flock", join(w.services, "lock"), "sh", "-c", "echo held; read x"], { stdin: "pipe", stdout: "pipe" });
    undo.push(() => holder.kill("SIGKILL"));
    await holder.stdout.getReader().read();
    let over = false;
    const asked = w.control(...command).then((r) => ((over = true), r));
    await Bun.sleep(500);
    expect(over).toBe(false);
    if (command[0] === "grant") {
      expect(files(w.services).filter(([f]) => f !== "lock")).toEqual(before);
      expect(verify(w.services, old.ticket)).toBeTruthy();
    }
    holder.stdin.end();
    expect((await asked).code).toBe(0);
    if (command[0] === "grant") {
      expect(verify(w.services, old.ticket)).toBeFalsy();
      expect(readdirSync(join(w.services, "tickets")).length).toBe(1);
    }
  }

  // Without its turn a command does nothing.
  const holder = Bun.spawn(["flock", join(w.services, "lock"), "sh", "-c", "echo held; read x"], { stdin: "pipe", stdout: "pipe" });
  undo.push(() => holder.kill("SIGKILL"));
  await holder.stdout.getReader().read();
  let ran = false;
  await expect(locked(w.services, () => (ran = true), 0)).rejects.toThrow("Another command is still at work here.");
  expect(ran).toBe(false);
}, 30000);

// Each account has every tool but one. The folder is not made, and the message names the tool.
/** A PATH with the system's own tools, without those that a test takes away or replaces. */
function tools(without: string, instead = "") {
  const bin = mkdtempSync(join(tmpdir(), "tools-"));
  undo.push(() => rmSync(bin, { recursive: true, force: true }));
  for (const f of ["bash", "dirname", "sha256sum", "mkdir", "tar", "gzip", "chmod", "cp", "ln", "cat", "stat", "mktemp", "rm", "mv", "flock", "openssl"]) symlinkSync(Bun.which(f)!, join(bin, f));
  symlinkSync(process.execPath, join(bin, "bun"));
  writeFileSync(join(bin, "codex"), "#!/bin/bash\n", { mode: 0o700 });
  if (without) rmSync(join(bin, without));
  if (instead) writeFileSync(join(bin, without), "#!/bin/bash\n" + instead, { mode: 0o700 });
  return bin;
}
const prepare = (script: string, bin: string, ...args: string[]) => {
  const { exitCode, stderr } = Bun.spawnSync([join(bin, "bash"), script, ...args], { env: { PATH: bin }, stdout: "ignore", stderr: "pipe" });
  return { code: exitCode, err: stderr.toString().trim() };
};
const missing = {
  flock: "flock is missing. Install util-linux and put flock on the PATH of this account.",
  bun: "Put Bun 1.5.0 on the PATH of this account.",
  openssl: "Put OpenSSL 3 on the PATH of this account.",
  codex: "Put codex on the PATH of this account.",
};
test("setup stops before it writes when a tool is missing, on both sides", () => {
  const top = mkdtempSync(join(tmpdir(), "setup-"));
  undo.push(() => rmSync(top, { recursive: true, force: true }));
  const dest = join(top, "new");
  for (const [script, own, args] of [
    ["prepare.sh", ["flock", "bun", "openssl"], [join(top, "no-archive"), "solo"]],
    ["prepare-builder.sh", ["flock", "bun", "codex"], []],
  ] as const) {
    for (const tool of own) {
      expect(prepare(join(from, script), tools(tool), dest, ...args)).toEqual({ code: 1, err: missing[tool] });
      expect(readdirSync(top)).toEqual([]);
    }
    // A flock of another maker can lack what the lock needs.
    for (const other of ["echo 'flock 1.0'", "exit 1"]) expect(prepare(join(from, script), tools("flock", other), dest, ...args)).toEqual({ code: 1, err: missing.flock });
    expect(readdirSync(top)).toEqual([]);
  }
  expect(prepare(join(from, "prepare.sh"), tools("openssl", "echo 'OpenSSL 1.1.1'"), dest, join(top, "no-archive"), "solo").err).toBe(missing.openssl);
  expect(prepare(join(from, "prepare.sh"), tools(""), dest, join(top, "no-archive"), "a/b")).toEqual({ code: 1, err: "Use letters, digits, - and _ in the login name." });
  expect(prepare(join(from, "prepare.sh"), tools(""), dest, join(top, "no-archive"), "solo").err).toEndWith("The archive is not the CLIProxyAPI 8.1.40 release for Linux amd64.");
  expect(readdirSync(top)).toEqual([]);
});

test("setup stops for nothing when every tool is there, and a command says when flock has gone since", async () => {
  const top = mkdtempSync(join(tmpdir(), "setup-")),
    kit = join(top, "kit"),
    source = join(top, "source"),
    bin = tools("");
  undo.push(() => rmSync(top, { recursive: true, force: true }));
  // The real script with a made-up release: only the two hashes change.
  mkdirSync(source);
  for (const f of readdirSync(from)) copyFileSync(join(from, f), join(source, f));
  writeFileSync(join(top, "cli-proxy-api"), "made up");
  execFileSync("tar", ["-czf", join(top, "archive"), "-C", top, "cli-proxy-api"]);
  const sums = ["archive", "cli-proxy-api"].map((f) => new Bun.CryptoHasher("sha256").update(readFileSync(join(top, f))).digest("hex"));
  let changed = 0;
  writeFileSync(join(source, "prepare.sh"), readFileSync(join(from, "prepare.sh"), "utf8").replace(/\b[0-9a-f]{64}\b/g, () => sums[changed++]!));
  expect(changed).toBe(2);
  expect(prepare(join(source, "prepare.sh"), bin, kit, join(top, "archive"), "a").code).toBe(0);
  expect(prepare(join(source, "prepare-builder.sh"), bin, join(top, "side"))).toEqual({ code: 0, err: "" });
  setRoute(kit, "one", route);
  const given = grant(kit, "one"),
    before = files(kit);
  const run = async (cmd: string[], input = "") => {
    const child = Bun.spawn(cmd, { stdin: new Blob([input]), stdout: "ignore", stderr: "pipe", env: { PATH: tools("flock") } });
    return { err: (await new Response(child.stderr).text()).trim(), code: await child.exited };
  };
  expect(await run([join(kit, "control"), "grant", "one"])).toEqual({ code: 1, err: missing.flock });
  expect(files(kit).filter(([f]) => f !== "lock")).toEqual(before);
  expect(await run([join(top, "side", "launch"), "accept", "one"], json({ ...given, owner: given.owner + 1 }))).toEqual({ code: 1, err: missing.flock });
  expect(existsSync(join(top, "side", "grants"))).toBe(false);
}, 30000);

test("codex does not start without a session, and a version needs none", async () => {
  const w = world();
  setRoute(w.services, "one", route);
  expect(await w.launch(["run", "one", "app-server"])).toEqual({ code: 1, out: "", err: "No grant for one. Ask the operator for one." });
  expect(JSON.parse((await w.launch(["run", "one", "--version"])).out).env.MISSION_ROUTE_KEY).toBeUndefined();
  await w.give("one");
  await w.stop();
  const down = "Cannot reach the login layer. Ask the operator to check the service and its certificate.";
  expect(await w.launch(["run", "one", "app-server"])).toEqual({ code: 1, out: "", err: down });
  // A grant that could not be ended stays, so the end can be tried again.
  expect(await w.launch(["end", "one"])).toEqual({ code: 1, out: "", err: down });
  expect(existsSync(join(w.side, "grants", "one"))).toBe(true);
}, 30000);
