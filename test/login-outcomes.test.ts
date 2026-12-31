// What the layer records of each request, and that a request without a usable route reaches no login. The proxy here is a
// stand-in that sends each prefix to a destination of its own; test/login-proxy.test.ts has the real one.
import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearBlock, end, grant, issue, setRoute, setup, start, verify } from "../login-layer/layer.ts";
import { outcomes } from "../login-layer/outcomes.ts";

setDefaultTimeout(30000);
const undo: (() => unknown)[] = [];
afterEach(async () => {
  setSystemTime();
  for (const f of undo.splice(0).reverse()) await f();
});
const json = JSON.stringify,
  text = "no-prompt-in-outcomes",
  words = "words-of-the-provider";
const event = (type: string, more = {}) => "event: " + type + "\ndata: " + json({ type, ...more }) + "\n\n";
const created = event("response.created"),
  usage = { usage: { input_tokens: 5, output_tokens: 2 } };
const stream = (...parts: (string | Promise<unknown> | "break")[]) =>
  new Response(
    new ReadableStream({
      async start(c) {
        for (const p of parts) {
          if (p === "break") return c.error(Error(words));
          if (typeof p === "string") c.enqueue(new TextEncoder().encode(p));
          else await p;
        }
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const good = () => stream(created, event("response.completed", { response: usage }));
const status = (code: number) => () => new Response(words, { status: code });
const until = async (done: () => unknown) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBeTruthy();
};

/** Profiles p1 and p2 on logins a and b, each login with a destination that logs what it gets. */
function world() {
  const d = mkdtempSync(join(tmpdir(), "outcomes-"));
  undo.push(() => rmSync(d, { recursive: true, force: true }));
  setup(d, ["a", "b"].map((name) => ({ name, provider: "codex" })));
  copyFileSync(join(import.meta.dir, "../login-layer/certificates.sh"), join(d, "certificates.sh"));
  execFileSync("bash", [join(d, "certificates.sh")], { stdio: "pipe" });
  const got: Record<string, string[]> = { a: [], b: [] },
    answer: Record<string, (req: Request) => Response | Promise<Response>> = { a: good, b: good };
  const destination = (name: string) => {
    const s = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      async fetch(req) {
        got[name]!.push(((await req.json()) as { model: string }).model);
        return answer[name]!(req);
      },
    });
    undo.push(() => s.stop(true));
    return s.url.href;
  };
  const at: Record<string, string> = { a: destination("a"), b: destination("b") };
  const w = { tries: 1, trace: true, d, got, answer };
  let n = 0;
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    tls: { key: readFileSync(join(d, "proxy.key")), cert: readFileSync(join(d, "proxy.pem")) },
    async fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json([]);
      const body = (await req.json()) as { model: string },
        [login, model] = body.model.split("/") as [string, string];
      let res!: Response;
      for (let i = 0; i < w.tries; i++)
        res = await fetch(at[login]!, { method: "POST", body: json({ ...body, model }), signal: req.signal });
      const headers = new Headers({ "content-type": "text/event-stream" });
      if (w.trace) headers.set("x-cpa-trace-id", "00000000-0000-4000-8000-" + String(++n).padStart(12, "0"));
      return new Response(res.body, { status: res.status, headers });
    },
  });
  undo.push(() => proxy.stop(true));
  const serve = (deadlines?: { firstMs: number; idleMs: number }, port = proxy.port!) => {
    const layer = start(d, 0, port, deadlines);
    undo.push(() => layer.stop(true));
    return layer;
  };
  /** A layer in a process of its own. This code runs there before the layer reads its imports. */
  const apart = async (first = "") => {
    const code = first + "; const { start } = await import(" + json(join(import.meta.dir, "../login-layer/layer.ts")) + "); console.log(start(" + json(d) + ", 0, " + proxy.port + ").port)";
    const child = Bun.spawn([process.execPath, "--no-env-file", "-e", code], { stdout: "pipe", stderr: "ignore" });
    undo.push(() => child.kill(9));
    const port = parseInt(new TextDecoder().decode((await child.stdout.getReader().read()).value));
    return { child, url: new URL("https://127.0.0.1:" + port + "/") };
  };
  const assign = (profile: string, login: string, mission = "one") =>
    setRoute(d, profile, { project: "toy", mission, role: "doer", login, models: ["gpt-5.4"] });
  const session = (profile: string) => issue(d, verify(d, grant(d, profile).ticket)!);
  assign("p1", "a");
  assign("p2", "b");
  const post = (url: URL, key: string, more: RequestInit = {}) =>
    fetch(url + "v1/responses", {
      tls: { ca: readFileSync(join(d, "layer-ca.pem")) },
      method: "POST",
      headers: { authorization: "Bearer " + key, "user-agent": text },
      body: json({ model: "gpt-5.4", stream: true, input: text }),
      ...more,
    } as RequestInit);
  const kept = () => outcomes(d).map((r) => [r.profile, r.login, r.outcome, r.reason, r.status]);
  const file = () => join(d, readdirSync(d).find((f) => f.startsWith("outcomes-"))!);
  return Object.assign(w, { proxy, serve, apart, assign, session, post, kept, file });
}
/** What an operator counts later. */
const totals = (d: string, since?: number) => {
  const all = outcomes(d, since),
    n = (f: (r: (typeof all)[number]) => boolean) => all.filter(f).length;
  return { forwarded: n((r) => r.forwarded), failed: n((r) => r.outcome === "failed"), rejected: n((r) => r.outcome === "rejected") };
};

