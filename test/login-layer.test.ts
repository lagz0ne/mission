import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, readdirSync, existsSync, linkSync, mkdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:tls";
import { start, setRoute, issue, end, clearBlock, grant, release, setup, verify } from "../login-layer/layer.ts";

// Many of these write to the disk and wait for it, on a box that can be busy.
setDefaultTimeout(30000);
const scratch: string[] = [];
function dir() {
  const d = mkdtempSync(join(tmpdir(), "layer-"));
  scratch.push(d);
  return d;
}
afterEach(() => {
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});
function certificates(d: string) {
  const script = join(d, "certificates.sh");
  copyFileSync(join(import.meta.dir, "../login-layer/certificates.sh"), script);
  execFileSync("bash", [script], { stdio: "pipe" });
  rmSync(script);
}
const serverTLS = (d: string, name = "proxy") => ({
  key: readFileSync(join(d, name + ".key")),
  cert: readFileSync(join(d, name + ".pem")),
});
const clientTLS = (d: string) => ({ ca: readFileSync(join(d, "layer-ca.pem")) });
const route = { project: "toy", mission: "one", role: "doer", login: "a", models: ["gpt-5.4"] };
const json = JSON.stringify;
const rows = (d: string, f: string) =>
  readFileSync(join(d, f), "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
const text = "no-prompt-in-layer-logs";
/** A session of the agent, on a new grant. Needs the certificates. */
const session = (d: string, agent: string) => issue(d, verify(d, grant(d, agent).ticket)!);
test("login layer refuses Claude before writing configuration", () => {
  const d = dir();
  expect(() => setup(d, [{ name: "a", provider: "claude" }])).toThrow("Codex only");
  expect(readdirSync(d)).toEqual([]);
});
test("login layer authenticates locally, streams a fixed route, blocks once and keeps only counts", async () => {
  const d = dir(),
    calls: string[] = [],
    signals: unknown[] = [];
  let resume = () => {};
  const ready = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let status = 200,
    n = 0;
  setup(
    d,
    ["a", "b"].map((name) => ({ name, provider: "codex" })),
  );
  certificates(d);
  const proxy = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json(signals.splice(0));
      const body = (await req.json()) as { model: string };
      calls.push(body.model);
      expect(req.headers.get("authorization")).toBe("Bearer " + readFileSync(join(d, "internal"), "utf8"));
      expect(req.headers.has("x-secret")).toBe(false);
      const id = "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
      const headers = { "content-type": "text/event-stream", "x-cpa-trace-id": "test-" + id };
      signals.push({
        trace_id: id,
        source: "never-copy",
        fail: { body: text },
        response_headers: { "Retry-After": ["1"], "X-Codex-Primary-Used-Percent": ["92"], "X-Codex-Secret": [text] },
      });
      if (status !== 200) return new Response("provider words", { status, headers });
      return new Response(
        new ReadableStream({
          async start(c) {
            c.enqueue(new TextEncoder().encode('data: {"type":"response.created"}\n\n'));
            await ready;
            const answer =
              "data: " +
              json({
                type: "response.completed",
                response: {
                  output: [text],
                  usage: { input_tokens: 21, output_tokens: 4, input_tokens_details: { cached_tokens: 12 } },
                },
              }) +
              "\n\n";
            for (const part of [answer.slice(0, 26), answer.slice(26)]) c.enqueue(new TextEncoder().encode(part));
            c.close();
          },
        }),
        { headers },
      );
    },
  });
  setRoute(d, "builder", route);
  const key = session(d, "builder"),
    layer = start(d, 0, proxy.port!);
  const post = (token = key, model = "gpt-5.4", more = {}) =>
    fetch(layer.url + "v1/responses", {
      tls: clientTLS(d),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
        "x-secret": text,
        ...more,
      },
      body: json({ model, stream: true, input: text, reasoning: { effort: "high" } }),
    });
  try {
    const compact = await fetch(layer.url + "v1/responses/compact", {
      tls: clientTLS(d),
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: json({ model: "gpt-5.4", stream: true }),
    });
    expect(compact.status).toBe(404);
    expect((await post("")).status).toBe(401);
    expect((await post(key + "x")).status).toBe(401);
    expect((await post(key, "gpt-5.4", { "X-Api-Key": "other" })).status).toBe(401);
    for (const header of ["Cookie", "X-Management-Key", "X-Local-Password"])
      expect((await post(key, "gpt-5.4", { [header]: "other" })).status).toBe(401);
    expect((await post(key, "b/gpt-5.4")).status).toBe(403);
    expect(calls).toEqual([]);
    const res = await post(),
      reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("response.created");
    setRoute(d, "builder", { ...route, login: "b" });
    resume();
    while (!(await reader.read()).done) {}
    await (await post()).text();
    expect(calls).toEqual(["a/gpt-5.4", "b/gpt-5.4"]);
    expect(rows(d, "usage.jsonl")).toMatchObject(
      ["a", "b"].map((login) => ({
        login,
        project: "toy",
        mission: "one",
        role: "doer",
        model: "gpt-5.4",
        effort: "high",
        input: 21,
        output: 4,
        cached: 12,
      })),
    );
    status = 429;
    const full = await post();
    expect(full.status).toBe(429);
    expect(full.headers.get("x-mission")).toBe("full");
    for (const code of [401, 403]) {
      status = code;
      const bad = await post();
      expect(bad.status).toBe(code);
      expect(await bad.text()).toBe("provider words");
      expect((await post()).headers.get("x-mission")).toBe("blocked");
      clearBlock(d, "b");
    }
    expect(rows(d, "alerts.jsonl")).toHaveLength(2);
    expect(calls).toHaveLength(5);
    for (let i = 0; i < 60 && !existsSync(join(d, "limits.jsonl")); i++) await Bun.sleep(50);
    expect(rows(d, "limits.jsonl")[0].limits).toEqual({ "retry-after": 1, "x-codex-primary-used-percent": 92 });
    setRoute(d, "builder", { ...route, login: "" });
    expect((await post()).headers.get("x-mission")).toBe("no-route");
    end(d, "builder");
    expect((await post()).status).toBe(401);
    for (const f of readdirSync(d, { recursive: true, encoding: "utf8" })) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) continue;
      expect(statSync(p).mode & 0o777).toBe(0o600);
      const data = readFileSync(p, "utf8");
      for (const forbidden of [key, text, "never-copy"]) expect(data.includes(forbidden)).toBe(false);
    }
  } finally {
    resume();
    await layer.stop(true);
    await proxy.stop(true);
  }
}, 30000);

test("the kit separates staging, and guards the login and proxy settings", async () => {
  const { settings, activate, validateAuth } = await import("../login-layer/kit.ts");
  const d = dir();
  setup(d, [{ name: "solo", provider: "codex" }]);
  const config = settings(d);
  expect(config.server).toMatchObject({ host: "127.0.0.1", "commercial-mode": true });
  expect(config.server.tls).toEqual({ enable: true, cert: join(d, "proxy.pem"), key: join(d, "proxy.key") });
  expect(config.requests.streaming).toMatchObject({ "keepalive-seconds": 15, "send-keepalive-before-ft": false });
  expect(config.routing).toMatchObject({
    "force-model-prefix": true,
    "session-affinity": false,
    retry: { "max-retry-credentials": 1, "request-retry": 0 },
  });
  expect(config.multimedia["disable-image-generation"]).toBe(true);
  expect(config.upstream.codex["disable-codex-cloaking"]).toBe(true);
  expect(config.plugins.enabled).toBe(false);
  expect(config.management["disable-control-panel"]).toBe(true);
  const staged = join(d, "stage", "solo.json");
  writeFileSync(staged, json({ type: "claude", access_token: "made-up" }));
  expect(() => activate(d, "solo")).toThrow("Codex only");
  writeFileSync(staged, json({ type: "codex", access_token: "fake", refresh_token: "fake2" }), { mode: 0o600 });
  expect(readdirSync(join(d, "auth"))).toEqual([]);
  activate(d, "solo");
  expect(existsSync(staged)).toBe(false);
  expect(JSON.parse(readFileSync(join(d, "auth", "solo.json"), "utf8")).prefix).toBe("solo");
  expect(statSync(join(d, "auth")).mode & 0o777).toBe(0o700);
  expect(statSync(join(d, "auth", "solo.json")).mode & 0o777).toBe(0o600);
  validateAuth(d);
  writeFileSync(join(d, "auth", "another.json"), json({ type: "claude" }));
  expect(() => validateAuth(d)).toThrow("Codex only");
});

test("one drain can see a concurrent request's limits before its stream ends", async () => {
  const d = dir();
  setup(d, [{ name: "a", provider: "codex" }]);
  setRoute(d, "builder", route);
  certificates(d);
  const key = session(d, "builder");
  const queue: unknown[] = [];
  let seq = 0,
    release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const proxy = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json(queue.splice(0));
      const index = ++seq;
      const id = "00000000-0000-4000-8000-" + String(index).padStart(12, "0");
      queue.push({ trace_id: id, source: text, response_headers: { "Retry-After": [String(index)] } });
      return new Response(
        new ReadableStream({
          async start(c) {
            c.enqueue(new TextEncoder().encode(": alive\n\n"));
            if (index === 1) await hold;
            c.close();
          },
        }),
        { headers: index === 3 ? {} : { "x-cpa-trace-id": "test-" + id } },
      );
    },
  });
  const layer = start(d, 0, proxy.port!);
  const post = () =>
    fetch(layer.url + "v1/responses", {
      tls: clientTLS(d),
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: json({ model: "gpt-5.4", stream: true }),
    });
  const results = () => (existsSync(join(d, "limits.jsonl")) ? rows(d, "limits.jsonl") : []);
  try {
    const slow = await post();
    await (await post()).text();
    for (let i = 0; i < 50 && !results().length; i++) await Bun.sleep(20);
    expect(results()[0].limits["retry-after"]).toBe(2);
    release();
    await slow.text();
    await (await post()).text();
    for (let i = 0; i < 50 && results().length < 3; i++) await Bun.sleep(20);
    expect(results().map((r) => r.limits)).toEqual([{ "retry-after": 2 }, { "retry-after": 1 }, "unknown"]);
    expect(json(results())).not.toContain(text);
  } finally {
    release();
    await layer.stop(true);
    await proxy.stop(true);
  }
});

test("the device helper stages only a saved Codex record, keeps diagnostics private and ignores exit status", async () => {
  const { signIn } = await import("../login-layer/kit.ts");
  const d = dir();
  setup(d, [{ name: "solo", provider: "codex" }]);
  for (const ok of [false, true]) {
    const program = join(d, "fixture-" + ok);
    writeFileSync(
      program,
      `#!${process.execPath}
import fs from "node:fs";
const folder=JSON.parse(fs.readFileSync(process.argv[3],"utf8")).oauth["auth-dir"];
console.log("Codex device URL: https://auth.openai.com/codex/device");
console.log("Codex device code: FIXTURE");
console.log("extra output");
console.error("extra diagnostic");
fs.writeFileSync(folder+"/fixture.json",JSON.stringify({type:"codex",access_token:"made-up",refresh_token:${ok}?"made-up":""}));
process.exitCode=${ok}?1:0;
`,
      { mode: 0o700 },
    );
    const shown: string[] = [];
    expect(await signIn(d, "solo", program, (line) => shown.push(line))).toBe(ok);
    expect(shown).toEqual([
      "Codex device URL: https://auth.openai.com/codex/device",
      "Codex device code: FIXTURE",
      ok ? "signed in" : "not signed in",
    ]);
    expect(existsSync(join(d, "stage", "solo.json"))).toBe(ok);
    expect(readdirSync(join(d, "auth"))).toEqual([]);
  }
  const attempts = readdirSync(join(d, "stage")).filter((s) => s.startsWith("attempt-"));
  expect(attempts).toHaveLength(2);
  for (const attempt of attempts) {
    const log = join(d, "stage", attempt, "diagnostic.log");
    expect(statSync(log).mode & 0o777).toBe(0o600);
    const data = readFileSync(log, "utf8");
    expect(data).toContain("extra diagnostic");
    expect(data).toContain("extra output");
    expect(data).not.toContain("FIXTURE");
  }
});

