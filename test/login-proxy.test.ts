// The layer in front of the real CLIProxyAPI 8.1.40. Runs only with its release archive:
//   MISSION_LOGIN_PROXY=<CLIProxyAPI_8.1.40_linux_amd64.tar.gz> bun test ./test/login-proxy.test.ts
// Run it without a network: at its start this proxy asks for versions of other tools, which has nothing to do with us.
// No request of a test leaves this machine. Each test account has a way out of its own (proxy_url) that ends at a destination here. It
// takes the place of the provider's host with a certificate that only this proxy process trusts, and logs what it gets.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createServer, connect, type Socket } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activate, settings, validateAuth } from "../login-layer/kit.ts";
import { end, grant, issue, setRoute, setup, start, verify } from "../login-layer/layer.ts";
import { outcomes, stats } from "../login-layer/outcomes.ts";

const archive = process.env.MISSION_LOGIN_PROXY;
const real = test.skipIf(!archive);
setDefaultTimeout(60000);
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of undo.splice(0).reverse()) await f();
});
const json = JSON.stringify,
  model = "gpt-6.3-astra",
  account = { a: "Bearer test-access-a", b: "Bearer test-access-b" };
const event = (type: string, more = {}) => "event: " + type + "\ndata: " + json({ type, ...more }) + "\n\n";
const response = (name: string) => ({ response: { id: "resp-" + name, model, output: [], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } });
const stream = (...parts: (string | Promise<unknown>)[]) =>
  new Response(
    new ReadableStream({
      async start(c) {
        for (const p of parts)
          if (typeof p === "string") c.enqueue(new TextEncoder().encode(p));
          else await p;
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const until = async (done: () => unknown, ms = 20000) => {
  for (const t = Date.now(); Date.now() - t < ms && !done(); ) await Bun.sleep(20);
  expect(done()).toBeTruthy();
};
type Got = { host: string; path: string; token: string; model: string };

/** A kit as the operator prepares it, with test logins a and b, profiles p1 on a and p2 on b, and the real proxy. */
async function world(logins = ["a", "b"]) {
  const top = mkdtempSync(join(tmpdir(), "proxy-"));
  undo.push(() => rmSync(top, { recursive: true, force: true }));
  const kit = join(top, "kit");
  // This checks the archive and the binary in it against their hashes.
  execFileSync("bash", [join(import.meta.dir, "../login-layer/prepare.sh"), kit, archive!, "a"], { stdio: "pipe" });
  setup(kit, ["a", "b"].map((name) => ({ name, provider: "codex" })));
  execFileSync("bash", ["-euc", `cd "$0"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj "/CN=test root" -keyout ca.key -out ca.pem -addext basicConstraints=critical,CA:TRUE
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=chatgpt.com" -keyout leaf.key -out leaf.csr
printf 'subjectAltName=DNS:chatgpt.com,DNS:auth.openai.com\\nextendedKeyUsage=serverAuth\\n' > leaf.ext
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -days 1 -extfile leaf.ext -out leaf.pem`, top], { stdio: "pipe" });

  const w = { renew: false };
  const got: Record<string, Got[]> = { a: [], b: [] },
    hosts: string[] = [],
    answer: Record<string, (n: number) => Response | Promise<Response>> = {};
  for (const name of ["a", "b"]) {
    answer[name] = () => stream(event("response.created", response(name)), event("response.completed", response(name)));
    const provider = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      tls: { key: readFileSync(join(top, "leaf.key")), cert: readFileSync(join(top, "leaf.pem")) },
      async fetch(req) {
        if (req.headers.get("host") === "auth.openai.com")
          return Response.json({ access_token: "test-access-" + name + "-2", refresh_token: "test-refresh-" + name + "-2", token_type: "Bearer", expires_in: 3600 });
        const body = (await req.json().catch(() => ({}))) as { model?: string };
        got[name]!.push({
          host: req.headers.get("host")!,
          path: new URL(req.url).pathname,
          token: req.headers.get("authorization") ?? "",
          model: body.model ?? "",
        });
        return answer[name]!(got[name]!.length);
      },
    });
    const out = createServer((s: Socket) => {
      let head = "";
      s.on("error", () => {});
      const first = (b: Buffer) => {
        head += b.toString("latin1");
        if (!head.includes("\r\n\r\n")) return;
        s.off("data", first);
        const host = /^CONNECT (\S+)/.exec(head)?.[1] ?? "no CONNECT";
        hosts.push(name + " " + host);
        if (host !== "chatgpt.com:443" && !(w.renew && host === "auth.openai.com:443")) return s.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        const to = connect(provider.port!, "127.0.0.1", () => {
          s.write("HTTP/1.1 200 OK\r\n\r\n");
          s.pipe(to).pipe(s);
        });
        to.on("error", () => s.destroy());
        s.on("close", () => to.destroy());
      };
      s.on("data", first);
    });
    await new Promise<void>((done) => out.listen(0, "127.0.0.1", done));
    undo.push(() => (out.close(), provider.stop(true)));
    if (!logins.includes(name)) continue;
    const proxy_url = "http://127.0.0.1:" + (out.address() as { port: number }).port;
    writeFileSync(
      join(kit, "stage", name + ".json"),
      json({ type: "codex", access_token: "test-access-" + name, refresh_token: "test-refresh-" + name, account_id: "test-" + name, email: name + "@example.invalid", expired: "2099-01-01T00:00:00Z", last_refresh: new Date().toISOString(), proxy_url }),
      { mode: 0o600 },
    );
    activate(kit, name);
  }
  validateAuth(kit);
  const free = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }),
    port = free.port!;
  await free.stop(true);
  const config = settings(kit);
  config.server.port = port;
  writeFileSync(join(kit, "config.yaml"), json(config), { mode: 0o600 });
  // As the kit starts it, but with the test certificate, and what it says goes to a file.
  const proxy = Bun.spawn([join(kit, "cli-proxy-api"), "-local-model", "-config", join(kit, "config.yaml")], {
    cwd: kit,
    env: { HOME: kit, PATH: "/usr/bin:/bin", LANG: "C.UTF-8", SSL_CERT_FILE: join(top, "ca.pem") },
    stdout: Bun.file(join(top, "proxy.log")),
    stderr: Bun.file(join(top, "proxy.log")),
  });
  undo.push(() => (proxy.kill(9), proxy.exited));
  const tls = { ca: readFileSync(join(kit, "proxy-ca.pem")) };
  for (let up = false; !up; ) {
    if (proxy.exitCode !== null) throw Error(readFileSync(join(top, "proxy.log"), "utf8"));
    up = await fetch("https://127.0.0.1:" + port + "/v1/models", { tls, headers: { authorization: "Bearer " + readFileSync(join(kit, "internal"), "utf8") } })
      .then(async (r) => {
        const models = await r.text();
        return r.ok && logins.every((l) => models.includes('"' + l + "/" + model + '"'));
      })
      .catch(() => false);
    if (!up) await Bun.sleep(50);
  }
  const layer = start(kit, 0, port);
  undo.push(() => layer.stop(true));
  const assign = (profile: string, login: string, mission = "one") =>
    setRoute(kit, profile, { project: "toy", mission, role: "doer", login, models: [model] });
  assign("p1", "a");
  assign("p2", "b");
  const session = (profile: string) => issue(kit, verify(kit, grant(kit, profile).ticket)!);
  const post = (key: string, more: RequestInit = {}) =>
    fetch(layer.url + "v1/responses", {
      tls: { ca: readFileSync(join(kit, "layer-ca.pem")) },
      method: "POST",
      headers: { authorization: "Bearer " + key },
      body: json({ model, stream: true, instructions: "", input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }] }),
      ...more,
    } as RequestInit);
  /** What a new builder on this profile is told. It takes a new grant, which ends the sessions before it. */
  const state = async (profile: string) => {
    const res = await fetch(layer.url + "builder/check", {
      method: "POST",
      tls: { ca: readFileSync(join(kit, "layer-ca.pem")) },
      headers: { authorization: "Bearer " + grant(kit, profile).ticket },
    });
    const { state, until } = (await res.json()) as { state: string; until?: string };
    return until ? [state, Date.parse(until)] : [state];
  };
  const kept = () => outcomes(kit).map((r) => [r.profile, r.login, r.outcome, r.reason, r.status]);
  const tokens = () => ({ a: got.a!.map((g) => g.token), b: got.b!.map((g) => g.token) });
  return Object.assign(w, { kit, got, hosts, answer, assign, session, post, state, kept, tokens });
}