test("outcome counts: a success, a rate limit, a failed stream and a local denial are three forwarded, two failed, one rejected", async () => {
  const w = world(),
    { url } = w.serve(),
    key = w.session("p1");
  await (await w.post(url, key)).text();
  w.answer.a = status(429);
  await (await w.post(url, key)).text();
  w.answer.a = () => stream(created, event("response.failed", { response: { error: { message: words } } }));
  await (await w.post(url, key)).text();
  expect((await w.post(url, key, { body: json({ model: "gpt-" + text, stream: true }) })).status).toBe(403);
  expect(totals(w.d)).toEqual({ forwarded: 3, failed: 2, rejected: 1 });
  expect(w.kept()).toEqual([
    ["p1", "a", "completed", undefined, 200],
    ["p1", "a", "failed", "rate-limited", 429],
    ["p1", "a", "failed", "response-failed", 200],
    ["p1", "a", "rejected", "model-denied", undefined],
  ]);
  expect([w.got.a!.length, w.got.b!.length]).toEqual([3, 0]);
  expect(outcomes(w.d)[0]).toMatchObject({ project: "toy", mission: "one", role: "doer", model: "gpt-5.4", forwarded: true });
  expect(statSync(w.file()).mode & 0o777).toBe(0o600);
  const all = readFileSync(w.file(), "utf8");
  for (const secret of [key, key.split(".")[1]!, text, words, "Bearer", readFileSync(join(w.d, "internal"), "utf8")])
    expect(all.includes(secret)).toBe(false);
});

for (const [what, answer, ending] of [
  ["an incomplete answer", () => stream(created, event("response.incomplete", { response: usage })), ["incomplete", undefined, 200]],
  ["a stream that ends with an error event", () => stream(created, event("error", { error: { message: words } })), ["failed", "response-failed", 200]],
  ["a stream that ends too early", () => stream(created), ["failed", "stream-cut", 200]],
  ["a stream that breaks", () => stream(created, Bun.sleep(50), "break"), ["failed", "stream-cut", 200]],
  ["an empty answer", () => new Response(null), ["failed", "stream-cut", 200]],
  ["a completed answer that breaks later", () => stream(created, event("response.completed"), Bun.sleep(50), "break"), ["completed", undefined, 200]],
  ["a refused login", status(401), ["failed", "refused", 401]],
  ["a provider error", status(500), ["failed", "http-error", 500]],
] as const)
  test("outcome of " + what, async () => {
    const w = world(),
      { url } = w.serve();
    w.answer.a = answer;
    await w.post(url, w.session("p1")).then((r) => r.text()).catch(() => {});
    await until(() => outcomes(w.d)[0]?.outcome);
    expect(w.kept()).toEqual([["p1", "a", ...ending]]);
    expect([w.got.a, w.got.b]).toEqual([["gpt-5.4"], []]);
    // One row for its start and one for its end, also when more goes wrong after that.
    await Bun.sleep(100);
    expect(readFileSync(w.file(), "utf8").trim().split("\n")).toHaveLength(2);
  });