test("each process of an agent has its own key, and no key outlives the agent's route", async () => {
  const { expire } = await import("../login-layer/layer.ts");
  const d = dir();
  setup(d, [{ name: "a", provider: "codex" }]);
  setRoute(d, "builder", route);
  setRoute(d, "build", route);
  certificates(d);
  const proxy = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("data: {}\n\n"),
  });
  const layer = start(d, 0, proxy.port!);
  const status = async (key: string) =>
    (
      await fetch(layer.url + "v1/responses", {
        tls: clientTLS(d),
        method: "POST",
        headers: { Authorization: "Bearer " + key },
        body: json({ model: "gpt-5.4", stream: true }),
      })
    ).status;
  try {
    const granted = verify(d, grant(d, "builder").ticket)!,
      running = issue(d, granted),
      listing = issue(d, granted),
      other = session(d, "build");
    expect([await status(running), await status(listing)]).toEqual([200, 200]);
    expire(d, listing);
    expect([await status(running), await status(listing)]).toEqual([200, 401]);
    end(d, "builder");
    expect([await status(running), await status(other)]).toEqual([401, 200]);
    setRoute(d, "builder", route);
    expect(await status(running)).toBe(401);
  } finally {
    await layer.stop(true);
    await proxy.stop(true);
  }
});

test("a ticket starts and ends sessions of its own assignment only, and reaches no operator call", async () => {
  const d = dir();
  setup(d, [{ name: "a", provider: "codex" }]);
  setRoute(d, "one", route);
  setRoute(d, "two", route);
  certificates(d);
  const proxy = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (req.url.includes("/usage-queue") ? Response.json([]) : new Response("data: {}\n\n")),
  });
  const layer = start(d, 0, proxy.port!);
  const post = (path: string, token: string, init = {}) =>
    fetch(layer.url + path, { tls: clientTLS(d), method: "POST", headers: { Authorization: "Bearer " + token }, ...init });
  const launch = async (ticket: string) => ((await (await post("builder/launch", ticket)).json()) as { key: string }).key;
  const turn = async (key: string) => {
    const res = await post("v1/responses", key, { body: json({ model: "gpt-5.4", stream: true }) });
    await res.text();
    return res.status;
  };
  // Everything the operator owns, and the peer's part of what a builder call may change.
  const state = () =>
    readdirSync(d, { recursive: true, encoding: "utf8" })
      .filter((f) => statSync(join(d, f)).isFile() && !f.endsWith(".jsonl"))
      .toSorted()
      .map((f) => [f, readFileSync(join(d, f), "utf8")] as const);
  try {
    const one = grant(d, "one"),
      two = grant(d, "two");
    expect(one).toEqual({ agent: "one", owner: process.getuid!(), port: 18316, ca: clientTLS(d).ca.toString(), ticket: expect.any(String), order: expect.any(Number) });
    for (const [, text] of state()) for (const g of [one, two]) expect(text).not.toContain(g.ticket.split(".")[1]!);

    const before = state(),
      stranger = "one." + "0".repeat(64);
    for (const call of ["launch", "close", "end"])
      for (const token of ["", stranger, two.ticket.replace("two", "one")]) expect((await post("builder/" + call, token)).status).toBe(401);
    for (const path of ["builder/route", "builder/clear", "builder/grant", "builder/launch?agent=two", "builder/launch/two", "builder"])
      expect((await post(path, one.ticket, { body: json({ agent: "two", login: "a" }) })).status).toBe(404);
    expect((await post("builder/launch", one.ticket, { method: "GET" })).status).toBe(404);
    // A ticket opens no turn.
    expect(await turn(one.ticket)).toBe(401);
    expect(state()).toEqual(before);

    const first = await launch(one.ticket),
      second = await launch(one.ticket),
      peer = await launch(two.ticket);
    expect(first).toMatch(/^one\.[0-9a-f]{64}$/);
    expect([await turn(first), await turn(second), await turn(peer)]).toEqual([200, 200, 200]);
    // A session key starts no session and gives up no ticket.
    for (const call of ["launch", "end"]) expect((await post("builder/" + call, first)).status).toBe(401);
    expect((await post("builder/close", first)).status).toBe(204);
    expect([await turn(first), await turn(second), await turn(peer)]).toEqual([401, 200, 200]);

    expect((await post("builder/end", one.ticket)).status).toBe(204);
    expect([await turn(second), await turn(peer)]).toEqual([401, 200]);
    expect((await post("builder/launch", one.ticket)).status).toBe(401);
    // Back to where it was: the route stays, the peer keeps its ticket and session.
    const rest = ([f, text]: readonly [string, string]) => !f.startsWith("keys") && !(f.startsWith("tickets") && text.includes('"one"'));
    expect(state().filter(rest)).toEqual(before.filter(rest));

    const again = grant(d, "one"),
      newest = grant(d, "one");
    expect((await post("builder/launch", again.ticket)).status).toBe(401);
    // An operator's end that stopped after the route went: the name's next assignment takes no old ticket.
    rmSync(join(d, "agents", "one"));
    expect((await post("builder/launch", newest.ticket)).status).toBe(401);
    setRoute(d, "one", route);
    expect((await post("builder/launch", newest.ticket)).status).toBe(401);
    const final = grant(d, "one"),
      last = await launch(final.ticket);
    expect(await turn(last)).toBe(200);
    end(d, "one");
    setRoute(d, "one", route);
    expect(await turn(last)).toBe(401);
    expect((await post("builder/launch", final.ticket)).status).toBe(401);
    expect(await turn(peer)).toBe(200);
    expect(() => grant(d, "nobody")).toThrow();
  } finally {
    await layer.stop(true);
    await proxy.stop(true);
  }
});

/** A layer on a stand-in proxy, and what a builder can ask of it. */
function running(d: string) {
  const proxy = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (req.url.includes("/usage-queue") ? Response.json([]) : new Response("data: {}\n\n")),
  });
  const layer = start(d, 0, proxy.port!);
  const ask = async (path: string, token: string) => {
    const res = await fetch(layer.url + path, {
      tls: clientTLS(d),
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      ...(path === "v1/responses" ? { body: json({ model: "gpt-5.4", stream: true }) } : {}),
    });
    return { status: res.status, text: await res.text() };
  };
  return {
    turn: async (key: string) => (await ask("v1/responses", key)).status,
    call: async (what: string, token: string) => (await ask("builder/" + what, token)).status,
    launch: async (ticket: string) => (JSON.parse((await ask("builder/launch", ticket)).text) as { key: string }).key,
    stop: async () => {
      await layer.stop(true);
      await proxy.stop(true);
    },
  };
}

// What a slow launch or end does after its check, once the operator has moved on.
for (const how of ["the assignment ended and its name was used again", "a new grant took its place"])
  test("an obsolete launch or end leaves the replacement alone: " + how, async () => {
    const d = dir();
    setup(d, [{ name: "a", provider: "codex" }]);
    setRoute(d, "one", route);
    certificates(d);
    const w = running(d);
    try {
      const old = grant(d, "one").ticket,
        checked = verify(d, old)!,
        before = await w.launch(old);
      if (how.startsWith("the")) {
        end(d, "one");
        setRoute(d, "one", { ...route, mission: "next" });
        // No grant for the new assignment yet, so nothing may open a session of it.
        expect(await w.turn(issue(d, checked))).toBe(401);
      }
      const ticket = grant(d, "one").ticket,
        key = await w.launch(ticket),
        files = () => ["agents", "tickets"].flatMap((s) => readdirSync(join(d, s)).map((f) => readFileSync(join(d, s, f), "utf8"))),
        now = files();
      const late = issue(d, checked);
      expect([await w.turn(before), await w.turn(late), await w.turn(key)]).toEqual([401, 401, 200]);
      release(d, checked);
      expect(await w.turn(key)).toBe(200);
      expect(await w.turn(await w.launch(ticket))).toBe(200);
      for (const what of ["launch", "end"]) expect(await w.call(what, old)).toBe(401);
      expect(await w.turn(key)).toBe(200);
      expect(files()).toEqual(now);
    } finally {
      await w.stop();
    }
  });

/** A request sent by hand. Its body waits, so the test decides what happens before the layer lets it in. */
async function slowPost(d: string, port: number, key: string) {
  const body = json({ model: "gpt-5.4", stream: true });
  let text = "";
  const socket = connect({ host: "127.0.0.1", port, ca: clientTLS(d).ca });
  socket.setEncoding("utf8").on("data", (part: string) => (text += part));
  await once(socket, "secureConnect");
  socket.write("POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer " + key + "\r\nContent-Length: " + body.length + "\r\n\r\n");
  return {
    send: () => socket.write(body),
    has: async (part: string) => {
      while (!text.includes(part)) await once(socket, "data");
      return Number(text.split(" ")[1]);
    },
    close: () => socket.destroy(),
  };
}
/** Two logins, the name "one" at work for the mission first on login a, and a proxy that answers when the test says so. */
function first() {
  const d = dir(),
    path = join(d, "agents", "one"),
    asked: string[] = [],
    arrived = Promise.withResolvers<void>(),
    head = Promise.withResolvers<number>(),
    tail = Promise.withResolvers<void>();
  setup(d, ["a", "b"].map((name) => ({ name, provider: "codex" })));
  setRoute(d, "one", { ...route, mission: "first" });
  certificates(d);
  const ticket = grant(d, "one").ticket,
    key = issue(d, verify(d, ticket)!);
  const proxy = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json([]);
      asked.push(((await req.json()) as { model: string }).model);
      arrived.resolve();
      const status = await head.promise;
      return new Response(
        (async function* () {
          yield 'data: {"type":"response.created"}\n\n';
          await tail.promise;
          yield "data: " + json({ type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 2 } } }) + "\n\n";
        })(),
        { status, headers: { "x-cpa-trace-id": "00000000-0000-4000-8000-" + String(asked.length).padStart(12, "0") } },
      );
    },
  });
  const layer = start(d, 0, proxy.port!);
  const counts = () => (existsSync(join(d, "usage.jsonl")) ? rows(d, "usage.jsonl").map((r) => [r.login, r.mission, r.input]) : []);
  /** The operator gives the name to the mission second, on login b. */
  const reuse = () => {
    end(d, "one");
    setRoute(d, "one", { ...route, mission: "second", login: "b" });
  };
  /** Runs these calls of the layer, as the operator's own process, at the moment that the layer next reads this file.
   * A pipe takes the place of the file. Its reader waits until the calls are done, and still gets the text of before.
   * "cut" is an end that stopped after the route went. With `swept` false the operator has not removed dead sessions yet. */
  const during = (at: string, calls: [keyof typeof import("../login-layer/layer.ts") | "cut", ...unknown[]][], swept = true) => {
    const scene = dir(),
      now = join(scene, "now"),
      own = join(scene, "own"),
      fifo = join(scene, "fifo"),
      script = join(scene, "operator.ts");
    writeFileSync(now, readFileSync(at), { mode: 0o600 });
    // The writer keeps a name of its own for the pipe, because the other one takes the file's place.
    execFileSync("mkfifo", [own]);
    linkSync(own, fifo);
    writeFileSync(
      script,
      `import { closeSync, copyFileSync, cpSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
const [own, now, at, layer, d, calls, swept] = process.argv.slice(2), text = readFileSync(now), pipe = openSync(own, "w");
try {
  copyFileSync(now, now + "-back");
  renameSync(now + "-back", at);
  cpSync(d + "/keys", now + "-keys", { recursive: true });
  const operator = { ...(await import(layer)), cut: (d, agent) => rmSync(d + "/agents/" + agent) };
  for (const [name, ...args] of JSON.parse(calls)) operator[name](d, ...args);
  if (swept === "false") cpSync(now + "-keys", d + "/keys", { recursive: true });
  writeSync(pipe, text);
} finally {
  closeSync(pipe);
}`,
    );
    const child = Bun.spawn([process.execPath, script, own, now, at, join(import.meta.dir, "../login-layer/layer.ts"), d, json(calls), String(swept)], { stdio: ["ignore", "ignore", "inherit"] });
    children.push(child);
    renameSync(fifo, at);
    return child.exited;
  };
  const children: Bun.Subprocess[] = [];
  const stop = async () => {
    for (const child of children) child.kill();
    head.resolve(200);
    tail.resolve();
    await layer.stop(true);
    await proxy.stop(true);
  };
  return { d, path, ticket, key, asked, arrived: arrived.promise, head, tail, layer, counts, reuse, during, stop };
}

// The last check before the proxy reads the session, the route and the ticket, and the operator works in between. What
// goes on must have been valid together: nothing of before joined to something of after.
const a = { ...route, mission: "first" },
  b = { ...a, login: "b" },
  paused = { ...a, login: "" },
  second = { ...b, mission: "second" };
type Change = Parameters<ReturnType<typeof first>["during"]>[1];
const again: Change[number] = ["grant", "one"],
  ends: Change[number] = ["end", "one"],
  to = (r: typeof route): Change[number] => ["setRoute", "one", r];