const full = () => Response.json({ error: { type: "usage_limit_reached", message: "x", resets_in_seconds: 60 } }, { status: 429 });
/** Reads the answer up to these words, and gives what reads the rest. */
async function upTo(res: Response, words: string) {
  const reader = res.body!.getReader(),
    decoder = new TextDecoder();
  let all = "";
  while (!all.includes(words)) {
    const { done, value } = await reader.read();
    if (done) throw Error("Only got: " + all);
    all += decoder.decode(value, { stream: true });
  }
  return {
    leave: () => reader.cancel(),
    rest: async () => {
      for (let r = await reader.read(); !r.done; r = await reader.read()) all += decoder.decode(r.value, { stream: true });
      return all;
    },
  };
}

real("real proxy: two profiles reach two destinations, each with its own account", async () => {
  const w = await world(),
    [p1, p2] = [w.session("p1"), w.session("p2")];
  expect(await (await w.post(p1)).text()).toContain("resp-a");
  expect([w.tokens().a, w.tokens().b]).toEqual([[account.a], []]);
  expect(await (await w.post(p2)).text()).toContain("resp-b");
  await Promise.all([p1, p2, p2].map(async (key) => (await w.post(key)).text()));
  expect(w.tokens()).toEqual({ a: Array(2).fill(account.a), b: Array(3).fill(account.b) });
  for (const g of [...w.got.a!, ...w.got.b!]) expect(g).toMatchObject({ host: "chatgpt.com", path: "/backend-api/codex/responses", model });
  expect(w.kept().filter((r) => r[0] === "p1")).toEqual(Array(2).fill(["p1", "a", "completed", undefined, 200]));
  expect(w.kept().filter((r) => r[0] === "p2")).toEqual(Array(3).fill(["p2", "b", "completed", undefined, 200]));
  expect(new Set(w.hosts)).toEqual(new Set(["a chatgpt.com:443", "b chatgpt.com:443"]));
});

