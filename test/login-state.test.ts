// Whether a new builder can start on a profile: what the layer knows of its login, and what it tells the holder of the grant.
// The proxy is a stand-in. test/login-proxy.test.ts has the real one, and what that one changes in a 429.
import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearBlock, end, grant, issue, setRoute, setup, start, verify } from "../login-layer/layer.ts";

setDefaultTimeout(30000);
const undo: (() => unknown)[] = [];
afterEach(async () => {
  setSystemTime();
  for (const f of undo.splice(0).reverse()) await f();
});
const json = JSON.stringify,
  HOUR = 3_600_000,
  words = "words-of-the-provider";
const until = async (done: () => unknown) => {
  for (let i = 0; i < 400 && !(await done()); i++) await Bun.sleep(10);
  expect(await done()).toBeTruthy();
};
type Windows = { primary?: number; secondary?: number; at?: number; after?: number; at2?: number };
/** The provider's headers. Times in ms. */
const windows = ({ primary, secondary, at, after, at2 }: Windows) => {
  const all: Record<string, string | undefined> = {
    "x-codex-primary-used-percent": primary?.toString(),
    "x-codex-secondary-used-percent": secondary?.toString(),
    "x-codex-primary-reset-at": at ? String(at / 1000) : undefined,
    "x-codex-primary-reset-after-seconds": after ? String(after / 1000) : undefined,
    "x-codex-secondary-reset-at": at2 ? String(at2 / 1000) : undefined,
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string>;
};
const good = (w: Windows = {}) => new Response('data: {"type":"response.completed","response":{}}\n\n', { headers: windows(w) });
const tooMany = (error: object = {}, headers = {}) => Response.json({ error: { type: "usage_limit_reached", message: words, ...error } }, { status: 429, headers });
const soon = (ms: number) => Math.ceil((Date.now() + ms) / 1000) * 1000;

/** Profile p1 on login a and p2 on b. The proxy gives what answer gives, with a trace. */
function world() {
  const d = mkdtempSync(join(tmpdir(), "state-"));
  undo.push(() => (chmodSync(d, 0o700), rmSync(d, { recursive: true, force: true })));
  setup(d, ["a", "b"].map((name) => ({ name, provider: "codex" })));
  copyFileSync(join(import.meta.dir, "../login-layer/certificates.sh"), join(d, "certificates.sh"));
  execFileSync("bash", [join(d, "certificates.sh")], { stdio: "pipe" });
  const w = { d, trace: true, answer: (() => good()) as () => Response | Promise<Response>, queue: [] as object[], raw: undefined as Record<string, string> | undefined };
  let n = 0;
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: readFileSync(join(d, "proxy.key")), cert: readFileSync(join(d, "proxy.pem")) },
    async fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json(w.queue.splice(0));
      const raw = w.raw,
        res = await w.answer(),
        id = "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
      if (w.trace) res.headers.set("x-cpa-trace-id", id);
      if (raw) w.queue.push({ trace_id: id, response_headers: Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, [v]])) });
      return res;
    },
  });
  undo.push(() => proxy.stop(true));
  const serve = () => {
    const layer = start(d, 0, proxy.port!);
    undo.push(() => layer.stop(true));
    return layer;
  };
  const assign = (profile: string, login: string, mission = "one") => setRoute(d, profile, { project: "toy", mission, role: "doer", login, models: ["gpt-5.4"] });
  assign("p1", "a");
  assign("p2", "b");
  const tickets = { p1: grant(d, "p1").ticket, p2: grant(d, "p2").ticket },
    keys = { p1: issue(d, verify(d, tickets.p1)!), p2: issue(d, verify(d, tickets.p2)!) };
  let layer = serve();
  const call = (path: string, token: string, body?: string) =>
    fetch(layer.url + path, { method: "POST", tls: { ca: readFileSync(join(d, "layer-ca.pem")) }, headers: { authorization: "Bearer " + token }, body });
  /** One turn, read to its end. */
  const turn = async (answer?: () => Response | Promise<Response>, p: "p1" | "p2" = "p1") => {
    if (answer) w.answer = answer;
    const res = await call("v1/responses", keys[p], json({ model: "gpt-5.4", stream: true }));
    await res.text().catch(() => {});
    return res.status;
  };
  const check = (ticket: string = tickets.p1) => call("builder/check", ticket);
  /** The state alone, with the time in ms. */
  const state = async (ticket?: string) => {
    const { state, until } = (await (await check(ticket)).json()) as { state: string; until?: string };
    return until ? [state, Date.parse(until)] : [state];
  };
  const again = async () => {
    await layer.stop(true);
    layer = serve();
  };
  return Object.assign(w, { assign, tickets, keys, call, turn, check, state, again, full: join(d, "full-a") });
}