for (const [what, before, file, calls, status, login, swept] of [
  // The ticket ends first, and then the route changes. The old ticket and the new login never were valid together.
  ...(["key", "ticket", "route"] as const).flatMap((file) => [
    ["active, new grant, then login b", a, file, [again, to(b)], 401],
    ["active, new grant, then paused", a, file, [again, to(paused)], 401],
    ["paused, new grant, then login b", paused, file, [again, to(b)], 401],
    ["paused, new grant", paused, file, [again], 401],
    ["active, new grant", a, file, [again], 401],
    ["active, the name is used again", a, file, [ends, to(second)], 401],
    ["active, the name is used again with a grant", a, file, [ends, to(second), again], 401],
    ["paused, the name is used again with a grant", paused, file, [ends, to(second), again], 401],
    ["active, the assignment ends", a, file, [ends], 401],
  ]),
  // The same with the dead session still there. Then the ticket itself must be missed, and it is: also a ticket that was
  // read just before it ended goes on only with the route from before that.
  ...(["key", "route", "ticket"] as const).flatMap((file) =>
    ([
      ["active, new grant, then login b, session not removed yet", a, [again, to(b)]],
      ["paused, new grant, then login b, session not removed yet", paused, [again, to(b)]],
      ["active, the name is used again, session not removed yet", a, [ends, to(second), again]],
    ] as [string, typeof route, Change][]).map(([what, before, calls]) =>
      file !== "ticket" ? [what, before, file, calls, 401, "", false] : before === a ? [what, before, file, calls, 200, "a", false] : [what, before, file, calls, 503, "", false],
    ),
  ),
  ["active, an end that was cut short, then the name is used again", a, "key", [["cut", "one"], to(second)], 401, "", false],
  // The ticket stays, so the request may go on, with the route as it was at the one moment that it was read.
  ["active, login b after the route is read", a, "route", [to(b)], 200, "a"],
  ["active, paused after the route is read", a, "route", [to(paused)], 200, "a"],
  ["paused, login b after the route is read", paused, "route", [to(b)], 503],
  ["active, login b before the route is read", a, "key", [to(b)], 200, "b"],
  ["active, paused before the route is read", a, "key", [to(paused)], 503],
  ["paused, login b before the route is read", paused, "key", [to(b)], 200, "b"],
  // By now the route has been read: only the ticket's end counts.
  ["active, login b while the ticket is read", a, "ticket", [to(b)], 200, "a"],
] as [string, typeof route, "key" | "ticket" | "route", Change, number, string?, boolean?][])
  test("one snapshot of what is valid together, at the reading of the " + file + ": " + what, async () => {
    const w = first();
    try {
      setRoute(w.d, "one", before);
      const at = { key: join(w.d, "keys", readdirSync(join(w.d, "keys"))[0]!), ticket: join(w.d, "tickets", readdirSync(join(w.d, "tickets"))[0]!), route: w.path }[file];
      // The check for strangers comes first. It is over when its reading is.
      const gate = w.during(w.path, []),
        request = await slowPost(w.d, w.layer.port!, w.key);
      expect(await gate).toBe(0);
      const change = w.during(at, calls, swept);
      w.head.resolve(200);
      w.tail.resolve();
      request.send();
      expect(await request.has(status === 200 ? "response.completed" : "\r\n\r\n")).toBe(status);
      expect(await change).toBe(0);
      request.close();
      expect(w.asked).toEqual(login ? [login + "/gpt-5.4"] : []);
      expect(w.counts()).toEqual(login ? [[login, "first", 5]] : []);
      expect(readdirSync(join(w.d, "blocked"))).toEqual([]);
      for (const f of ["alerts.jsonl", "limits.jsonl"]) if (!login) expect(existsSync(join(w.d, f))).toBe(false);
    } finally {
      await w.stop();
    }
  }, 30000);

test("one snapshot of what is valid together: a session that closes, or a file that cannot be read, lets nothing in", async () => {
  const w = first();
  try {
    const ask = async (change: () => Promise<number>) => {
      const gate = w.during(w.path, []),
        request = await slowPost(w.d, w.layer.port!, w.key);
      expect(await gate).toBe(0);
      const changed = change();
      request.send();
      const status = await request.has("\r\n\r\n");
      expect(await changed).toBe(0);
      request.close();
      return status;
    };
    for (const folder of ["agents", "tickets", "keys"]) {
      expect(await ask(async () => (chmodSync(join(w.d, folder), 0), 0))).toBe(401);
      chmodSync(join(w.d, folder), 0o700);
    }
    expect(await ask(() => w.during(w.path, [["expire", w.key]]))).toBe(401);
    expect(w.asked).toEqual([]);
    expect(w.counts()).toEqual([]);
    expect(readdirSync(join(w.d, "blocked"))).toEqual([]);
  } finally {
    await w.stop();
  }
}, 30000);

// The check for strangers has passed, and the body is still on its way.
for (const [what, change, status, asked] of [
  ["nothing changes", () => {}, 200, ["a/gpt-5.4"]],
  ["the builder ends its grant", async (w) => {
    const res = await fetch(w.layer.url + "builder/end", { tls: clientTLS(w.d), method: "POST", headers: { Authorization: "Bearer " + w.ticket } });
    expect(res.status).toBe(204);
  }, 401, []],
  ["a new grant takes its place", (w) => void grant(w.d, "one"), 401, []],
  ["the assignment ends and its name is used again", (w) => (w.reuse(), void grant(w.d, "one")), 401, []],
] as [string, (w: ReturnType<typeof first>) => void | Promise<void>, number, string[]][])
  test("one snapshot lets a request in once its body is there: " + what, async () => {
    const w = first();
    try {
      const gate = w.during(w.path, []),
        request = await slowPost(w.d, w.layer.port!, w.key);
      expect(await gate).toBe(0);
      // A stranger is sent away before its body comes.
      const stranger = await slowPost(w.d, w.layer.port!, "one." + "0".repeat(64));
      expect(await stranger.has("unauthorized")).toBe(401);
      stranger.close();
      await change(w);
      w.head.resolve(200);
      w.tail.resolve();
      request.send();
      expect(await request.has(status === 200 ? "response.completed" : "unauthorized")).toBe(status);
      request.close();
      expect(w.asked).toEqual(asked);
      expect(w.counts()).toEqual(status === 200 ? [["a", "first", 5]] : []);
    } finally {
      await w.stop();
    }
  }, 30000);

for (const status of [200, 401])
  test("one snapshot stays with a request at the proxy when its name is used again: answer " + status, async () => {
    const w = first();
    try {
      const request = await slowPost(w.d, w.layer.port!, w.key);
      request.send();
      await w.arrived;
      if (status === 200) {
        // The stream has begun before the change, and goes on after it.
        w.head.resolve(status);
        await request.has("response.created");
      }
      w.reuse();
      const key = session(w.d, "one");
      w.head.resolve(status);
      w.tail.resolve();
      expect(await request.has("response.completed")).toBe(status);
      request.close();
      expect(w.counts()).toEqual(status === 200 ? [["a", "first", 5]] : []);
      // The account that refused is blocked, not the one that has the name now.
      expect(readdirSync(join(w.d, "blocked"))).toEqual(status === 200 ? [] : ["a"]);
      if (status === 401) expect(rows(w.d, "alerts.jsonl")).toMatchObject([{ login: "a" }]);
      // The old session is dead, and the new one has its own login.
      for (const [k, is] of [[w.key, 401], [key, status]] as const) {
        const later = await slowPost(w.d, w.layer.port!, k);
        later.send();
        expect(await later.has(is === 401 && k === w.key ? "unauthorized" : "response.completed")).toBe(is);
        later.close();
      }
      expect(w.asked).toEqual(["a/gpt-5.4", "b/gpt-5.4"]);
      expect(w.counts()).toEqual(status === 200 ? [["a", "first", 5], ["b", "second", 5]] : []);
    } finally {
      await w.stop();
    }
  }, 30000);

test("a revocation says it is done only when the sessions are dead, and can be run again after a cut", async () => {
  const d = dir();
  setup(d, [{ name: "a", provider: "codex" }]);
  for (const agent of ["one", "two"]) setRoute(d, agent, route);
  certificates(d);
  const w = running(d);
  const fresh = async (agent = "one") => {
    const { ticket } = grant(d, agent);
    return { ticket, key: await w.launch(ticket) };
  };
  /** One folder of the services as a full disk, a wrong mode or a lost mount leaves it, for one step. */
  const broken = async <T>(folder: string, mode: number, step: () => T | Promise<T>) => {
    chmodSync(join(d, folder), mode);
    try {
      return await step();
    } finally {
      chmodSync(join(d, folder), 0o700);
    }
  };
  try {
    const peer = await fresh("two");
    // Not ended, and not said to be: the ticket cannot be removed, or nobody can tell whether it is there.
    for (const [folder, mode] of [["tickets", 0o500], ["tickets", 0], ["agents", 0]] as const) {
      const { ticket, key } = await fresh();
      expect([folder, mode, await broken(folder, mode, () => w.call("end", ticket))]).toEqual([folder, mode, 500]);
      expect(await w.turn(key)).toBe(200);
      expect(await w.call("end", ticket)).toBe(204);
      expect([await w.turn(key), await w.call("launch", ticket), await w.call("end", ticket)]).toEqual([401, 401, 401]);
    }
    // Ended, although the session files could not be cleaned up. They stay dead when they are back.
    for (const mode of [0o500, 0]) {
      const { ticket, key } = await fresh();
      expect(await broken("keys", mode, () => w.call("end", ticket))).toBe(204);
      expect(readdirSync(join(d, "keys"))).toHaveLength(2);
      expect([await w.turn(key), await w.call("launch", ticket), await w.call("end", ticket)]).toEqual([401, 401, 401]);
      await fresh();
      expect(readdirSync(join(d, "keys"))).toHaveLength(2);
    }
    // A close that could not remove the session.
    {
      const { key } = await fresh();
      for (const mode of [0o500, 0]) expect(await broken("keys", mode, () => w.call("close", key))).toBe(500);
      expect(await w.turn(key)).toBe(200);
      expect([await w.call("close", key), await w.turn(key), await w.call("close", key)]).toEqual([204, 401, 401]);
    }
    // The operator's end: first with the route still there, then cut after the route went.
    const { ticket, key } = await fresh();
    await expect(broken("agents", 0o500, () => end(d, "one"))).rejects.toThrow();
    expect(await w.turn(key)).toBe(200);
    await expect(broken("tickets", 0o500, () => end(d, "one"))).rejects.toThrow();
    expect(await w.turn(key)).toBe(401);
    end(d, "one");
    expect(() => end(d, "one")).toThrow("No assignment one.");
    setRoute(d, "one", route);
    expect([await w.turn(key), await w.call("launch", ticket)]).toEqual([401, 401]);
    // A grant that cannot end the one before is not given.
    const last = await fresh();
    await expect(broken("tickets", 0, () => grant(d, "one"))).rejects.toThrow();
    expect(await w.turn(last.key)).toBe(200);
    expect(await w.turn(peer.key)).toBe(200);
  } finally {
    await w.stop();
  }
});