test("outcome of a request that the proxy never answers: down, no first byte, silence, or no login picked", async () => {
  const w = world(),
    key = w.session("p1"),
    never = () => new Promise<Response>(() => {});
  const away = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }),
    port = away.port!;
  await away.stop(true);
  expect((await w.post(w.serve(undefined, port).url, key)).status).toBe(503);
  const { url } = w.serve({ firstMs: 300, idleMs: 300 });
  w.answer.a = never;
  expect((await w.post(url, key)).status).toBe(504);
  w.answer.a = () => stream(created, new Promise(() => {}));
  expect(await (await w.post(url, key)).text()).toContain("proxy-idle-timeout");
  w.trace = false;
  w.answer.a = status(401);
  expect((await w.post(url, key)).status).toBe(502);
  expect(w.kept()).toEqual([
    ["p1", "a", "failed", "proxy-down", undefined],
    ["p1", "a", "failed", "proxy-first-byte-timeout", undefined],
    ["p1", "a", "failed", "proxy-idle-timeout", 200],
    ["p1", "a", "failed", "proxy-refused", 401],
  ]);
  // The same for a login that rests or is not there: the proxy says so without a trace.
  for (const code of [429, 503, 400]) {
    w.answer.a = status(code);
    await (await w.post(url, key)).text();
  }
  expect(w.kept().slice(4)).toEqual([429, 503, 400].map((code) => ["p1", "a", "failed", "proxy-refused", code]));
});

test("outcome of a caller that leaves: cancelled before the answer and in it, completed after its end", async () => {
  const w = world(),
    { url } = w.serve(),
    key = w.session("p1");
  const leave = async (answer: () => Response | Promise<Response>, sees: string, n: number) => {
    w.answer.a = answer;
    const away = new AbortController(),
      res = w.post(url, key, { signal: away.signal } as RequestInit);
    if (sees) {
      const reader = (await res).body!.getReader();
      let all = "";
      while (!all.includes(sees)) all += new TextDecoder().decode((await reader.read()).value);
      away.abort();
      await reader.cancel().catch(() => {});
    } else {
      await until(() => w.got.a!.length === n);
      away.abort();
      await res.catch(() => {});
    }
    await until(() => outcomes(w.d)[n - 1]?.outcome);
  };
  const silence = new Promise(() => {});
  await leave(() => new Promise<Response>(() => {}), "", 1);
  await leave(() => stream(created, silence), "response.created", 2);
  await leave(() => stream(created, event("response.completed"), silence), "response.completed", 3);
  // This one leaves while more waits for it than it reads, so the layer is not waiting for the proxy.
  await leave(() => stream(created, (": " + "x".repeat(1 << 20) + "\n").repeat(24), silence), "response.created", 4);
  expect(w.kept().map((r) => r[2])).toEqual(["cancelled", "cancelled", "completed", "cancelled"]);
  expect(totals(w.d)).toEqual({ forwarded: 4, failed: 0, rejected: 0 });
});

test("a caller that leaves while the layer waits for nothing is cancelled too", async () => {
  const w = world(),
    key = w.session("p1");
  w.answer.a = () => stream(created, new Promise(() => {}));
  // The layer takes one part of the answer and no more, as with a caller that reads slowly. So no read at the proxy can
  // break when the caller leaves, and only the cancel of the stream tells.
  const { url } = await w.apart(`const Real = ReadableStream;
globalThis.ReadableStream = class extends Real {
  constructor(source, ...more) {
    let parts = 0;
    super({ ...source, pull: (c) => (parts++ ? new Promise(() => {}) : source.pull(c)) }, ...more);
  }
}`);
  const away = new AbortController(),
    reader = (await w.post(url, key, { signal: away.signal } as RequestInit)).body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(created);
  expect(w.kept()).toEqual([["p1", "a", undefined, undefined, undefined]]);
  away.abort();
  await reader.cancel().catch(() => {});
  await until(() => outcomes(w.d)[0]?.outcome);
  expect(w.kept()).toEqual([["p1", "a", "cancelled", undefined, 200]]);
});