real("real proxy: a success, a failed stream, a rate limit and a local denial are three forwarded, two failed, one rejected", async () => {
  const w = await world(),
    key = w.session("p1");
  await (await w.post(key)).text();
  w.answer.a = () => stream(event("response.created", response("a")));
  await (await w.post(key)).text();
  w.answer.a = full;
  await (await w.post(key)).text();
  expect((await w.post(key, { body: json({ model: "gpt-other", stream: true }) })).status).toBe(403);
  const all = outcomes(w.kit);
  expect([all.filter((r) => r.forwarded), all.filter((r) => r.outcome === "failed"), all.filter((r) => r.outcome === "rejected")].map((l) => l.length)).toEqual([3, 2, 1]);
  expect(w.kept()).toEqual([
    ["p1", "a", "completed", undefined, 200],
    ["p1", "a", "failed", "response-failed", 200],
    ["p1", "a", "failed", "rate-limited", 429],
    ["p1", "a", "rejected", "model-denied", undefined],
  ]);
  expect(w.tokens()).toEqual({ a: Array(3).fill(account.a), b: [] });
  // What the operator sees of it: forwarded, completed, failed, cancelled, incomplete, unknown, open, rejected.
  const seen = () => stats(w.kit, "24h").split("\n").filter((l) => /^(a|b|p1|p2|-) /.test(l)).map((l) => l.trim().split(/ {2,}/));
  expect(seen()).toEqual([["a", "3", "1", "2", "0", "0", "0", "0", "1"], ["p1", "a", "toy/one doer", "3", "1", "2", "0", "0", "0", "0", "1"]]);
  // The profile gets the other login, for another mission too.
  w.assign("p1", "b");
  await (await w.post(key)).text();
  end(w.kit, "p1");
  w.assign("p1", "b", "two");
  await (await w.post(w.session("p1"))).text();
  expect(seen()).toEqual([
    ["a", "3", "1", "2", "0", "0", "0", "0", "1"],
    ["b", "2", "2", "0", "0", "0", "0", "0", "0"],
    ["p1", "a", "toy/one doer", "3", "1", "2", "0", "0", "0", "0", "1"],
    ["p1", "b", "toy/one doer", "1", "1", "0", "0", "0", "0", "0", "0"],
    ["p1", "b", "toy/two doer", "1", "1", "0", "0", "0", "0", "0", "0"],
  ]);
});