/** Logins a and b with a session each, on a proxy that answers with this status and counts what it was asked. */
function accounts() {
  const d = dir(),
    folder = join(d, "blocked"),
    asked: string[] = [],
    proxy = { answer: (): number | Promise<number> => 200 };
  setup(d, ["a", "b"].map((name) => ({ name, provider: "codex" })));
  setRoute(d, "one", route);
  setRoute(d, "two", { ...route, login: "b" });
  certificates(d);
  const keys = { a: session(d, "one"), b: session(d, "two") };
  const server = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    // Some requests here wait for the whole test. Bun would cut them after 10 seconds.
    idleTimeout: 0,
    async fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json([]);
      asked.push(((await req.json()) as { model: string }).model);
      const answer = "data: " + json({ type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 2 } } }) + "\n\n";
      return new Response(answer, { status: await proxy.answer(), headers: { "x-cpa-trace-id": "00000000-0000-4000-8000-" + String(asked.length).padStart(12, "0") } });
    },
  });
  let layer: { url: URL | string; stop: (now: boolean) => unknown } = start(d, 0, server.port!);
  /** The layer in a process of its own from now on. The one before gets no time to tidy up. */
  const fresh = async (first = "") => {
    await layer.stop(true);
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `${first}
const { start } = await import(${json(join(import.meta.dir, "../login-layer/layer.ts"))});
console.log(String(start(${json(d)}, 0, ${server.port}).url));`,
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
    );
    layer = { url: "", stop: () => (child.kill("SIGKILL"), child.exited) };
    layer.url = new TextDecoder().decode((await child.stdout.getReader().read()).value).trim();
  };
  /** The operator's own command. */
  const control = async (...args: string[]) => {
    for (const f of ["kit.ts", "layer.ts", "outcomes.ts", "common.ts", "control"]) copyFileSync(join(import.meta.dir, "../login-layer", f), join(d, f));
    if (!existsSync(join(d, "bun"))) symlinkSync(process.execPath, join(d, "bun"));
    const child = Bun.spawn([join(d, "control"), ...args], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    return { code: await child.exited, err: (await new Response(child.stderr).text()).trim() };
  };
  const notes = () => readdirSync(d).filter((f) => f.startsWith("pending-")).map((f) => f.split(".")[0]!.slice(8) + ":" + readFileSync(join(d, f), "utf8"));
  const ask = async (login: "a" | "b") => {
    const res = await fetch(layer.url + "v1/responses", {
      tls: clientTLS(d),
      method: "POST",
      headers: { Authorization: "Bearer " + keys[login] },
      body: json({ model: "gpt-5.4", stream: true }),
    });
    return [res.status, res.headers.get("x-mission"), await res.text()] as const;
  };
  const written = () => ["usage", "alerts"].map((f) => (existsSync(join(d, f + ".jsonl")) ? readFileSync(join(d, f + ".jsonl"), "utf8") : ""));
  /** A new layer on the same kit. It has nothing of the old one's memory. */
  const restart = async () => {
    await layer.stop(true);
    layer = start(d, 0, server.port!);
  };
  /** What each login gets now. Nothing else may happen to one that is refused here. */
  const both = async () => {
    const said: Record<string, string | number> = {};
    for (const login of ["a", "b"] as const) {
      const before = [asked.length, ...written()],
        [status, mark] = await ask(login);
      if (status !== 200) expect([asked.length, ...written()]).toEqual(before);
      else expect(asked.at(-1)).toBe(login + "/gpt-5.4");
      said[login] = status === 200 ? 200 : mark!;
    }
    return said;
  };
  const states = () => ["a", "b"].map((l) => (existsSync(join(d, "block-" + l)) ? readFileSync(join(d, "block-" + l), "utf8") : null));
  /** The login refuses, and this happens while the request is at the proxy. */
  const refuse = async (login: "a" | "b", status = 401, meanwhile = () => {}) => {
    proxy.answer = () => (meanwhile(), status);
    expect((await ask(login)).slice(0, 2)).toEqual([status, "blocked"]);
    proxy.answer = () => 200;
  };
  const stop = async () => {
    if (existsSync(folder)) chmodSync(folder, 0o700);
    await layer.stop(true);
    await server.stop(true);
  };
  return { d, folder, asked, proxy, keys, ask, written, both, states, refuse, restart, stop, fresh, control, notes, url: () => String(layer.url) };
}
const unknown = [503, "block-state-unknown", json({ error: { type: "block-state-unknown", message: "Mission block-state-unknown" } })] as const;

for (const [what, lose, code] of [
  ["not readable", (f) => chmodSync(f, 0), "EACCES"],
  ["not listable", (f) => chmodSync(f, 0o300), "EACCES"],
  ["listable only", (f) => chmodSync(f, 0o600), "EACCES"],
  ["missing", () => {}, "ENOENT"],
  ["a file", (f) => writeFileSync(f, ""), "ENOTDIR"],
] as [string, (folder: string) => void, string][])
  test("block state that nobody can tell sends nothing on, and comes back as it was: the folder is " + what, async () => {
    const w = accounts(),
      away = w.folder + "-away",
      gone = code !== "EACCES";
    try {
      writeFileSync(join(w.folder, "a"), "401", { mode: 0o600 });
      expect((await w.ask("a"))[1]).toBe("blocked");
      expect((await w.ask("b"))[0]).toBe(200);
      const asked = [...w.asked],
        written = w.written();
      expect(asked).toEqual(["b/gpt-5.4"]);
      if (gone) renameSync(w.folder, away);
      lose(w.folder);
      // The fixture is real: this account has no way in, as a root account would have.
      expect(() => (readdirSync(w.folder), statSync(join(w.folder, "a")))).toThrow(code);
      // The blocked login, and the one that has no block, for as long as it lasts.
      for (const login of ["a", "b", "a", "b"] as const) expect(await w.ask(login)).toEqual(unknown);
      expect(w.asked).toEqual(asked);
      expect(w.written()).toEqual(written);
      if (gone) {
        rmSync(w.folder, { force: true });
        renameSync(away, w.folder);
      } else chmodSync(w.folder, 0o700);
      expect((await w.ask("a")).slice(0, 2)).toEqual([403, "blocked"]);
      expect((await w.ask("b"))[0]).toBe(200);
      clearBlock(w.d, "a");
      expect((await w.ask("a"))[0]).toBe(200);
      expect(w.asked).toEqual([...asked, "b/gpt-5.4", "a/gpt-5.4"]);
    } finally {
      await w.stop();
    }
  });

test("block state counts any marker of that name, and an empty folder that works lets both logins through", async () => {
  const w = accounts();
  try {
    for (const login of ["a", "b"] as const) expect((await w.ask(login))[0]).toBe(200);
    // A link to nowhere looks absent to a plain check.
    symlinkSync(join(w.d, "nowhere"), join(w.folder, "a"));
    expect((await w.ask("a")).slice(0, 2)).toEqual([403, "blocked"]);
    expect((await w.ask("b"))[0]).toBe(200);
    expect(w.asked).toEqual(["a/gpt-5.4", "b/gpt-5.4", "b/gpt-5.4"]);
  } finally {
    await w.stop();
  }
});

test("block state is asked for once the body is there, and a stream that has begun does not need it", async () => {
  const w = first(),
    folder = join(w.d, "blocked");
  try {
    const running = await slowPost(w.d, w.layer.port!, w.key);
    running.send();
    w.head.resolve(200);
    await running.has("response.created");
    const gate = w.during(w.path, []),
      waiting = await slowPost(w.d, w.layer.port!, w.key);
    expect(await gate).toBe(0);
    chmodSync(folder, 0);
    waiting.send();
    expect(await waiting.has("block-state-unknown")).toBe(503);
    expect(w.asked).toEqual(["a/gpt-5.4"]);
    w.tail.resolve();
    expect(await running.has("response.completed")).toBe(200);
    expect(w.counts()).toEqual([["a", "first", 5]]);
    for (const r of [running, waiting]) r.close();
  } finally {
    chmodSync(folder, 0o700);
    await w.stop();
  }
}, 30000);

for (const mode of [0o700, 0])
  test("block state gives one alert when two requests are refused at once: the folder has mode " + mode.toString(8), async () => {
    const w = accounts(),
      both = Promise.withResolvers<number>();
    try {
      w.proxy.answer = () => {
        if (w.asked.length === 2) {
          chmodSync(w.folder, mode);
          both.resolve(403);
        }
        return both.promise;
      };
      const said = await Promise.all([w.ask("a"), w.ask("a")]);
      expect(said.map((s) => s.slice(0, 2))).toEqual([[403, "blocked"], [403, "blocked"]]);
      expect(w.asked).toHaveLength(2);
      expect(rows(w.d, "alerts.jsonl")).toHaveLength(1);
    } finally {
      await w.stop();
    }
  });

const bad = "block-state-unknown";
for (const status of [401, 403])
  for (const mode of [0o500, 0])
    for (const repair of ["before the restart", "after the restart"])
      test(`block kept: a ${status} whose marker cannot be saved in a folder of mode ${mode.toString(8)}, repaired ${repair}`, async () => {
        const w = accounts();
        try {
          await w.refuse("a", status, () => chmodSync(w.folder, mode));
          expect(() => writeFileSync(join(w.folder, "probe"), "")).toThrow("EACCES");
          const broken = mode ? { a: "blocked", b: 200 } : { a: bad, b: bad };
          expect(await w.both()).toEqual(broken);
          if (repair.startsWith("before")) chmodSync(w.folder, 0o700);
          await w.restart();
          expect(await w.both()).toEqual(repair.startsWith("before") ? { a: "blocked", b: 200 } : broken);
          chmodSync(w.folder, 0o700);
          expect(existsSync(join(w.folder, "a"))).toBe(false);
          for (let i = 0; i < 2; i++) expect(await w.both()).toEqual({ a: "blocked", b: 200 });
          expect(w.asked.filter((m) => m.startsWith("a/"))).toHaveLength(1);
          expect(rows(w.d, "alerts.jsonl")).toMatchObject([{ login: "a", status, event: "blocked" }]);
          clearBlock(w.d, "a");
          await w.restart();
          expect(await w.both()).toEqual({ a: 200, b: 200 });
        } finally {
          await w.stop();
        }
      });

for (const restart of [false, true])
  test("block kept: an empty folder takes the place of the old one, and only the cleared login goes on" + (restart ? ", after a restart" : ""), async () => {
    const w = accounts();
    try {
      await w.refuse("a");
      await w.refuse("b", 403);
      expect(await w.both()).toEqual({ a: "blocked", b: "blocked" });
      clearBlock(w.d, "a");
      expect(await w.both()).toEqual({ a: 200, b: "blocked" });
      rmSync(w.folder, { recursive: true });
      if (restart) await w.restart();
      expect(await w.both()).toEqual({ a: bad, b: bad });
      // Nobody can tell what was in it, so nobody clears.
      expect(() => clearBlock(w.d, "b")).toThrow("ENOENT");
      mkdirSync(w.folder, { mode: 0o700 });
      if (restart) await w.restart();
      expect(await w.both()).toEqual({ a: 200, b: "blocked" });
      expect(w.states()).toEqual(["c", "b"]);
      clearBlock(w.d, "b");
      if (restart) await w.restart();
      expect(await w.both()).toEqual({ a: 200, b: 200 });
      expect(() => clearBlock(w.d, "b")).toThrow("No block for b.");
      expect(() => clearBlock(w.d, "other")).toThrow("No login other.");
    } finally {
      await w.stop();
    }
  });

test("block kept: a clear that fails or stops half way has cleared nothing, and can be run again", async () => {
  const w = accounts(),
    marker = join(w.folder, "a"),
    state = join(w.d, "block-a");
  /** Blocked now, after a restart and with a new folder, until the clear is run again. */
  const still = async () => {
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    await w.restart();
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    rmSync(w.folder, { recursive: true });
    mkdirSync(w.folder, { mode: 0o700 });
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    clearBlock(w.d, "a");
    expect(await w.both()).toEqual({ a: 200, b: 200 });
  };
  try {
    // The marker cannot be removed.
    await w.refuse("a");
    chmodSync(w.folder, 0o500);
    expect(() => clearBlock(w.d, "a")).toThrow("EACCES");
    chmodSync(w.folder, 0o700);
    await still();
    // The same when only the marker said it: the state is told first.
    writeFileSync(marker, "401", { mode: 0o600 });
    chmodSync(w.folder, 0o500);
    expect(() => clearBlock(w.d, "a")).toThrow("EACCES");
    expect(w.states()).toEqual(["b?", "c"]);
    chmodSync(w.folder, 0o700);
    await still();
    // The state cannot be written.
    await w.refuse("a");
    chmodSync(state, 0o400);
    expect(() => clearBlock(w.d, "a")).toThrow("EACCES");
    chmodSync(state, 0o600);
    expect(existsSync(marker)).toBe(true);
    await still();
    // Stopped after the marker went.
    await w.refuse("a");
    rmSync(marker);
    await still();
  } finally {
    await w.stop();
  }
});

for (const [what, lose, says] of [
  ["missing", (f) => rmSync(f), null],
  ["empty", (f) => writeFileSync(f, ""), null],
  ["longer than it can be", (f) => writeFileSync(f, "cc"), null],
  ["another letter", (f) => writeFileSync(f, "x"), null],
  ["not readable", (f) => chmodSync(f, 0), "EACCES"],
  ["not writable, so that no refusal could be noted", (f) => chmodSync(f, 0o400), "EACCES"],
] as [string, (file: string) => void, string | null][])
  test("block kept: a state that says nothing sure lets nothing through, for that login only: it is " + what, async () => {
    const w = accounts(),
      state = join(w.d, "block-a");
    try {
      expect(await w.both()).toEqual({ a: 200, b: 200 });
      lose(state);
      expect(await w.both()).toEqual({ a: bad, b: 200 });
      await w.restart();
      expect(await w.both()).toEqual({ a: bad, b: 200 });
      // Making the kit again does not clear it either.
      setup(w.d, ["a", "b"].map((name) => ({ name, provider: "codex" })));
      expect(await w.both()).toEqual({ a: bad, b: 200 });
      if (says) {
        if (what === "not readable") expect(() => clearBlock(w.d, "a")).toThrow(says);
        chmodSync(state, 0o600);
      } else clearBlock(w.d, "a");
      expect(await w.both()).toEqual({ a: 200, b: 200 });
      expect([w.states()[0], statSync(state).mode & 0o777]).toEqual(["c", 0o600]);
    } finally {
      await w.stop();
    }
  });