test("check: a clear login is ready, without a login name, and nothing is inferred before an answer", async () => {
  const w = world(),
    before = readdirSync(w.d).sort();
  const res = await w.check(),
    text = await res.text();
  expect([res.status, res.headers.get("cache-control")]).toEqual([200, "no-store"]);
  expect(JSON.parse(text)).toEqual({ project: "toy", mission: "one", role: "doer", models: ["gpt-5.4"], state: "ready" });
  expect(readdirSync(w.d).sort()).toEqual(before);
  // Answers that say nothing about limits, and one at 100 % with no reset.
  for (const answer of [() => good(), () => good({ primary: 100 }), () => new Response(words, { status: 500 })]) await w.turn(answer);
  expect(await w.state()).toEqual(["ready"]);
  expect(existsSync(w.full)).toBe(false);
});

test("check: no route, blocked, unknown and full, each before the next one", async () => {
  const w = world(),
    at = soon(HOUR);
  await w.turn(() => good({ primary: 100, at }));
  expect(await w.state()).toEqual(["full", at]);
  chmodSync(join(w.d, "block-a"), 0);
  expect(await w.state()).toEqual(["unknown"]);
  chmodSync(join(w.d, "block-a"), 0o600);
  await w.turn(() => new Response(words, { status: 401 }));
  expect(await w.state()).toEqual(["blocked"]);
  w.assign("p1", "");
  expect(await w.state()).toEqual(["no-route"]);
  // The other profile has a login of its own, and with that login this one can start again.
  expect(await w.state(w.tickets.p2)).toEqual(["ready"]);
  w.assign("p1", "b");
  expect(await w.state()).toEqual(["ready"]);
  w.assign("p1", "a");
  clearBlock(w.d, "a");
  expect(await w.state()).toEqual(["full", at]);
});

test("check needs the ticket of the assignment as it is: a session, an ended grant or a name used again gets no word", async () => {
  const w = world();
  const refused = async (token: string) => {
    const res = await w.check(token);
    expect([res.status, await res.json()]).toEqual([401, { error: { type: "unauthorized", message: "Mission unauthorized" } }]);
  };
  await refused(w.keys.p1);
  await refused("p1." + "0".repeat(64));
  const newer = grant(w.d, "p1").ticket;
  await refused(w.tickets.p1);
  expect(await w.state(newer)).toEqual(["ready"]);
  end(w.d, "p1");
  await refused(newer);
  w.assign("p1", "b", "secret-mission");
  await refused(newer);
  const next = grant(w.d, "p1").ticket;
  await refused(newer);
  expect(((await (await w.check(next)).json()) as { mission: string }).mission).toBe("secret-mission");
});

test("a full login refuses no session and no request, so a builder that runs can be reopened", async () => {
  const w = world(),
    at = soon(HOUR);
  await w.turn(() => tooMany({ resets_at: at / 1000 }));
  let asked = 0;
  w.answer = () => (asked++, good());
  const res = await w.call("builder/launch", w.tickets.p1),
    { key } = (await res.json()) as { key: string };
  expect([res.status, key]).toEqual([200, expect.stringMatching(/^p1\.[0-9a-f]{64}$/)]);
  for (const k of [key, w.keys.p1]) {
    const turn = await w.call("v1/responses", k, json({ model: "gpt-5.4", stream: true }));
    expect([turn.status, await turn.text()]).toEqual([200, expect.stringContaining("response.completed")]);
  }
  expect(asked).toBe(2);
  expect(await w.state()).toEqual(["full", at]);
});