test("outcome: retries inside the proxy count once, for the profile that asked", async () => {
  const w = world(),
    { url } = w.serve();
  w.tries = 3;
  w.answer.b = status(500);
  await (await w.post(url, w.session("p2"))).text();
  expect([w.got.a!.length, w.got.b!.length]).toEqual([0, 3]);
  expect(w.kept()).toEqual([["p2", "b", "failed", "http-error", 500]]);
});

test("no route, no request: every refusal of the layer leaves both destinations alone and has its reason", async () => {
  const w = world(),
    { url } = w.serve(),
    key = w.session("p1");
  const refused = async (code: number, mark: string, more?: RequestInit) => {
    const res = await w.post(url, key, more);
    expect([res.status, res.headers.get("x-mission")]).toEqual([code, mark]);
  };
  w.assign("p1", "");
  await refused(503, "no-route");
  w.assign("p1", "a");
  await refused(403, "model-denied", { body: json({ model: "b/gpt-5.4", stream: true }) });
  await refused(400, "stream-required", { body: json({ model: "gpt-5.4" }) });
  await refused(400, "bad-request", { body: "{" + text });
  writeFileSync(join(w.d, "blocked", "a"), "403", { mode: 0o600 });
  await refused(403, "blocked");
  clearBlock(w.d, "a");
  writeFileSync(join(w.d, "block-a"), "?");
  await refused(503, "block-state-unknown");
  writeFileSync(join(w.d, "block-a"), "c");
  const reasons = ["no-route", "model-denied", "stream-required", "bad-request", "blocked", "block-state-unknown"];
  expect(w.kept()).toEqual(reasons.map((r) => ["p1", r === "no-route" ? "" : "a", "rejected", r, undefined]));
  // Nobody knows whose these are, so they have no record: no session, and one whose assignment has ended.
  await refused(401, "unauthorized", { headers: {} });
  end(w.d, "p1");
  await refused(401, "unauthorized");
  expect(outcomes(w.d)).toHaveLength(reasons.length);
  expect([w.got.a, w.got.b]).toEqual([[], []]);
  expect(readFileSync(w.file(), "utf8").includes(text)).toBe(false);
});

test("a grant that ends while the body comes is refused and recorded, and a body that never comes is no request", async () => {
  const w = world(),
    layer = w.serve(),
    key = w.session("p1"),
    body = json({ model: "gpt-5.4", stream: true });
  const half = async () => {
    const socket = connect({ host: "127.0.0.1", port: layer.port!, ca: readFileSync(join(w.d, "layer-ca.pem")) });
    undo.push(() => socket.destroy());
    let all = "";
    socket.on("data", (b: Buffer) => (all += b)).on("error", () => {});
    socket.write("POST /v1/responses HTTP/1.1\r\nhost: x\r\nauthorization: Bearer " + key + "\r\ncontent-length: " + body.length + "\r\n\r\n" + body.slice(0, 9));
    await Bun.sleep(150);
    return { socket, said: () => all };
  };
  const [gone, waits] = [await half(), await half()];
  gone.socket.destroy();
  await Bun.sleep(150);
  expect(outcomes(w.d)).toEqual([]);
  end(w.d, "p1");
  waits.socket.write(body.slice(9));
  await until(() => waits.said().includes("unauthorized"));
  expect(w.kept()).toEqual([["p1", "a", "rejected", "unauthorized", undefined]]);
  expect([w.got.a, w.got.b]).toEqual([[], []]);
});

for (const [what, answer, then] of [
  ["is full", status(429), "a"],
  ["fails", status(500), "a"],
  ["breaks", () => stream(created, Bun.sleep(50), "break"), "a"],
  ["is refused", status(403), ""],
] as const)
  test("no fallback: a login that " + what + " sends nothing to the other one", async () => {
    const w = world(),
      { url } = w.serve(),
      [p1, p2] = [w.session("p1"), w.session("p2")];
    w.answer.a = answer;
    for (let i = 0; i < 2; i++) await w.post(url, p1).then((r) => r.text()).catch(() => {});
    expect([w.got.a!.length, w.got.b!.length]).toEqual([then ? 2 : 1, 0]);
    // The peer works all the while.
    expect(await (await w.post(url, p2)).text()).toContain("response.completed");
    expect([w.got.a!.length, w.got.b!.length]).toEqual([then ? 2 : 1, 1]);
    await until(() => outcomes(w.d).every((r) => r.outcome));
    expect(totals(w.d)).toEqual(then ? { forwarded: 3, failed: 2, rejected: 0 } : { forwarded: 2, failed: 1, rejected: 1 });
  });