test("block kept: a kit from before has markers only: they still count, and the other logins wait for the operator", async () => {
  const w = accounts();
  try {
    for (const l of ["a", "b"]) rmSync(join(w.d, "block-" + l));
    writeFileSync(join(w.folder, "a"), "401", { mode: 0o600 });
    expect(await w.both()).toEqual({ a: "blocked", b: bad });
    expect(w.states()).toEqual(["b", null]);
    rmSync(w.folder, { recursive: true });
    mkdirSync(w.folder, { mode: 0o700 });
    await w.restart();
    expect(await w.both()).toEqual({ a: "blocked", b: bad });
    clearBlock(w.d, "b");
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
  } finally {
    await w.stop();
  }
});

test("block kept: a refusal is noted although the state is shut or replaced while the request is at the proxy", async () => {
  const w = accounts(),
    state = join(w.d, "block-a"),
    fresh = (mode: number) => {
      rmSync(state);
      writeFileSync(state, "c", { mode });
    },
    repair = () => (chmodSync(state, 0o600), chmodSync(w.folder, 0o700));
  try {
    // Shut: it was open for writing before the request went.
    await w.refuse("a", 401, () => (chmodSync(state, 0), chmodSync(w.folder, 0o500)));
    repair();
    await w.restart();
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    clearBlock(w.d, "a");
    // Replaced: the new one says it too.
    await w.refuse("a", 401, () => (fresh(0o600), chmodSync(w.folder, 0o500)));
    repair();
    await w.restart();
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    clearBlock(w.d, "a");
    // Replaced by one that is shut: memory holds the block until it can be written.
    await w.refuse("a", 401, () => (fresh(0o400), chmodSync(w.folder, 0o500)));
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    expect(w.states()).toEqual(["c", "c"]);
    repair();
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    expect(w.states()).toEqual(["b", "c"]);
    await w.restart();
    expect(await w.both()).toEqual({ a: "blocked", b: 200 });
    clearBlock(w.d, "a");
    expect(await w.both()).toEqual({ a: 200, b: 200 });
  } finally {
    await w.stop();
  }
});

test("block kept: the layer notes a marker without undoing a clear that comes first", async () => {
  const w = first();
  try {
    writeFileSync(join(w.d, "blocked", "a"), "401", { mode: 0o600 });
    const operator = Bun.spawn(["flock", join(w.d, "lock"), "sh", "-c", "echo held; read x"], { stdin: "pipe", stdout: "pipe" });
    try {
      await operator.stdout.getReader().read();
      const gate = w.during(w.path, []),
        request = await slowPost(w.d, w.layer.port!, w.key);
      expect(await gate).toBe(0);
      const last = w.during(w.path, []);
      request.send();
      // The layer has seen the marker now, and waits for its turn.
      expect(await last).toBe(0);
      clearBlock(w.d, "a");
      operator.stdin.end();
      expect(await request.has("\r\n\r\n")).toBe(403);
      request.close();
    } finally {
      operator.kill();
    }
    expect(readFileSync(join(w.d, "block-a"), "utf8")).toBe("c");
    expect(w.asked).toEqual([]);
  } finally {
    await w.stop();
  }
}, 30000);

/** Shuts both places of a block of login a: a new state that says clear and cannot be written, and the marker folder. */
function shut(w: ReturnType<typeof accounts>, folder = true) {
  const state = join(w.d, "block-a"),
    says = readFileSync(state, "utf8");
  rmSync(state);
  writeFileSync(state, says, { mode: 0o400 });
  if (folder) chmodSync(w.folder, 0o500);
  expect(() => writeFileSync(state, "b")).toThrow("EACCES");
  return () => (chmodSync(state, 0o600), chmodSync(w.folder, 0o700));
}
/** Two requests of login a at the proxy. The test gives each its answer. */
async function pair(w: ReturnType<typeof accounts>) {
  const answers = [0, 1].map(() => Promise.withResolvers<number>()),
    from = w.asked.length;
  w.proxy.answer = () => answers[w.asked.length - from - 1]!.promise;
  const said: ReturnType<typeof w.ask>[] = [];
  for (const i of [0, 1]) {
    said.push(w.ask("a"));
    // The layer can die before the answer.
    said[i]!.catch(() => {});
    while (w.asked.length <= from + i) await Bun.sleep(5);
  }
  w.proxy.answer = () => 200;
  return async (i: number, status: number) => {
    answers[i]!.resolve(status);
    const [is, mark] = await said[i]!;
    expect([is, mark]).toEqual([status, status === 200 ? null : "blocked"]);
  };
}
const onlyA = { a: "blocked", b: 200 },
  free = { a: 200, b: 200 },
  done = { code: 0, err: "" };

for (const status of [401, 403])
  for (const order of ["repaired, then a new process", "a new process, then repaired"])
    test(`block noted: a ${status} whose state and marker both cannot be written: ${order}`, async () => {
      const w = accounts();
      let repair = () => {};
      try {
        await w.fresh();
        await w.refuse("a", status, () => (repair = shut(w)));
        // Neither place has it. The note of the request does.
        expect([w.states(), readdirSync(w.folder), w.notes()]).toEqual([["c", "c"], [], ["a:" + String(status)[2]]]);
        expect(await w.both()).toEqual(onlyA);
        for (const step of order.startsWith("rep") ? [repair, w.fresh] : [w.fresh, repair]) {
          await step();
          for (let i = 0; i < 2; i++) expect(await w.both()).toEqual(onlyA);
        }
        expect([w.states(), readFileSync(join(w.folder, "a"), "utf8"), w.notes()]).toEqual([["b", "c"], String(status), []]);
        await w.fresh();
        expect(await w.both()).toEqual(onlyA);
        expect(w.asked.filter((m) => m.startsWith("a/"))).toHaveLength(1);
        expect(rows(w.d, "usage.jsonl").filter((r) => r.login === "a")).toEqual([]);
        expect(rows(w.d, "alerts.jsonl")).toMatchObject([{ login: "a", status }]);
        expect(await w.control("clear", "a")).toEqual(done);
        for (const step of [() => {}, w.fresh]) {
          await step();
          expect(await w.both()).toEqual(free);
        }
      } finally {
        await w.stop();
      }
    }, 30000);

test("block noted: a layer that dies while a request waits leaves its login in doubt, until the operator clears it", async () => {
  const w = accounts();
  try {
    await w.fresh();
    const never = Promise.withResolvers<number>();
    w.proxy.answer = () => never.promise;
    const cut = w.ask("a").catch(() => "cut");
    while (!w.asked.length) await Bun.sleep(5);
    expect(w.notes()).toEqual(["a:w"]);
    // Others may use the login meanwhile, with a note of their own.
    w.proxy.answer = () => 200;
    expect(await w.both()).toEqual(free);
    expect(w.notes()).toEqual(["a:w"]);
    await w.fresh();
    expect(await cut).toBe("cut");
    never.resolve(200);
    for (const step of [() => {}, w.fresh, () => w.control("init", "a", "b")]) {
      await step();
      expect(await w.both()).toEqual({ a: bad, b: 200 });
    }
    expect(await w.control("clear", "a")).toEqual(done);
    for (const step of [() => {}, w.fresh]) {
      await step();
      expect(await w.both()).toEqual(free);
    }
    expect(w.notes()).toEqual([]);
  } finally {
    await w.stop();
  }
}, 30000);

test("block noted: a request that cannot be noted does not go on", async () => {
  const w = accounts();
  try {
    await w.fresh();
    expect(await w.both()).toEqual(free);
    chmodSync(w.d, 0o500);
    expect(() => writeFileSync(join(w.d, "probe"), "")).toThrow("EACCES");
    for (const step of [() => {}, w.fresh]) {
      await step();
      expect(await w.both()).toEqual({ a: bad, b: bad });
    }
    chmodSync(w.d, 0o700);
    expect(await w.both()).toEqual(free);
    expect(w.asked).toHaveLength(4);
  } finally {
    chmodSync(w.d, 0o700);
    await w.stop();
  }
}, 30000);

for (const [what, order] of [["the refusal comes first", [1, 0]], ["the refusal comes last", [0, 1]]] as const)
  test("block noted: a request that ends well leaves the refusal of another one alone: " + what, async () => {
    const w = accounts();
    let repair = () => {};
    try {
      await w.fresh();
      const answer = await pair(w);
      expect(w.notes()).toEqual(["a:w", "a:w"]);
      repair = shut(w);
      for (const i of order) await answer(i, i ? 401 : 200);
      expect(w.notes()).toEqual(["a:1"]);
      expect(await w.both()).toEqual(onlyA);
      await w.fresh();
      repair();
      expect(await w.both()).toEqual(onlyA);
      await w.fresh();
      expect(await w.both()).toEqual(onlyA);
      expect(rows(w.d, "usage.jsonl").filter((r) => r.login === "a")).toHaveLength(1);
      expect(await w.control("clear", "a")).toEqual(done);
      expect(await w.both()).toEqual(free);
    } finally {
      await w.stop();
    }
  }, 30000);

test("block noted: an answer that blames no login leaves nothing in doubt, also when its note cannot be removed", async () => {
  const w = accounts();
  try {
    await w.fresh();
    // The builder goes away while its request waits.
    const never = Promise.withResolvers<number>(),
      gone = new AbortController();
    w.proxy.answer = () => never.promise;
    const cut = fetch(w.url() + "v1/responses", { tls: clientTLS(w.d), method: "POST", signal: gone.signal as never, headers: { Authorization: "Bearer " + w.keys.a }, body: json({ model: "gpt-5.4", stream: true }) }).catch(() => "cut");
    while (!w.asked.length) await Bun.sleep(5);
    gone.abort();
    expect(await cut).toBe("cut");
    while (w.notes().length) await Bun.sleep(5);
    never.resolve(200);
    // The kit's folder is shut while the request is at the proxy: the open note still gets the end.
    writeFileSync(join(w.d, "usage.jsonl"), "", { mode: 0o600 });
    w.proxy.answer = () => (chmodSync(w.d, 0o500), 200);
    expect((await w.ask("a"))[0]).toBe(200);
    w.proxy.answer = () => 200;
    expect(w.notes()).toEqual(["a:d"]);
    chmodSync(w.d, 0o700);
    await w.fresh();
    expect(w.notes()).toEqual([]);
    expect(await w.both()).toEqual(free);
  } finally {
    chmodSync(w.d, 0o700);
    await w.stop();
  }
}, 30000);

test("clear and an open note: the layer reads a past doubt meanwhile, and one clear is enough", async () => {
  const w = accounts(),
    [arm, reading, go] = ["arm", "reading", "go"].map((f) => join(w.d, f)) as [string, string, string];
  try {
    // The refusal cannot be written down. Later the layer stands still in the middle of a read of that note.
    await w.fresh(`const fs = require("node:fs"), real = { ...fs };
fs.writeSync = (fd, text, ...rest) => {
  if (text === "3") throw Object.assign(Error("EIO: made up"), { code: "EIO" });
  return real.writeSync(fd, text, ...rest);
};
fs.readFileSync = (path, ...rest) => {
  if (!String(path).includes("/pending-a.") || !real.existsSync(${json(arm)})) return real.readFileSync(path, ...rest);
  real.rmSync(${json(arm)});
  const fd = real.openSync(path, "r");
  try {
    real.writeFileSync(${json(reading)}, "");
    while (!real.existsSync(${json(go)})) Bun.sleepSync(5);
    return real.readFileSync(fd, ...rest);
  } finally {
    real.closeSync(fd);
  }
};`);
    await w.refuse("a", 403);
    expect([await w.both(), w.notes()]).toEqual([{ a: bad, b: 200 }, ["a:w"]]);
    writeFileSync(arm, "");
    const asked = w.ask("a");
    asked.catch(() => {});
    while (!existsSync(reading)) await Bun.sleep(5);
    expect(await w.control("clear", "a")).toEqual(done);
    expect(w.notes()).toEqual([]);
    writeFileSync(go, "");
    await asked;
    for (const step of [() => {}, w.fresh]) {
      await step();
      expect([await w.both(), w.notes()]).toEqual([free, []]);
    }
    expect((await w.control("clear", "a")).err).toContain("No block for a.");
  } finally {
    await w.stop();
  }
});