test("check: a login that is not on the list any more is no-route, and a list that cannot be read is unknown", async () => {
  const w = world(),
    list = join(w.d, "logins.json"),
    before = readFileSync(list, "utf8");
  setup(w.d, [{ name: "b", provider: "codex" }]);
  const res = await w.check();
  expect([res.status, await res.json()]).toEqual([200, { project: "toy", mission: "one", role: "doer", models: ["gpt-5.4"], state: "no-route" }]);
  expect(await w.state(w.tickets.p2)).toEqual(["ready"]);
  let asked = 0;
  await w.turn(() => (asked++, good()));
  expect(asked).toBe(0);
  for (const text of ["", "[]", "{"]) {
    writeFileSync(list, text);
    expect(await w.state()).toEqual(["unknown"]);
  }
  writeFileSync(list, before);
  expect(await w.state()).toEqual(["ready"]);
});

for (const [what, windowsOf] of [
  ["its first window", (at: number) => ({ primary: 100, secondary: 5, at })],
  ["its second window", (at: number) => ({ primary: 5, secondary: 100, at: at - HOUR / 2, at2: at })],
  ["both windows, until the later one", (at: number) => ({ primary: 100, secondary: 101, at: at - HOUR / 2, at2: at })],
] as [string, (at: number) => Windows][])
  test("full by " + what, async () => {
    const w = world(),
      at = soon(HOUR * 2);
    expect(await w.turn(() => good(windowsOf(at)))).toBe(200);
    expect(await w.state()).toEqual(["full", at]);
    expect([readFileSync(w.full, "utf8"), statSync(w.full).mode & 0o777]).toEqual([String(at), 0o600]);
    // Only this login, and its running builder goes on.
    expect(await w.state(w.tickets.p2)).toEqual(["ready"]);
    expect(await w.turn(() => good())).toBe(200);
    expect(await w.state()).toEqual(["full", at]);
  });

test("full by a window whose reset is a number of seconds from now", async () => {
  const w = world(),
    t = Date.now();
  await w.turn(() => good({ primary: 100, after: 600_000 }));
  const [state, at] = await w.state();
  expect(state).toBe("full");
  expect(Math.abs((at as number) - t - 600_000)).toBeLessThan(20_000);
});

test("a window below 100 % or with a reset that is over or makes no sense is not full", async () => {
  const w = world();
  for (const x of [{ primary: 99.9, secondary: 0, at: soon(HOUR) }, { primary: 100, at: soon(-HOUR) }, { primary: 100, at: soon(400 * 24 * HOUR) }]) {
    await w.turn(() => good(x));
    expect(await w.state()).toEqual(["ready"]);
  }
});

for (const [what, answer, ms] of [
  ["its reset as a time", (at: number) => tooMany({ resets_at: at / 1000, resets_in_seconds: 5 }), 2 * HOUR],
  ["its reset in seconds", (at: number) => tooMany({ resets_in_seconds: (at - Date.now()) / 1000 }), 2 * HOUR],
  ["no reset: one hour", () => tooMany(), HOUR],
  ["no reset but a retry-after, which can be the proxy's own: one hour", () => tooMany({}, { "retry-after": "1" }), HOUR],
  ["a body that is no JSON: one hour", () => new Response(words, { status: 429 }), HOUR],
  ["no body: one hour", () => new Response(null, { status: 429 }), HOUR],
  ["a reset that is over: one hour", () => tooMany({ resets_at: 1_700_000_000 }), HOUR],
  ["a body in parts", (at: number) => {
    const all = json({ error: { resets_at: at / 1000 } });
    return new Response(new ReadableStream({
      async start(c) {
        for (const part of [all.slice(0, 20), all.slice(20)]) { c.enqueue(new TextEncoder().encode(part)); await Bun.sleep(50); }
        c.close();
      },
    }), { status: 429 });
  }, 2 * HOUR],
] as [string, (at: number) => Response, number][])
  test("full by a 429 with " + what, async () => {
    const w = world(),
      at = soon(ms);
    expect(await w.turn(() => answer(at))).toBe(429);
    const [state, till] = await w.state();
    expect(state).toBe("full");
    expect(Math.abs((till as number) - at)).toBeLessThan(20_000);
    expect(readFileSync(w.full, "utf8")).not.toContain(words);
    // The layer refuses no request for it: the provider decides.
    expect(await w.turn(() => good())).toBe(200);
  });