const blocked = ["p1", "a", "rejected", "blocked", undefined];
for (const [what, answer, asked, ends] of [
  ["is full", () => full(), 1, [["p1", "a", "failed", "rate-limited", 429], ["p1", "a", "failed", "proxy-refused", 429]]],
  ["fails", () => new Response("x", { status: 500 }), 1, [["p1", "a", "failed", "http-error", 500], ["p1", "a", "failed", "proxy-refused", 503]]],
  ["breaks off", () => stream(event("response.created", response("a"))), 2, Array(2).fill(["p1", "a", "failed", "response-failed", 200])],
  ["is refused", () => Response.json({ error: { message: "x" } }, { status: 401 }), 1, [["p1", "a", "failed", "refused", 401], blocked]],
  ["is forbidden", () => Response.json({ error: { message: "x" } }, { status: 403 }), 1, [["p1", "a", "failed", "refused", 403], blocked]],
] as [string, () => Response, number, (string | number | undefined)[][]][])
  real("real proxy: a login that " + what + " never falls back to the other one", async () => {
    const w = await world(),
      [p1, p2] = [w.session("p1"), w.session("p2")];
    w.answer.a = answer;
    for (let i = 0; i < 2; i++) await (await w.post(p1)).text();
    expect(w.kept()).toEqual(ends);
    expect(w.tokens()).toEqual({ a: Array(asked).fill(account.a), b: [] });
    // Also what the proxy does by itself, such as a renewal, took only the way of this login.
    expect(w.hosts.filter((h) => !h.startsWith("a "))).toEqual([]);
    expect(await (await w.post(p2)).text()).toContain("resp-b");
    expect(w.tokens()).toEqual({ a: Array(asked).fill(account.a), b: [account.b] });
  });

real("real proxy: without a usable route nothing goes out, on no way", async () => {
  // Login a is on the operator's list, but the proxy has no such account.
  const w = await world(["b"]),
    key = w.session("p1");
  const refused = async (code: number, mark: string | null, more?: RequestInit) => {
    const res = await w.post(key, more);
    await res.text();
    expect([res.status, res.headers.get("x-mission")]).toEqual([code, mark]);
  };
  await refused(400, null);
  await refused(403, "model-denied", { body: json({ model: "b/" + model, stream: true }) });
  w.assign("p1", "");
  await refused(503, "no-route");
  w.assign("p1", "b");
  writeFileSync(join(w.kit, "blocked", "b"), "403", { mode: 0o600 });
  await refused(403, "blocked");
  end(w.kit, "p1");
  await refused(401, "unauthorized");
  expect(w.kept()).toEqual([
    ["p1", "a", "failed", "proxy-refused", 400],
    ["p1", "a", "rejected", "model-denied", undefined],
    ["p1", "", "rejected", "no-route", undefined],
    ["p1", "b", "rejected", "blocked", undefined],
  ]);
  expect([w.got, w.hosts]).toEqual([{ a: [], b: [] }, []]);
});

real("real proxy: a new route is for the next request, the stream that runs and the peer stay as they are", async () => {
  const w = await world(),
    [p1, p2] = [w.session("p1"), w.session("p2")],
    go = Promise.withResolvers<void>(),
    slow = (name: string) => () => stream(event("response.created", response(name)), go.promise, event("response.completed", response(name)));
  w.answer.a = slow("a");
  w.answer.b = slow("b");
  const [mine, peer] = [await upTo(await w.post(p1), "response.created"), await upTo(await w.post(p2), "response.created")];
  w.assign("p1", "b");
  w.answer.b = () => stream(event("response.created", response("next")), event("response.completed", response("next")));
  expect(await (await w.post(p1)).text()).toContain("resp-next");
  expect(w.tokens()).toEqual({ a: [account.a], b: [account.b, account.b] });
  expect(w.kept().map((r) => r.slice(0, 3))).toEqual([["p1", "a", undefined], ["p2", "b", undefined], ["p1", "b", "completed"]]);
  go.resolve();
  for (const [s, name] of [[mine, "resp-a"], [peer, "resp-b"]] as const) {
    const all = await s.rest();
    expect(all).toContain("response.completed");
    expect(all).toContain(name);
    expect(all).not.toContain("resp-next");
  }
  expect(w.kept().map((r) => r.slice(0, 3))).toEqual([["p1", "a", "completed"], ["p2", "b", "completed"], ["p1", "b", "completed"]]);
  expect(w.tokens()).toEqual({ a: [account.a], b: [account.b, account.b] });
});