for (const written of [true, false])
  test("clear and an open note: a request still waits and its note is read too, then its refusal " + (written ? "is written down" : "cannot be written down"), async () => {
    const w = accounts(),
      late = Promise.withResolvers<number>();
    try {
      await w.fresh(`const fs = require("node:fs"), real = { ...fs }, held = [];
fs.writeSync = (fd, text, ...rest) => {
  if (text === "3" && ${!written}) throw Object.assign(Error("EIO: made up"), { code: "EIO" });
  return real.writeSync(fd, text, ...rest);
};
fs.renameSync = (from, to) => {
  real.renameSync(from, to);
  if (String(to).includes("/pending-a.")) held.push(real.openSync(to, "r"));
};`);
      w.proxy.answer = () => late.promise;
      const waits = w.ask("a");
      waits.catch(() => {});
      while (!w.asked.length) await Bun.sleep(5);
      w.proxy.answer = () => 401;
      expect((await w.ask("a"))[0]).toBe(401);
      w.proxy.answer = () => 200;
      expect(await w.control("clear", "a")).toEqual(done);
      expect([await w.both(), w.notes()]).toEqual([free, ["a:w"]]);
      late.resolve(403);
      expect((await waits).slice(0, 2)).toEqual([403, "blocked"]);
      for (const step of [() => {}, w.fresh]) {
        await step();
        expect(await w.both()).toEqual({ a: written ? "blocked" : bad, b: 200 });
      }
      expect(await w.control("clear", "a")).toEqual(done);
      expect([await w.both(), w.notes()]).toEqual([free, []]);
    } finally {
      await w.stop();
    }
  });

for (const status of [401, 403])
  for (const folder of [false, true])
    test(`clear is final: a ${status} that the state ${folder ? "and the marker" : ""} could not take, then repair and clear at once`, async () => {
      const w = accounts();
      let repair = () => {};
      try {
        await w.fresh();
        await w.refuse("b", 403);
        await w.refuse("a", status, () => (repair = shut(w, folder)));
        expect(w.states()).toEqual(["c", "b"]);
        // Not yet: the state cannot be told. It says so, and nothing is cleared.
        expect((await w.control("clear", "a")).code).toBe(1);
        expect(await w.both()).toEqual({ a: "blocked", b: "blocked" });
        repair();
        expect(await w.control("clear", "a")).toEqual(done);
        const after = { a: 200, b: "blocked" };
        for (const step of [() => {}, () => {}, w.fresh, w.fresh]) {
          await step();
          expect(await w.both()).toEqual(after);
          expect([w.states(), readdirSync(w.folder), w.notes()]).toEqual([["c", "b"], ["b"], []]);
        }
        expect((await w.control("clear", "a")).code).toBe(1);
        expect(await w.both()).toEqual(after);
        // A new refusal counts again.
        await w.refuse("a", status);
        await w.fresh();
        expect(await w.both()).toEqual({ a: "blocked", b: "blocked" });
        expect(rows(w.d, "alerts.jsonl").map((r) => r.login)).toEqual(["b", "a", "a"]);
      } finally {
        await w.stop();
      }
    }, 30000);

test("clear is final: one that cannot remove the note says so, leaves the login blocked, and can be run again", async () => {
  const w = accounts();
  let repair = () => {};
  try {
    await w.fresh();
    await w.refuse("a", 401, () => (repair = shut(w)));
    repair();
    chmodSync(w.d, 0o500);
    expect(() => clearBlock(w.d, "a")).toThrow("EACCES");
    expect((await w.control("clear", "a").catch(() => ({ code: 1 }))).code).toBe(1);
    chmodSync(w.d, 0o700);
    for (const step of [() => {}, w.fresh]) {
      await step();
      expect(await w.both()).toEqual(onlyA);
    }
    expect(await w.control("clear", "a")).toEqual(done);
    await w.fresh();
    expect(await w.both()).toEqual(free);
  } finally {
    chmodSync(w.d, 0o700);
    await w.stop();
  }
}, 30000);

for (const late of [200, 401])
  test("clear is final for what came before it, and a request that still waits then counts by its own answer: " + late, async () => {
    const w = accounts();
    try {
      await w.fresh();
      const answer = await pair(w);
      await answer(0, 403);
      expect(await w.both()).toEqual(onlyA);
      expect(await w.control("clear", "a")).toEqual(done);
      expect(w.notes()).toEqual(["a:w"]);
      expect(await w.both()).toEqual(free);
      const repair = shut(w);
      await answer(1, late);
      for (const step of [() => {}, w.fresh, repair, w.fresh]) {
        // A state that is shut lets nothing go on.
        await step();
        const now = await w.both();
        if (late === 401) expect(now).toEqual(onlyA);
        else expect(now.b).toBe(200);
      }
      expect(await w.both()).toEqual(late === 401 ? onlyA : free);
    } finally {
      await w.stop();
    }
  }, 30000);

test("clear is final for what came before it: a request that still waits is in doubt when the layer dies before the answer", async () => {
  const w = accounts();
  try {
    await w.fresh();
    const answer = await pair(w);
    await answer(0, 401);
    expect(await w.control("clear", "a")).toEqual(done);
    expect(w.notes()).toEqual(["a:w"]);
    expect(await w.both()).toEqual(free);
    // It dies without an answer. Nobody saw how the request ended, and the clear did not know either.
    await w.fresh();
    await answer(1, 200).catch(() => "cut");
    for (const step of [() => {}, w.fresh]) {
      await step();
      expect(await w.both()).toEqual({ a: bad, b: 200 });
    }
    expect(await w.control("clear", "a")).toEqual(done);
    await w.fresh();
    expect([await w.both(), w.notes()]).toEqual([free, []]);
  } finally {
    await w.stop();
  }
});

/** The disk does not take the c of a clear. */
const unsure = `{
  const fs = require("node:fs"), { writeSync, fsyncSync } = fs;
  let said = -1;
  fs.writeSync = (fd, text, ...rest) => ((said = text === "c" ? fd : -1), writeSync(fd, text, ...rest));
  fs.fsyncSync = (fd) => { if (fd === said) throw Object.assign(Error("EIO: made up"), { code: "EIO" }); return fsyncSync(fd); };
}`;
test("clear is final: a request whose note is written across one that fails does not go on", async () => {
  const w = accounts();
  try {
    // The clear comes after the layer has read the state and just before it makes the second note.
    await w.fresh(`const fs = require("node:fs"), real = fs.openSync;
let notes = 0;
fs.openSync = (path, ...rest) => {
  if (String(path).includes("/note-") && rest[0] === "wx+" && ++notes === 2) {
    const { exitCode } = Bun.spawnSync([process.execPath, "-e", ${json(
      `${unsure}
const { clearBlock } = await import(${json(join(import.meta.dir, "../login-layer/layer.ts"))});
try { clearBlock(${json(w.d)}, "a"); } catch { process.exit(7); }`,
    )}]);
    if (exitCode !== 7) process.exit(9);
  }
  return real(path, ...rest);
};`);
    const head = Promise.withResolvers<number>();
    w.proxy.answer = () => head.promise;
    const waits = w.ask("a");
    waits.catch(() => {});
    while (!w.asked.length) await Bun.sleep(5);
    w.proxy.answer = () => 200;
    expect((await w.ask("a")).slice(0, 2)).toEqual([503, bad]);
    expect(w.states()[0]).toBe("c?");
    expect([w.asked.length, w.notes()]).toEqual([1, ["a:w"]]);
    head.resolve(200);
    expect((await waits)[0]).toBe(200);
    expect(await w.both()).toEqual({ a: bad, b: 200 });
    expect(await w.control("clear", "a")).toEqual(done);
    expect(await w.both()).toEqual(free);
  } finally {
    await w.stop();
  }
});

const layerPath = join(import.meta.dir, "../login-layer/layer.ts"),
  commonPath = join(import.meta.dir, "../login-layer/common.ts");