for (const [what, raw, ms] of [
  ["a full window", (at: number) => windows({ primary: 100, secondary: 3, at }), 3 * HOUR],
  ["a retry-after", (at: number) => ({ "retry-after": String(Math.ceil((at - Date.now()) / 1000)) }), 2 * HOUR],
] as [string, (at: number) => Record<string, string>, number][])
  test("full by a 429 whose reset is only in the provider's own headers, from the queue: " + what, async () => {
    const w = world(),
      at = soon(ms);
    w.raw = raw(at);
    await w.turn(() => tooMany());
    await until(async () => Math.abs(((await w.state())[1] as number) - at) < 20_000);
  });

test("the end of full: its time, or a good answer below 100 %, and not an answer that says nothing", async () => {
  const w = world(),
    at = soon(HOUR);
  await w.turn(() => tooMany({ resets_at: at / 1000 }));
  // Also with one window below, as long as the other one says 100 %.
  for (const answer of [() => good(), () => good({ primary: 100, secondary: 3 }), () => good({ primary: 3, secondary: 100 }), () => new Response(words, { status: 500, headers: windows({ primary: 1 }) })]) {
    await w.turn(answer);
    expect(await w.state()).toEqual(["full", at]);
  }
  setSystemTime(at - 1000);
  expect(await w.state()).toEqual(["full", at]);
  setSystemTime(at);
  expect(await w.state()).toEqual(["ready"]);
  setSystemTime();
  expect(await w.state()).toEqual(["full", at]);
  await w.turn(() => good({ primary: 99, secondary: 40 }));
  expect(await w.state()).toEqual(["ready"]);
  expect(existsSync(w.full)).toBe(false);
  // One window below is not enough while the other is full.
  await w.turn(() => good({ primary: 3, secondary: 100, at2: at }));
  expect(await w.state()).toEqual(["full", at]);
});

test("the newest word with a reset counts, and a 429 without one never makes the time shorter", async () => {
  const w = world(),
    [late, early] = [soon(5 * HOUR), soon(HOUR / 2)];
  await w.turn(() => tooMany({ resets_at: late / 1000 }));
  await w.turn(() => tooMany());
  expect(await w.state()).toEqual(["full", late]);
  await w.turn(() => tooMany({ resets_at: early / 1000 }));
  expect(await w.state()).toEqual(["full", early]);
  await w.turn(() => good({ primary: 100, at: late }));
  expect(await w.state()).toEqual(["full", late]);
});

// The proxy reads the same clock. It writes a reset that is over by that clock as a few seconds from now.
for (const [what, answer] of [
  ["with no reset", () => tooMany()],
  ["with an hour in seconds", () => tooMany({ resets_in_seconds: 3600 })],
  ["with a reset that the proxy moved", () => tooMany({ resets_at: Math.ceil(Date.now() / 1000) + 2 })],
] as [string, () => Response][])
  for (const restart of [false, true])
    test("a 429 " + what + " heard while the clock is far ahead ends when the clock is right again" + (restart ? ", also over a restart" : ""), async () => {
      const w = world();
      setSystemTime(Date.now() + 200 * 24 * HOUR);
      await w.turn(answer);
      expect((await w.state())[0]).toBe("full");
      setSystemTime();
      if (restart) await w.again();
      expect(await w.state()).toEqual(["ready"]);
      // It does not come back when that day is there.
      expect(existsSync(w.full)).toBe(false);
      // The next one has its hour.
      await w.turn(() => tooMany());
      expect(Math.abs(((await w.state())[1] as number) - Date.now() - HOUR)).toBeLessThan(20_000);
    });

test("a far reset lasts no longer than it did when it was heard, and stays when the clock goes back", async () => {
  const w = world(),
    WEEK = 7 * 24 * HOUR,
    left = async () => ((await w.state())[1] as number) - Date.now();
  // A right clock: to the ms, also over a restart, and after a small step back.
  const at = soon(WEEK);
  await w.turn(() => good({ primary: 2, secondary: 100, at2: at }));
  await w.again();
  expect(await w.state()).toEqual(["full", at]);
  setSystemTime(Date.now() - 60_000);
  expect(await w.state()).toEqual(["full", at]);
  // Two hours back: still full for a week, not for a week and two hours.
  setSystemTime(Date.now() - 2 * HOUR);
  expect(Math.abs((await left()) - WEEK)).toBeLessThan(20_000);
  // A clock that was 200 days ahead.
  setSystemTime(Date.now() + 200 * 24 * HOUR);
  await w.turn(() => good({ primary: 100, after: WEEK }));
  setSystemTime();
  expect(Math.abs((await left()) - WEEK)).toBeLessThan(20_000);
  const once = await w.state();
  await w.again();
  expect(await w.state()).toEqual(once);
});