real("real proxy: a request that it sends twice counts once", async () => {
  const w = await world();
  // With the kit's own settings the proxy renews a login that is refused and asks again.
  w.renew = true;
  w.answer.a = (n) => (n === 1 ? Response.json({ error: { message: "x" } }, { status: 401 }) : stream(event("response.completed", response("a"))));
  expect(await (await w.post(w.session("p1"))).text()).toContain("resp-a");
  expect(w.tokens()).toEqual({ a: [account.a, account.a + "-2"], b: [] });
  expect(w.kept()).toEqual([["p1", "a", "completed", undefined, 200]]);
});

real("real proxy: a caller that leaves is cancelled, for its own login", async () => {
  const w = await world();
  w.answer.a = () => stream(event("response.created", response("a")), new Promise(() => {}));
  await (await upTo(await w.post(w.session("p1")), "response.created")).leave();
  await until(() => outcomes(w.kit)[0]?.outcome);
  expect(w.kept()).toEqual([["p1", "a", "cancelled", undefined, 200]]);
  expect(w.tokens()).toEqual({ a: [account.a], b: [] });
});

// The proxy takes the windows out of a 429 and writes its own retry-after. So this shows that the provider's word gets here.
const hour = 3_600_000,
  used = (primary: number, at: number) => ({ "x-codex-primary-used-percent": String(primary), "x-codex-primary-reset-at": String(at / 1000), "x-codex-secondary-used-percent": "5" });
const limit = (error = {}, headers = {}) => Response.json({ error: { type: "usage_limit_reached", message: "x", ...error } }, { status: 429, headers });
for (const [what, answer, ms] of [
  ["a 429 with its reset", (at: number) => limit({ resets_at: at / 1000 }), 5 * hour],
  ["a 429 with no reset, for one hour", () => limit(), hour],
  ["a 429 with its reset only in the headers", (at: number) => limit({}, used(100, at)), 5 * hour],
  ["a good answer at 100 %", (at: number) => new Response(event("response.created", response("a")) + event("response.completed", response("a")), { headers: { "content-type": "text/event-stream", ...used(100, at) } }), 5 * hour],
] as [string, (at: number) => Response, number][])
  real("real proxy: a login is full after " + what, async () => {
    const w = await world(),
      at = Math.ceil((Date.now() + ms) / 1000) * 1000;
    expect(await w.state("p1")).toEqual(["ready"]);
    w.answer.a = () => answer(at);
    await (await w.post(w.session("p1"))).text();
    const near = async () => {
      const [state, till] = await w.state("p1");
      return state === "full" && Math.abs((till as number) - at) < 60_000;
    };
    for (let i = 0; i < 100 && !(await near()); i++) await Bun.sleep(100);
    expect(await near()).toBe(true);
    // This one the proxy rests until its reset, so the next answer is its own.
    if (what === "a 429 with its reset") {
      const now = await w.state("p1");
      await (await w.post(w.session("p1"))).text();
      expect(w.kept().at(-1)![3]).toBe("proxy-refused");
      expect(await w.state("p1")).toEqual(now);
    }
    expect(await w.state("p2")).toEqual(["ready"]);
  });

real("real proxy: a good answer below 100 % ends full, and an error status does not make it", async () => {
  const w = await world(),
    at = Math.ceil((Date.now() + hour) / 1000) * 1000,
    ok = (n: number) => () => new Response(event("response.created", response("a")) + event("response.completed", response("a")), { headers: { "content-type": "text/event-stream", ...used(n, at) } });
  w.answer.a = ok(100);
  await (await w.post(w.session("p1"))).text();
  expect(await w.state("p1")).toEqual(["full", at]);
  w.answer.a = ok(40);
  await (await w.post(w.session("p1"))).text();
  expect(await w.state("p1")).toEqual(["ready"]);
  w.answer.a = () => new Response("x", { status: 500 });
  await (await w.post(w.session("p1"))).text();
  expect(await w.state("p1")).toEqual(["ready"]);
});