test("a request keeps the profile, login and mission of its admission, whatever comes later", async () => {
  const w = world(),
    { url } = w.serve(),
    key = w.session("p1"),
    go = Promise.withResolvers<void>();
  w.answer.a = () => stream(created, go.promise, event("response.completed"));
  const read = async (res: Response, sees: string) => {
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(sees);
    return async () => {
      while (!(await reader.read()).done) {}
    };
  };
  const rest = await read(await w.post(url, key), "response.created");
  w.assign("p1", "b");
  await (await w.post(url, key)).text();
  end(w.d, "p1");
  w.assign("p1", "b", "two");
  await (await w.post(url, w.session("p1"))).text();
  go.resolve();
  await rest();
  expect(outcomes(w.d).map((r) => [r.login, r.mission, r.outcome])).toEqual([
    ["a", "one", "completed"],
    ["b", "one", "completed"],
    ["b", "two", "completed"],
  ]);
  expect([w.got.a!.length, w.got.b!.length]).toEqual([1, 2]);
});

test("an outcome that nobody saw is unknown: the layer died, and the next one says so once", async () => {
  const w = world(),
    key = w.session("p1");
  w.answer.a = () => stream(created, new Promise(() => {}));
  const { child, url } = await w.apart();
  const reader = (await w.post(url, key)).body!.getReader();
  await reader.read();
  expect(w.kept()).toEqual([["p1", "a", undefined, undefined, undefined]]);
  child.kill(9);
  await child.exited;
  await reader.read().catch(() => {});
  for (let i = 0; i < 2; i++) await w.serve().stop(true);
  expect(w.kept()).toEqual([["p1", "a", "unknown", "layer-stopped", undefined]]);
  expect(readFileSync(w.file(), "utf8").trim().split("\n")).toHaveLength(2);
  expect(totals(w.d)).toEqual({ forwarded: 1, failed: 0, rejected: 0 });
});

test("no record, no request: a first row that cannot be written stops it here, a late end is written after all", async () => {
  const w = world(),
    { url } = w.serve(),
    [p1, p2] = [w.session("p1"), w.session("p2")],
    go = Promise.withResolvers<void>();
  w.answer.a = () => stream(created, go.promise, event("response.completed"));
  const reader = (await w.post(url, p1)).body!.getReader();
  await reader.read();
  chmodSync(w.file(), 0o400);
  const res = await w.post(url, p2);
  expect([res.status, res.headers.get("x-mission")]).toEqual([503, "outcome-not-saved"]);
  expect(w.got.b).toEqual([]);
  // The caller has its whole answer, and the record is still open.
  go.resolve();
  let rest = "";
  for (let r = await reader.read(); !r.done; r = await reader.read()) rest += new TextDecoder().decode(r.value);
  expect(rest).toContain("response.completed");
  expect(w.kept()).toEqual([["p1", "a", undefined, undefined, undefined]]);
  chmodSync(w.file(), 0o600);
  // Half a row of a full disk does not damage the next one, and no login is left in doubt.
  appendFileSync(w.file(), '\n{"id":"half","time":"20');
  await (await w.post(url, p2)).text();
  expect(w.kept()).toEqual([
    ["p1", "a", "completed", undefined, 200],
    ["p2", "b", "completed", undefined, 200],
  ]);
  expect(readdirSync(w.d).filter((f) => f.startsWith("pending-"))).toEqual([]);
});