test("what comes late from an old 429 does not undo a newer word", async () => {
  const w = world(),
    go = Promise.withResolvers<void>(),
    at = soon(3 * HOUR);
  const old = w.turn(() => new Response(new ReadableStream({
    async start(c) {
      c.enqueue(new TextEncoder().encode('{"error":{'));
      await go.promise;
      c.enqueue(new TextEncoder().encode('"resets_at":' + at / 1000 + "}}"));
      c.close();
    },
  }), { status: 429 }));
  await until(async () => (await w.state())[0] === "full");
  await w.turn(() => good({ primary: 10 }));
  expect(await w.state()).toEqual(["ready"]);
  go.resolve();
  expect(await old).toBe(429);
  expect(await w.state()).toEqual(["ready"]);
});

test("a 429 or 503 of the proxy itself neither makes a login full nor ends it", async () => {
  const w = world(),
    at = soon(HOUR);
  w.trace = false;
  const own = [() => tooMany({ resets_at: at / 1000 }, windows({ primary: 100, at })), () => new Response(words, { status: 503 })];
  for (const answer of own) await w.turn(answer);
  expect(await w.state()).toEqual(["ready"]);
  w.trace = true;
  await w.turn(() => good({ primary: 100, at }));
  w.trace = false;
  for (const answer of [...own, () => good({ primary: 1 })]) await w.turn(answer);
  expect(await w.state()).toEqual(["full", at]);
});

test("full and its end hold over a restart", async () => {
  const w = world(),
    at = soon(HOUR);
  await w.turn(() => tooMany({ resets_at: at / 1000 }));
  await w.again();
  expect(await w.state()).toEqual(["full", at]);
  await w.turn(() => good({ primary: 1 }));
  await w.again();
  expect(await w.state()).toEqual(["ready"]);
});

test("a full state that cannot be read is unknown, stops no request, and the provider's next word repairs it", async () => {
  const w = world(),
    at = soon(HOUR);
  for (const text of ["", "17", "full", String(at) + "0"]) {
    writeFileSync(w.full, text);
    expect(await w.state()).toEqual(["unknown"]);
  }
  rmSync(w.full);
  mkdirSync(w.full);
  expect(await w.state()).toEqual(["unknown"]);
  rmSync(w.full, { recursive: true });
  writeFileSync(w.full, String(at), { mode: 0 });
  expect(await w.state()).toEqual(["unknown"]);
  expect(await w.turn(() => good())).toBe(200);
  expect(await w.state()).toEqual(["unknown"]);
  await w.turn(() => tooMany({ resets_at: at / 1000 }));
  expect(await w.state()).toEqual(["full", at]);
  writeFileSync(w.full, "?");
  await w.turn(() => good({ primary: 1 }));
  expect(await w.state()).toEqual(["ready"]);
});

test("a full state that cannot be written is known while the layer runs, and gets on the disk later", async () => {
  const w = world(),
    at = soon(HOUR);
  // A folder with something in it stands where the file goes, so the rename fails and all else works.
  const stand = () => (mkdirSync(w.full), writeFileSync(join(w.full, "x"), ""));
  stand();
  expect(await w.turn(() => tooMany({ resets_at: at / 1000 }))).toBe(429);
  expect(await w.state()).toEqual(["full", at]);
  expect(readdirSync(w.d).filter((f) => f.startsWith("note-"))).toEqual([]);
  rmSync(w.full, { recursive: true });
  expect(await w.state()).toEqual(["full", at]);
  expect(readFileSync(w.full, "utf8")).toBe(String(at));
  // The same for its end.
  rmSync(w.full);
  stand();
  expect(await w.turn(() => good({ primary: 1 }))).toBe(200);
  expect(await w.state()).toEqual(["ready"]);
  await w.again();
  expect(await w.state()).toEqual(["unknown"]);
});