/** Counts what this process asks of the disk while `on`, and does `act` at step number `at`: before that step, or after it. */
const steps = `const fs = require("node:fs"), real = { ...fs };
let on = false, n = 0, at = 0, after = false, listed = false, seen = false, act = () => {};
for (const name of ["openSync", "closeSync", "writeSync", "ftruncateSync", "fsyncSync", "readFileSync", "readdirSync", "renameSync", "rmSync", "lstatSync", "statSync", "existsSync"])
  fs[name] = (...args) => {
    const hit = on && ++n === at;
    if (hit && !after) act();
    const out = real[name](...args);
    if (on && name === "readdirSync" && out.includes("logins.json")) listed = true;
    if (on && name === "readFileSync" && String(args[0]).includes("/pending-")) seen = true;
    if (hit && after) act();
    return out;
  };
`;
/** The operator's clear of login a in a process of its own, with this done at one step. It says at the end which step was the last. */
function clearing(d: string, at: number, act: string, after = false) {
  const script = `${steps}
const { clearBlock } = await import(${json(layerPath)}), { locked } = await import(${json(commonPath)});
at = ${at}; after = ${after}; act = () => { ${act} };
let code = 0;
await locked(${json(d)}, () => { on = true; try { clearBlock(${json(d)}, "a"); } catch (e) { code = 1; } finally { on = false; } });
real.writeSync(1, "steps " + n + "\\n");
process.exit(code);`;
  return Bun.spawn([process.execPath, "-e", script], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
}
/** Whether the process came to this step. */
const reached = (text: string, at: number) => Number(/steps (\d+)/.exec(text)![1]) >= at;

const fault = 'throw Object.assign(Error("EIO: made up"), { code: "EIO" });';
for (const [what, act, after] of [
  ["a fault before the step", fault, false],
  ["a fault after the step", fault, true],
  ["its death before the step", 'real.writeSync(1, "steps " + n + "\\n"); process.kill(process.pid, "SIGKILL");', false],
] as const)
  test("at every step of a clear a fault leaves the login stopped, or the clear done: " + what, async () => {
    const w = accounts();
    const ends = { failed: 0, done: 0 };
    try {
      for (let at = 1; ; at++) {
        // All that a clear can find: a state, a marker, a refusal in a note, and a request that nobody has any more.
        await w.refuse("a", 403);
        for (const text of ["1", "w"]) writeFileSync(join(w.d, "pending-a.1-1." + (text === "w" ? "a" : "b").repeat(64)), text, { mode: 0o600 });
        const child = clearing(w.d, at, act, after),
          said = await new Response(child.stdout).text(),
          code = await child.exited;
        if (!reached(said, at)) {
          expect(code).toBe(0);
          break;
        }
        // One that died says nothing, so its file does. Only a c alone is a complete clear.
        const clear = w.states()[0] === "c";
        if (!what.includes("death")) expect([at, clear]).toEqual([at, !code]);
        ends[clear ? "done" : "failed"]++;
        for (const step of [() => {}, w.restart]) {
          await step();
          const now = await w.both();
          expect([at, now.b]).toEqual([at, 200]);
          if (clear) expect([at, now.a]).toEqual([at, 200]);
          else expect([at, now.a]).not.toEqual([at, 200]);
        }
        if (!clear) clearBlock(w.d, "a");
        expect([at, await w.both(), w.notes()]).toEqual([at, free, []]);
      }
      expect(ends.failed).toBeGreaterThan(20);
      expect(ends.done).toBeGreaterThan(0);
    } finally {
      await w.stop();
    }
  }, 240000);

test("at every step of a clear a new request is sent away, or its refusal stays", async () => {
  const w = accounts();
  const ends = { away: 0, refused: 0, stay: 0 };
  try {
    await w.fresh();
    // One request waits all the time, so the clear has a note to look at.
    const long = Promise.withResolvers<number>();
    w.proxy.answer = () => long.promise;
    const waits = w.ask("a");
    waits.catch(() => {});
    while (!w.asked.length) await Bun.sleep(5);
    w.proxy.answer = () => 403;
    for (let at = 1; ; at++) {
      const child = clearing(w.d, at, 'real.writeSync(1, listed ? "read\\n" : "not read\\n"); real.readSync(0, new Uint8Array(1));'),
        out = child.stdout.getReader();
      let said = new TextDecoder().decode((await out.read()).value);
      const before = w.asked.length;
      let over = false;
      const asked = w.ask("a").finally(() => (over = true));
      // Its answer is written into its note by now. The rest waits for the operator's lock.
      while (!over && !w.notes().includes("a:3")) await Bun.sleep(5);
      child.stdin.write("x");
      child.stdin.end();
      for (let part; !(part = await out.read()).done; ) said += new TextDecoder().decode(part.value);
      expect([at, await child.exited]).toEqual([at, 0]);
      const [status, mark] = await asked,
        sent = w.asked.length > before;
      ends[sent ? "refused" : "away"]++;
      if (!reached(said, at)) {
        expect(sent).toBe(true);
        break;
      }
      // Once the clear has read the notes, it knows nothing of this refusal, and leaves it.
      const stays = sent && !said.startsWith("not");
      if (sent) expect([at, status, mark]).toEqual([at, 403, "blocked"]);
      else expect([[503, bad], [403, "blocked"]]).toContainEqual([status, String(mark)]);
      w.proxy.answer = () => 200;
      if (stays) {
        expect([at, await w.both(), w.states()[0]]).toEqual([at, onlyA, "b"]);
        clearBlock(w.d, "a");
        ends.stay++;
      }
      expect([at, await w.both(), w.notes()]).toEqual([at, free, ["a:w"]]);
      w.proxy.answer = () => 403;
    }
    expect(ends.away).toBeGreaterThan(10);
    expect(ends.stay).toBeGreaterThan(5);
    long.resolve(200);
    expect((await waits)[0]).toBe(200);
    expect(w.notes()).toEqual([]);
  } finally {
    await w.stop();
  }
}, 240000);

test("at every step of a clear the refusal of a request that waited stays, or the clear has read it", async () => {
  const w = accounts();
  const ends = { read: 0, stay: 0 };
  try {
    await w.fresh();
    for (let at = 1; ; at++) {
      const late = Promise.withResolvers<number>(),
        before = w.asked.length;
      w.proxy.answer = () => late.promise;
      const asked = w.ask("a");
      while (w.asked.length === before) await Bun.sleep(5);
      const child = clearing(w.d, at, 'real.writeSync(1, seen ? "seen\\n" : "not seen\\n"); real.readSync(0, new Uint8Array(1));'),
        out = child.stdout.getReader();
      let said = new TextDecoder().decode((await out.read()).value);
      late.resolve(403);
      // Past its last step the clear holds no lock, and the refusal can be in the state by now.
      while (w.notes().includes("a:w")) await Bun.sleep(5);
      // The layer closes the note right after that.
      await Bun.sleep(20);
      child.stdin.write("x");
      child.stdin.end();
      for (let part; !(part = await out.read()).done; ) said += new TextDecoder().decode(part.value);
      const code = await child.exited;
      expect([at, (await asked)[0]]).toEqual([at, 403]);
      w.proxy.answer = () => 200;
      const last = !reached(said, at),
        stays = last || !said.startsWith("not");
      ends[stays ? "stay" : "read"]++;
      for (const step of [() => {}, w.restart]) {
        await step();
        expect([at, code, await w.both()]).toEqual([at, 0, stays ? onlyA : free]);
      }
      if (stays) clearBlock(w.d, "a");
      expect([at, await w.both(), w.notes()]).toEqual([at, free, []]);
      if (last) break;
    }
    expect(ends.read).toBeGreaterThan(5);
    expect(ends.stay).toBeGreaterThan(10);
  } finally {
    await w.stop();
  }
}, 240000);

for (const whole of [true, false])
  test("at every step of an admission " + (whole ? "a clear leaves the refusal of the request alone" : "a clear that fails is seen, or the refusal of the request stays"), async () => {
    const w = accounts(),
      arm = join(w.d, "arm");
    const ends = { away: 0, refused: 0 };
    try {
      // The clear runs at one step of the layer, from its first look until the answer is in the note.
      const clear = `${whole ? "" : unsure}
const { clearBlock } = await import(${json(layerPath)});
clearBlock(${json(w.d)}, "a");`;
      await w.fresh(`${steps}
const list = fs.readdirSync, write = fs.writeSync, arm = ${json(arm)};
act = () => {
  on = false;
  const { exitCode } = Bun.spawnSync([process.execPath, "-e", ${json(clear)}], { stderr: "ignore" });
  real.writeFileSync(arm, "exit " + exitCode);
};
fs.readdirSync = (path, ...rest) => {
  if (path === ${json(w.d)} && !on && real.existsSync(arm) && !real.readFileSync(arm, "utf8").startsWith("exit")) {
    at = Number(real.readFileSync(arm, "utf8"));
    real.rmSync(arm);
    n = 0;
    on = true;
  }
  return list(path, ...rest);
};
fs.writeSync = (fd, text, ...rest) => {
  const out = write(fd, text, ...rest);
  if (text === "3") on = false;
  return out;
};`);
      const long = Promise.withResolvers<number>();
      w.proxy.answer = () => long.promise;
      const waits = w.ask("a");
      waits.catch(() => {});
      while (!w.asked.length) await Bun.sleep(5);
      for (let at = 1; ; at++) {
        w.proxy.answer = () => 403;
        writeFileSync(arm, String(at));
        const before = w.asked.length,
          [status, mark] = await w.ask("a"),
          sent = w.asked.length > before;
        if (!existsSync(arm)) break;
        expect([at, readFileSync(arm, "utf8")]).toEqual([at, whole ? "exit 0" : "exit 1"]);
        rmSync(arm);
        ends[sent ? "refused" : "away"]++;
        if (sent) expect([at, status, mark]).toEqual([at, 403, "blocked"]);
        else expect([[503, bad], [403, "blocked"]]).toContainEqual([status, String(mark)]);
        w.proxy.answer = () => 200;
        const now = await w.both();
        expect([at, now.b]).toEqual([at, 200]);
        expect([at, now.a]).toEqual([at, sent ? "blocked" : bad]);
        clearBlock(w.d, "a");
        expect([at, await w.both(), w.notes()]).toEqual([at, free, ["a:w"]]);
      }
      expect(ends.refused).toBeGreaterThan(whole ? 20 : 0);
      if (whole) expect(ends.away).toBe(0);
      else expect(ends.away).toBeGreaterThan(10);
      long.resolve(200);
      expect((await waits)[0]).toBe(200);
    } finally {
      await w.stop();
    }
  }, 240000);

for (const status of [401, 403])
  for (const call of ["writeSync", "fsyncSync"])
    test(`block noted: a ${status} after a clear stops the login although its note cannot take it: ${call} fails`, async () => {
      const w = accounts(),
        broken = join(w.d, "broken");
      try {
        // The disk fails for what the layer writes into an open note, as long as this file is there.
        await w.fresh(`const fs = require("node:fs"), write = fs.writeSync, sync = fs.fsyncSync;
let last = "";
const fail = () => { throw Object.assign(Error("EIO: made up"), { code: "EIO" }); };
const bad = () => (last === "1" || last === "3") && fs.existsSync(${json(broken)});
fs.writeSync = (fd, text, ...rest) => { last = text; if (${json(call)} === "writeSync" && bad()) fail(); return write(fd, text, ...rest); };
fs.fsyncSync = (fd) => { if (${json(call)} === "fsyncSync" && bad()) fail(); return sync(fd); };`);
        for (const restart of [false, true]) {
          const answer = await pair(w);
          await answer(0, 403);
          expect(await w.control("clear", "a")).toEqual(done);
          expect([await w.both(), w.notes()]).toEqual([free, ["a:w"]]);
          writeFileSync(broken, "");
          const before = w.asked.length;
          await answer(1, status);
          const stopped = async () => {
            const now = await w.both();
            expect([now.a === 200, now.b]).toEqual([false, 200]);
          };
          await stopped();
          rmSync(broken);
          if (restart) {
            await w.fresh();
            await stopped();
          }
          expect(w.asked.slice(before)).not.toContain("a/gpt-5.4");
          // The operator can clear at once, with or without the restart.
          expect(await w.control("clear", "a")).toEqual(done);
          expect([await w.both(), w.notes()]).toEqual([free, []]);
        }
        await w.fresh();
        expect(await w.both()).toEqual(free);
      } finally {
        await w.stop();
      }
    });

/** Takes real rights on the kit away right after this call. */
function rights(name: string, when: string, mode: number) {
  return `const call = fs.${name};
fs.${name} = (...args) => { const out = call(...args); if (${when}) real.chmodSync(kit, ${mode}); return out; };`;
}
/** Runs the operator's clear of login a with this in front of it. */
const cleared = (d: string, first: string) =>
  Bun.spawn([process.execPath, "-e", `const fs = require("node:fs"), real = { ...fs };
${first}
const { clearBlock } = await import(${json(layerPath)});
try { clearBlock(${json(d)}, "a"); } catch (e) { process.exit(["EACCES", "EIO"].includes(e.code) ? 7 : 8); }`], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });

for (const [what, first, again] of [
  ["the folder of the markers does not sync", 'failing((fd) => fd === "blocked");', true],
  ["the kit does not sync", 'failing((fd) => fd === "kit");', true],
  ["its clear does not sync", 'failing((fd, text) => fd === "state" && text[0] === "c");', true],
  ["nothing syncs any more once it wrote clear", 'let said = false; failing((fd, text) => (said ||= fd === "state" && text[0] === "c"));', true],
  ["real rights: the kit cannot be opened once the marker is gone", rights("rmSync", 'String(args[0]).endsWith("/blocked/a")', 0o300), true],
  ["real rights: the kit cannot be written once the marker is gone", rights("rmSync", 'String(args[0]).endsWith("/blocked/a")', 0o500), true],
  ["real rights: the kit cannot be opened once it wrote clear", rights("writeSync", 'args[1] === "c"', 0o300), false],
  ["real rights: the kit cannot be written once it wrote clear", rights("writeSync", 'args[1] === "c"', 0o500), false],
] as [string, string, boolean][])
  test("no clear until it is on the disk: " + what, async () => {
    const w = accounts();
    try {
      await w.fresh();
      await w.refuse("a", 403);
      // The refusal is in a note too, so the clear has something to remove in both folders.
      writeFileSync(join(w.d, "pending-a.1-1." + "b".repeat(64)), "3", { mode: 0o600 });
      const before = w.asked.length;
      const code = await cleared(w.d, `const eio = () => Object.assign(Error("EIO: made up"), { code: "EIO" });
const failing = (when) => {
  fs.fsyncSync = (fd) => {
    const path = real.readlinkSync("/proc/self/fd/" + fd), kit = real.realpathSync(${json(w.d)});
    const name = path === kit ? "kit" : path === kit + "/blocked" ? "blocked" : path === kit + "/block-a" ? "state" : "";
    if (when(name, name === "state" ? real.readFileSync(path, "utf8") : "")) throw eio();
    return real.fsyncSync(fd);
  };
};
const kit = ${json(w.d)};
${first}`).exited;
      chmodSync(w.d, 0o700);
      // Once it wrote clear, a folder has nothing left to fail.
      expect(code).toBe(again ? 7 : 0);
      for (const step of [() => {}, w.fresh]) {
        await step();
        const now = await w.both();
        expect(now.b).toBe(200);
        if (again) expect(["blocked", bad]).toContain(String(now.a));
        else expect(now.a).toBe(200);
      }
      if (again) {
        expect(w.asked.slice(before)).not.toContain("a/gpt-5.4");
        expect(await w.control("clear", "a")).toEqual(done);
      } else expect((await w.control("clear", "a")).err).toContain("No block for a.");
      for (const step of [() => {}, w.fresh]) {
        await step();
        expect([await w.both(), w.notes(), readFileSync(join(w.d, "block-a"), "utf8")]).toEqual([free, [], "c"]);
      }
    } finally {
      chmodSync(w.d, 0o700);
      await w.stop();
    }
  }, 60000);

for (const fails of [true, false])
  test("no clear until it is on the disk: a request that comes between the letter and the disk is sent away, then the disk " + (fails ? "fails" : "takes it"), async () => {
    const w = accounts();
    try {
      await w.fresh();
      await w.refuse("a", 403);
      const child = cleared(w.d, `let said = -1;
fs.writeSync = (fd, text, ...rest) => { const n = real.writeSync(fd, text, ...rest); if (text === "c") said = fd; return n; };
fs.fsyncSync = (fd) => {
  if (fd === said) {
    said = -1;
    real.writeSync(1, "x");
    real.readSync(0, new Uint8Array(1));
    if (${fails}) throw Object.assign(Error("EIO: made up"), { code: "EIO" });
  }
  return real.fsyncSync(fd);
};`);
      await child.stdout.getReader().read();
      expect(readFileSync(join(w.d, "block-a"), "utf8")).toBe("c?");
      for (const step of [() => {}, w.fresh]) {
        await step();
        expect(await w.both()).toEqual({ a: bad, b: 200 });
      }
      child.stdin.write("x");
      child.stdin.end();
      expect(await child.exited).toBe(fails ? 7 : 0);
      for (const step of [() => {}, w.fresh]) {
        await step();
        expect(await w.both()).toEqual({ a: fails ? bad : 200, b: 200 });
      }
    } finally {
      await w.stop();
    }
  });

