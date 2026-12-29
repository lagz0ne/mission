import { afterEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from "node:fs";
import { start, setRoute, issue, end, clearBlock, setup } from "../login-layer/layer.ts";

const scratch: string[] = [];
function dir() {
  const d = mkdtempSync(join(tmpdir(), "layer-"));
  scratch.push(d);
  return d;
}
afterEach(() => {
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});
const route = { project: "toy", mission: "one", role: "doer", login: "a", models: ["gpt-5.4"] };
const json = JSON.stringify;
const rows = (d: string, f: string) =>
  readFileSync(join(d, f), "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
const text = "no-prompt-in-layer-logs";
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
  const proxy = Bun.serve({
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
  setup(
    d,
    ["a", "b"].map((name) => ({ name, provider: "codex" })),
  );
  setRoute(d, "builder", route);
  const key = issue(d, "builder"),
    layer = start(d, 0, proxy.port!);
  const post = (token = key, model = "gpt-5.4", more = {}) =>
    fetch(layer.url + "v1/responses", {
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
    expect((await post("")).status).toBe(401);
    expect((await post(key + "x")).status).toBe(401);
    expect((await post(key, "gpt-5.4", { "X-Api-Key": "other" })).status).toBe(401);
    expect((await post(key, "gpt-5.4", { Cookie: "session=other" })).status).toBe(401);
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
    layer.stop(true);
    proxy.stop(true);
  }
}, 30000);

test("the kit pins Codex to HTTP, separates staging, and guards the login and proxy settings", async () => {
  const { settings, profile, activate, validateAuth } = await import("../login-layer/kit.ts");
  const d = dir();
  setup(d, [{ name: "solo", provider: "codex" }]);
  const config = settings(d);
  expect(config.server).toMatchObject({ host: "127.0.0.1", "commercial-mode": true });
  expect(config.routing).toMatchObject({
    "force-model-prefix": true,
    "session-affinity": false,
    retry: { "max-retry-credentials": 1, "request-retry": 0 },
  });
  expect(config.multimedia["disable-image-generation"]).toBe(true);
  expect(config.upstream.codex["disable-codex-cloaking"]).toBe(true);
  expect(config.plugins.enabled).toBe(false);
  expect(config.management["disable-control-panel"]).toBe(true);
  expect(profile()).toContain("supports_websockets = false");
  expect(profile()).toContain("http://127.0.0.1:");
  const { writeFileSync } = await import("node:fs");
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
  const key = issue(d, "builder");
  const queue: unknown[] = [];
  let seq = 0,
    release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const proxy = Bun.serve({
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
    layer.stop(true);
    proxy.stop(true);
  }
});

test("the device helper stages only a saved Codex record, keeps diagnostics private and ignores exit status", async () => {
  const { signIn } = await import("../login-layer/kit.ts");
  const { writeFileSync } = await import("node:fs");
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
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("data: {}\n\n") });
  const layer = start(d, 0, proxy.port!);
  const status = async (key: string) =>
    (
      await fetch(layer.url + "v1/responses", {
        method: "POST",
        headers: { Authorization: "Bearer " + key },
        body: json({ model: "gpt-5.4", stream: true }),
      })
    ).status;
  try {
    const running = issue(d, "builder"),
      listing = issue(d, "builder"),
      other = issue(d, "build");
    expect([await status(running), await status(listing)]).toEqual([200, 200]);
    expire(d, listing);
    expect([await status(running), await status(listing)]).toEqual([200, 401]);
    end(d, "builder");
    expect([await status(running), await status(other)]).toEqual([401, 200]);
    setRoute(d, "builder", route);
    expect(await status(running)).toBe(401);
    expect(() => issue(d, "nobody")).toThrow();
  } finally {
    layer.stop(true);
    proxy.stop(true);
  }
});

test("a refusal by the proxy itself blocks no login, and an answer that stopped early is counted", async () => {
  const d = dir();
  setup(d, [{ name: "a", provider: "codex" }]);
  setRoute(d, "builder", route);
  const key = issue(d, "builder");
  let refuse = true;
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (req.url.includes("/usage-queue")) return Response.json([]);
      if (refuse) return Response.json({ error: "Invalid API key" }, { status: 401 });
      return new Response(
        "data: " + json({ type: "response.incomplete", response: { usage: { input_tokens: 7, output_tokens: 3 } } }) + "\n\n",
      );
    },
  });
  const layer = start(d, 0, proxy.port!);
  const post = () =>
    fetch(layer.url + "v1/responses", {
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
    layer.stop(true);
    proxy.stop(true);
  }
});

test("a builder gets its key and its folders, none of the daemon's secrets, and its key ends with it", async () => {
  const { copyFileSync, writeFileSync } = await import("node:fs");
  const d = dir();
  for (const f of ["kit.ts", "layer.ts"]) copyFileSync(join(import.meta.dir, "../login-layer", f), join(d, f));
  setup(d, [{ name: "a", provider: "codex" }]);
  setRoute(d, "builder", route);
  const codex = join(d, "codex");
  writeFileSync(
    codex,
    `#!${process.execPath}\nconsole.log(JSON.stringify({env:process.env,keys:require("node:fs").readdirSync(${json(join(d, "keys"))}).length}))\n`,
    { mode: 0o700 },
  );
  writeFileSync(join(d, "codex.path"), codex + "\n");
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, join(d, "kit.ts"), "builder", "builder", ...args], {
      stderr: "inherit",
      env: {
        HOME: "/home/person",
        PATH: process.env.PATH!,
        PASEO_HOME: "/paseo",
        PASEO_AGENT_ID: "one",
        CLAUDE_CODE_OAUTH_TOKEN: "secret",
        OPENAI_API_KEY: "secret",
        CODEX_HOME: "/other",
      },
    });
    const out = JSON.parse(await new Response(child.stdout).text());
    expect(await child.exited).toBe(0);
    return out;
  };
  const { env, keys } = await run("app-server");
  expect(keys).toBe(1);
  expect(readdirSync(join(d, "keys"))).toEqual([]);
  expect(env).toMatchObject({
    HOME: "/home/person",
    PASEO_HOME: "/paseo",
    PASEO_AGENT_ID: "one",
    CODEX_HOME: join(d, "profiles", "builder"),
  });
  expect(env.MISSION_ROUTE_KEY).toMatch(/^builder\.[0-9a-f]{64}$/);
  expect(json(env)).not.toContain("secret");
  expect((await run("--version")).env.MISSION_ROUTE_KEY).toBeUndefined();
});