test("a full disk for the notes on limits and usage takes no end record and no answer", async () => {
  const w = world(),
    { url } = w.serve({ firstMs: 2000, idleMs: 2000 }),
    key = w.session("p1");
  // A real "no space left" for each write.
  for (const f of ["limits", "usage", "alerts"]) symlinkSync("/dev/full", join(w.d, f + ".jsonl"));
  w.trace = false;
  w.answer.a = () => stream(new Promise(() => {}));
  expect((await w.post(url, key)).status).toBe(504);
  w.answer.a = () => stream(Bun.sleep(50), "break");
  expect((await w.post(url, key)).status).toBe(503);
  w.answer.a = good;
  expect(await (await w.post(url, key)).text()).toContain("response.completed");
  w.trace = true;
  w.answer.a = status(401);
  const res = await w.post(url, key);
  expect([res.status, res.headers.get("x-mission")]).toEqual([401, "blocked"]);
  expect(w.kept()).toEqual([
    ["p1", "a", "failed", "proxy-first-byte-timeout", undefined],
    ["p1", "a", "failed", "proxy-down", undefined],
    ["p1", "a", "completed", undefined, 200],
    ["p1", "a", "failed", "refused", 401],
  ]);
});

// The file is written, and then its close says EIO.
for (const [what, path] of [
  ["note of a request", /\/pending-[^/]+$/],
  ["record", /\/outcomes-[^/]+\.jsonl$/],
] as const)
  test("a " + what + " that is whole and fails to close still gives an answer, one first row and one end", async () => {
    const w = world(),
      key = w.session("p1");
    const { url } = await w.apart(`const fs = require("node:fs"), close = fs.closeSync;
fs.closeSync = (fd) => {
  let name = "";
  try { name = fs.readlinkSync("/proc/self/fd/" + fd); } catch {}
  close(fd);
  if (${path}.test(name)) throw Object.assign(Error("EIO"), { code: "EIO" });
}`);
    for (let i = 0; i < 2; i++) {
      const res = await w.post(url, key);
      expect([res.status, await res.text()]).toEqual([200, expect.stringContaining("response.completed")]);
    }
    expect(w.kept()).toEqual(Array(2).fill(["p1", "a", "completed", undefined, 200]));
    expect(readFileSync(w.file(), "utf8").trim().split("\n")).toHaveLength(4);
    expect(readdirSync(w.d).filter((f) => f.startsWith("pending-"))).toEqual([]);
  });

test("records are there for 7 full days and go after that, at the start and when the day changes", async () => {
  const w = world(),
    DAY = 86_400_000,
    // Noon of tomorrow: the certificates of world() begin at the real time, so noon of today is too early for them after 12:00.
    noon = new Date(new Date().toISOString().slice(0, 10) + "T12:00:00Z").getTime() + DAY,
    name = (days: number) => "outcomes-" + new Date(noon - days * DAY).toISOString().slice(0, 10) + ".jsonl",
    days = () => readdirSync(w.d).filter((f) => f.startsWith("outcomes-")).sort();
  setSystemTime(noon);
  for (const n of [0, 1, 6, 7, 8, 30])
    writeFileSync(join(w.d, name(n)), "\n" + json({ id: "r" + n, time: new Date(noon - n * DAY).toISOString(), forwarded: true, outcome: "completed" }), { mode: 0o600 });
  writeFileSync(join(w.d, "outcomes-mine.txt"), "");
  const { url } = w.serve(),
    key = w.session("p1");
  expect(days()).toEqual([7, 6, 1, 0].map(name).concat("outcomes-mine.txt"));
  expect([DAY, 7 * DAY].map((t) => totals(w.d, noon - t).forwarded)).toEqual([2, 4]);
  // This one begins before midnight and ends after it. It belongs to the day it began.
  const go = Promise.withResolvers<void>();
  w.answer.a = () => stream(created, go.promise, event("response.completed"));
  setSystemTime(noon + DAY / 2 - 1000);
  const reader = (await w.post(url, key)).body!.getReader();
  await reader.read();
  setSystemTime(noon + DAY / 2 + 1000);
  await (await w.post(url, w.session("p2"))).text();
  go.resolve();
  while (!(await reader.read()).done) {}
  expect(days()).toEqual([6, 1, 0, -1].map(name).concat("outcomes-mine.txt"));
  const ended = (n: number) => readFileSync(join(w.d, name(n)), "utf8").match(/"outcome":"completed"/g)!.length;
  expect([ended(0), ended(-1)]).toEqual([2, 1]);
  expect(outcomes(w.d).every((r) => r.outcome === "completed")).toBe(true);
  expect(existsSync(join(w.d, "outcomes-mine.txt"))).toBe(true);
});