/** From the moment the c is there and has to go on the disk. The first call then is its sync, the next one the cut. */
const half = (rest: string) => `const eio = () => Object.assign(Error("EIO: made up"), { code: "EIO" }), die = () => process.kill(process.pid, "SIGKILL");
let calls = 0;
for (const name of ["writeSync", "ftruncateSync", "fsyncSync", "closeSync", "rmSync", "openSync"])
  fs[name] = (...args) => {
    if (!calls) {
      const out = real[name](...args);
      if (name === "writeSync" && args[1] === "c") calls = 1;
      return out;
    }
    const call = calls++, go = () => real[name](...args);
    ${rest}
  };`;
for (const [what, rest, code] of [
  ["the c does not sync, and nothing can be written, cut or synced after that", "throw eio();", 7],
  ["the c does not sync, and it dies at the next thing it does", "if (call === 1) throw eio(); die();", 137],
  ["it dies before the c is synced", "die();", 137],
  ["it dies after the c is synced and before the cut", "if (call === 1) return go(); die();", 137],
  ["the cut fails, and nothing can be written after that", "if (call === 1) return go(); throw eio();", 7],
] as const)
  test("only a complete clear counts: " + what, async () => {
    const w = accounts();
    try {
      await w.fresh();
      await w.refuse("a", 403);
      const before = w.asked.length,
        used = () => rows(w.d, "usage.jsonl").filter((r) => r.login === "a").length;
      // The same end twice: a try that fails again changes nothing.
      for (let i = 0; i < 2; i++) {
        expect(await cleared(w.d, half(rest)).exited).toBe(code);
        expect(readFileSync(join(w.d, "block-a"), "utf8")).toBe("c?");
        for (const step of [() => {}, w.fresh, w.fresh]) {
          await step();
          expect(await w.both()).toEqual({ a: bad, b: 200 });
        }
      }
      expect([w.asked.slice(before).filter((m) => m.startsWith("a/")), used()]).toEqual([[], 0]);
      expect(await w.control("clear", "a")).toEqual(done);
      for (const step of [() => {}, w.fresh, w.fresh]) {
        await step();
        expect([await w.both(), w.states()[0]]).toEqual([free, "c"]);
      }
      expect((await w.control("clear", "a")).err).toContain("No block for a.");
    } finally {
      await w.stop();
    }
  }, 60000);

test("only a complete clear counts: a power cut that takes the cut back stops the login until the next clear", async () => {
  const w = accounts();
  try {
    // The second one is how a clear named itself in the code before.
    for (const left of ["c?", "c1-1"]) {
      await w.refuse("a", 403);
      clearBlock(w.d, "a");
      writeFileSync(join(w.d, "block-a"), left);
      for (const step of [() => {}, w.restart]) {
        await step();
        expect(await w.both()).toEqual({ a: bad, b: 200 });
      }
      clearBlock(w.d, "a");
      expect([await w.both(), w.states()[0]]).toEqual([free, "c"]);
    }
  } finally {
    await w.stop();
  }
});

test("clear is final also when it comes while the layer still has to write the refusal down", async () => {
  const w = accounts();
  const operator = Bun.spawn(["flock", join(w.d, "lock"), "sh", "-c", "echo held; read x"], { stdin: "pipe", stdout: "pipe" });
  try {
    await w.fresh();
    await operator.stdout.getReader().read();
    w.proxy.answer = () => 401;
    const refused = w.ask("a");
    while (w.notes()[0] !== "a:1") await Bun.sleep(5);
    w.proxy.answer = () => 200;
    // The operator has the lock, and the layer waits for it.
    clearBlock(w.d, "a");
    operator.stdin.end();
    expect((await refused)[0]).toBe(401);
    for (const step of [() => {}, w.fresh]) {
      await step();
      expect(await w.both()).toEqual(free);
    }
    expect([w.states(), readdirSync(w.folder), w.notes()]).toEqual([["c", "c"], [], []]);
  } finally {
    operator.kill();
    await w.stop();
  }
}, 30000);

test("a refusal by the proxy itself blocks no login, and an answer that stopped early is counted", async () => {
  const d = dir();
  setup(d, [{ name: "a", provider: "codex" }]);
  setRoute(d, "builder", route);
  certificates(d);
  const key = session(d, "builder");
  let refuse = true;
  const proxy = Bun.serve({
    tls: serverTLS(d),
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json([]);
      if (refuse) return Response.json({ error: "Invalid API key" }, { status: 401 });
      return new Response(
        "data: " +
          json({ type: "response.incomplete", response: { usage: { input_tokens: 7, output_tokens: 3 } } }) +
          "\n\n",
      );
    },
  });
  const layer = start(d, 0, proxy.port!);
  const post = () =>
    fetch(layer.url + "v1/responses", {
      tls: clientTLS(d),
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: json({ model: "gpt-5.4", stream: true }),
    });
  try {
    const res = await post();
    expect([res.status, res.headers.get("x-mission")]).toEqual([502, "proxy-refused"]);
    expect(readdirSync(join(d, "blocked"))).toEqual([]);
    refuse = false;
    await (await post()).text();
    expect(rows(d, "usage.jsonl")).toMatchObject([{ input: 7, output: 3, cached: 0 }]);
  } finally {
    await layer.stop(true);
    await proxy.stop(true);
  }
});

test("case-folded Codex prefixes must be unique, including when loading an edited file", async () => {
  const { validateAuth } = await import("../login-layer/kit.ts");
  const d = dir();
  const names = ["Solo", "solo"].map((name) => ({ name, provider: "codex" }));
  expect(() => setup(d, names)).toThrow("distinct prefix");
  expect(readdirSync(d)).toEqual([]);
  setup(d, names.slice(0, 1));
  writeFileSync(join(d, "logins.json"), json(names));
  expect(() => validateAuth(d)).toThrow("distinct prefix");
});

function trial() {
  const d = dir();
  setup(d, [{ name: "a", provider: "codex" }]);
  certificates(d);
  setRoute(d, "builder", route);
  const key = session(d, "builder");
  const post = (url: URL) =>
    fetch(url + "v1/responses", {
      tls: clientTLS(d),
      method: "POST",
      headers: { Authorization: "Bearer " + key },
      body: json({ model: "gpt-5.4", stream: true, input: text }),
    });
  return { d, post };
}

test("the proxy pin covers both requests and delayed queue reads across a port change", async () => {
  const { d, post } = trial();
  const trace = "00000000-0000-4000-8000-123456789012";
  let queued = 0,
    foreign = 0;
  const other = dir();
  setup(other, [{ name: "a", provider: "codex" }]);
  certificates(other);
  // Even if a second CA is trusted, only this kit's exact leaf is valid.
  const ca = join(d, "proxy-ca.pem");
  writeFileSync(ca, readFileSync(ca, "utf8") + readFileSync(join(other, "proxy-ca.pem"), "utf8"));
  const listen = (owner: string, port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      tls: serverTLS(owner),
      fetch(req) {
        if (req.method === "GET" && new URL(req.url).pathname === "/") return new Response("trusted chain");
        if (owner !== d) foreign++;
        if (req.url.includes("usage-queue")) {
          queued++;
          return Response.json(queued === 1 ? [] : [{ trace_id: trace }]);
        }
        return new Response("data: {}\n\n", { headers: { "x-cpa-trace-id": trace } });
      },
    });
  let proxy = listen(other, 0);
  const port = proxy.port!;
  const layer = start(d, 0, port);
  try {
    const withoutPin = await fetch(proxy.url, { tls: { ca: readFileSync(ca) }, keepalive: false });
    expect(await withoutPin.text()).toBe("trusted chain");
    expect((await post(layer.url)).headers.get("x-mission")).toBe("proxy-down");
    await proxy.stop(true);
    proxy = listen(d, port);
    expect(await (await post(layer.url)).text()).toContain("data:");
    for (let i = 0; i < 50 && !queued; i++) await Bun.sleep(20);
    expect(queued).toBe(1);
    await proxy.stop(true);
    proxy = listen(other, port);
    expect((await post(layer.url)).headers.get("x-mission")).toBe("proxy-down");
    await Bun.sleep(700);
    expect(foreign).toBe(0);
    await proxy.stop(true);
    proxy = listen(d, port);
    for (let i = 0; i < 100 && queued < 2; i++) await Bun.sleep(20);
    expect(queued).toBe(2);
    for (let i = 0; i < 50 && !existsSync(join(d, "limits.jsonl")); i++) await Bun.sleep(20);
    expect(rows(d, "limits.jsonl")[0].trace).toBe(trace);
  } finally {
    await layer.stop(true);
    await proxy.stop(true);
  }
}, 10000);

test("first byte and idle deadlines are distinct, with no whole-turn deadline", async () => {
  const { d, post } = trial();
  let mode = "first";
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: serverTLS(d),
    async fetch(req) {
      if (mode === "first") {
        await new Promise((resolve) => req.signal.addEventListener("abort", resolve, { once: true }));
        return new Response();
      }
      const slow = mode === "slow";
      return new Response(
        new ReadableStream({
          async start(c) {
            c.enqueue(new TextEncoder().encode(": first\n\n"));
            if (!slow) return;
            for (let i = 0; i < 7; i++) {
              await Bun.sleep(80);
              c.enqueue(new TextEncoder().encode(": alive\n\n"));
            }
            c.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const layer = start(d, 0, proxy.port!, { firstMs: 300, idleMs: 250 });
  try {
    const first = await post(layer.url);
    expect([first.status, first.headers.get("x-mission")]).toEqual([504, "proxy-first-byte-timeout"]);
    mode = "idle";
    const idle = await post(layer.url);
    expect(idle.status).toBe(200);
    const body = await idle.text();
    expect(body).toContain("event: response.failed");
    expect(body).toContain("proxy-idle-timeout");
    mode = "slow";
    expect(await (await post(layer.url)).text()).toBe(": first\n\n" + ": alive\n\n".repeat(7));
    expect(existsSync(join(d, "usage.jsonl"))).toBe(false);
    expect(readdirSync(join(d, "blocked"))).toEqual([]);
  } finally {
    await layer.stop(true);
    await proxy.stop(true);
  }
}, 10000);

test("certificate validity starts at the later of the leaf and CA dates", async () => {
  const { d, post } = trial();
  const { spyOn } = await import("bun:test");
  const { X509Certificate } = await import("node:crypto");
  const { certificates: load } = await import("../login-layer/layer.ts");
  const layer = start(d, 0, 0);
  const clock = spyOn(Date, "now");
  try {
    for (const service of ["layer", "proxy"] as const) {
      const from = (suffix: string) => Date.parse(new X509Certificate(readFileSync(join(d, service + suffix))).validFrom);
      const first = Math.max(from(".pem"), from("-ca.pem"));
      clock.mockReturnValue(first);
      expect(() => load(d, service)).not.toThrow();
      clock.mockReturnValue(first - 1);
      expect(() => load(d, service)).toThrow(service + "-certificate-not-yet-valid");
    }
    const res = await post(layer.url);
    expect([res.status, res.headers.get("x-mission")]).toEqual([503, "proxy-certificate-not-yet-valid"]);
    expect(readdirSync(join(d, "blocked"))).toEqual([]);
  } finally {
    clock.mockRestore();
    await layer.stop(true);
  }
});

test("expired certificates prevent startup and a proxy expiring after launch gets its own mark", async () => {
  const { d, post } = trial();
  const { spyOn } = await import("bun:test");
  const { certificates: load } = await import("../login-layer/layer.ts");
  const stopped = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = stopped.port!;
  await stopped.stop(true);
  const layer = start(d, 0, port);
  const clock = spyOn(Date, "now");
  try {
    expect((await post(layer.url)).headers.get("x-mission")).toBe("proxy-down");
    clock.mockReturnValue(Date.now() + 367 * 86400000);
    expect(() => start(d, 0, port)).toThrow("layer-certificate-expired");
    expect(() => load(d, "proxy")).toThrow("proxy-certificate-expired");
    const res = await post(layer.url);
    expect([res.status, res.headers.get("x-mission")]).toEqual([503, "proxy-certificate-expired"]);
    expect(readdirSync(join(d, "blocked"))).toEqual([]);
  } finally {
    clock.mockRestore();
    await layer.stop(true);
  }
});
