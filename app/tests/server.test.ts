import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { serve } from "@tinkered/bun";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import type { Scope } from "@tinkered/core";
import { afterAll, expect, test } from "vite-plus/test";

import { telemetry } from "~/components/telemetry/index.server";

type Server = typeof import("../cmds/server");

/** The real server command, run in this process; the lint bans a static parent import. */
const server: Server = await import(new URL("../cmds/server.ts", import.meta.url).href);

/** Takes the telemetry the root sends, so nothing leaves this machine. */
const collector = Bun.serve({ port: 0, fetch: () => new Response(null, { status: 204 }) });
const stop = new AbortController();

/** The command's root: a test reads where its `serve` listens. */
type Root = Scope.Starting & { readonly closed: Promise<unknown> };

const started = (await server.default({
  env: {
    PORT: "0",
    OTEL_SERVICE_NAME: "server-test",
    VICTORIA_TRACES_URL: `${collector.url}traces`,
    VICTORIA_LOGS_URL: `${collector.url}logs`,
    PUBLIC_ORIGIN: "https://app.example",
  },
  args: [],
  cwd: process.cwd(),
  signal: stop.signal,
  stdout: { write: () => true },
  stderr: { write: () => true },
  exit: (code, reason) => stop.abort(reason ?? code),
})) as Root;

/** Where a root's `serve` listens. */
const urlOf = (root: Root) => root.resolve(serve.url).get()!;

afterAll(async () => {
  stop.abort();
  await started.closed;
  await collector.stop();
});

/** A tab's call as it reaches the host behind a TLS proxy: an http request URL, an https Origin. */
const proxied = (path: string, body: unknown) =>
  fetch(new URL(path, urlOf(started)), {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.example" },
    body: JSON.stringify(body),
  });

/** One call over the command's own port, on a socket that sends `origin`. */
async function rpcOver(
  root: Root,
  origin: string,
  input = "{}",
  action = "board.read",
  cookie = "",
) {
  // Bun's WebSocket takes headers: a browser sets Origin itself.
  const socket = new WebSocket(`ws://${urlOf(root).host}/rpc`, {
    headers: { origin, cookie },
  } as never);
  const reply = await new Promise<string>((done) => {
    socket.onopen = () => socket.send(JSON.stringify([{ i: 1, a: action, t: input }]));
    socket.onmessage = (e) => done(JSON.parse(String(e.data))[0].t);
    socket.onclose = (e) => done(`closed ${e.code}`);
    socket.onerror = () => done("refused");
  });

  socket.close();
  return reply;
}

test("PUBLIC_ORIGIN reaches rpc: a socket from the public origin passes behind a TLS proxy", async () => {
  // Unset APP_LEDGER_DIR: the board of the repo's fixture ledgers.
  const reply = JSON.parse(await rpcOver(started, "https://app.example"));
  expect(reply.ok).toBe(true);
  expect(reply.value.projects.map((p: { name: string }) => p.name)).toEqual(["alpha", "beta"]);
  expect(await rpcOver(started, "https://evil.example")).not.toContain("alpha");
});

/** All three writes reach the same session check before their own validation. */
async function refusedDefaults(root: Root, origin: string, file: string) {
  const before = '{"lead":"claude/opus","thinking":"high"}';
  await writeFile(file, before, { mode: 0o600 });
  const calls = {
    "strategy.set": { key: "fallback", value: "configured", was: null },
    "engines.set": {
      lead: { provider: "claude", model: "opus" },
      mode: "auto",
      thinking: "medium",
      rotation: null,
    },
    "roles.set": { role: "lead", was: "old", patch: { effort: "medium" } },
  };

  for (const [action, input] of Object.entries(calls)) {
    const reply = await rpcOver(root, origin, JSON.stringify(input), action);
    expect(JSON.parse(reply), action).toMatchObject({ ok: false });
    expect(reply, action).toContain('"signIn":true');
    expect(await readFile(file, "utf8")).toBe(before);
  }
}

test.each([
  ["production", "off", "https://app.example", "unconfigured"],
  ["development", "off", "http://app.example", "https"],
  ["development", "off", "https://app.example", "unconfigured"],
  ["development", "on", "https://app.example", "no gate"],
  ["test", "off", "https://app.example", "no gate"],
  ["production", "on", "https://app.example", "session"],
])("Cloudflare and strategy RPCs: %s, gate %s, origin %s", async (mode, gate, origin, want) => {
  const dir = await mkdtemp(tmpdir() + "/mission-proxy-");
  const end = new AbortController();
  const password = crypto.randomUUID();
  if (want === "session") await writeFile(dir + "/password", password, { mode: 0o600 });

  const root = (await server.default({
    env: {
      PORT: "0",
      NODE_ENV: mode,
      PUBLIC_ORIGIN: origin,
      APP_GATE: gate,
      ...(want === "unconfigured" ? {} : { APP_PROXY_SECRET_FILE: dir + "/missing" }),
      HOME: dir,
      APP_STATE_DIR: dir,
      APP_PASSWORD_FILE: dir + "/password",
      MISSION_CONFIG: dir + "/settings",
      PASEO_URL: "ws://127.0.0.1:1/ws",
    },
    args: [],
    cwd: dir,
    signal: end.signal,
    stdout: { write: () => true },
    stderr: { write: () => true },
    exit: (code, reason) => end.abort(reason ?? code),
  })) as Root;
  try {
    const raw = await rpcOver(
      root,
      origin,
      JSON.stringify({ action: "list" }),
      "accounts.cloudflare",
    );
    const reply = JSON.parse(raw);

    if (want === "session") {
      expect(reply.ok).toBe(false);
      expect(raw).toContain('"signIn":true');

      await refusedDefaults(root, origin, dir + "/settings");
      const login = await fetch(new URL("/api/login", urlOf(root)), {
        method: "POST",
        body: new URLSearchParams({ password }),
        redirect: "manual",
      });
      const cookie = login.headers.get("set-cookie")?.split(";")[0];
      const list = await rpcOver(root, origin, '{"action":"list"}', "accounts.cloudflare", cookie);
      expect(JSON.parse(list)).toMatchObject({ ok: true, value: { error: "" } });
    } else {
      expect(reply.ok).toBe(true);
      expect(reply.value.error).toBe("Sign in over HTTPS to manage Cloudflare keys.");
    }

    if (want === "unconfigured") {
      const strategy = JSON.parse(await rpcOver(root, origin, "{}", "strategy.read"));
      expect(strategy).toMatchObject({
        ok: true,
        value: { current: {}, offered: { fallback: [] } },
      });
    }
  } finally {
    end.abort();
    await root.closed;
  }
});

test("a message with a phone photo in it (2 MiB) gets its answer: the socket takes what Paseo's daemon takes", async () => {
  const photo = "x".repeat(2 * 1024 * 1024);
  const reply = await rpcOver(started, "https://app.example", JSON.stringify({ photo }));
  expect(reply).not.toMatch(/^closed/);
  expect(JSON.parse(reply).ok).toBe(true);
});

test("PUBLIC_ORIGIN reaches telemetry: a tab batch from the public origin is taken", async () => {
  const reply = await proxied("/api/telemetry", { logs: [], traces: [] });

  expect(reply?.status).toBe(202);
});

test("an empty PUBLIC_ORIGIN counts as unset: rpc and telemetry take the request URL's origin", async () => {
  const quiet = new AbortController();
  const plain = (await server.default({
    env: {
      PORT: "0",
      OTEL_SERVICE_NAME: "server-test",
      VICTORIA_TRACES_URL: `${collector.url}traces`,
      VICTORIA_LOGS_URL: `${collector.url}logs`,
      PUBLIC_ORIGIN: "",
    },
    args: [],
    cwd: process.cwd(),
    signal: quiet.signal,
    stdout: { write: () => true },
    stderr: { write: () => true },
    exit: (code, reason) => quiet.abort(reason ?? code),
  })) as Root;
  const at = urlOf(plain);
  const post = (path: string, body: unknown) =>
    fetch(new URL(path, at), {
      method: "POST",
      headers: { "content-type": "application/json", origin: at.origin },
      body: JSON.stringify(body),
    });

  // The socket's request URL is http://localhost:<port>, so that is the origin it takes.
  const local = await rpcOver(plain, "http://localhost");
  expect(local).toBe("refused"); // port differs: not the request URL's origin
  expect((await post("/api/telemetry", { logs: [], traces: [] }))?.status).toBe(202);
  quiet.abort();
  await plain.closed;
});

test("a telemetry origin that is not an http(s) URL fails its root's start, naming telemetry.origin", async () => {
  const failureOf = async (origin: string) => {
    const sink = telemetry.server({
      service: "server-test",
      tracesUrl: new URL(`${collector.url}traces`),
      logsUrl: new URL(`${collector.url}logs`),
      origin,
    });
    try {
      await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), sink] }).close();
      return { origin, kind: undefined, label: undefined };
    } catch (error) {
      const { kind, payload } = Object(error);
      return { origin, kind, label: Object(payload).label };
    }
  };

  // No scheme, a file URL (its origin is "null"), another scheme, and "null" itself.
  const origins = ["app.example", "file:///x", "ftp://app.example", "null"];
  expect(await Promise.all(origins.map(failureOf))).toEqual(
    origins.map((origin) => ({ origin, kind: "DataValidationFailed", label: "telemetry.origin" })),
  );
});

test("with no collector named the server starts, telemetry off: health answers, a tab's batch is taken and dropped", async () => {
  const quiet = new AbortController();
  const bare = (await server.default({
    env: { PORT: "0" },
    args: [],
    cwd: process.cwd(),
    signal: quiet.signal,
    stdout: { write: () => true },
    stderr: { write: () => true },
    exit: (code, reason) => quiet.abort(reason ?? code),
  })) as Root;
  const at = urlOf(bare);

  const health = await fetch(new URL("/api/health", at));
  expect(health.status).toBe(200);
  const batch = await fetch(new URL("/api/telemetry", at), {
    method: "POST",
    headers: { "content-type": "application/json", origin: at.origin },
    body: JSON.stringify({ spans: [], logs: [] }),
  });
  expect(await batch.json()).toEqual({ ok: true, telemetry: "off" });

  quiet.abort();
  await bare.closed;
});

test("telemetry off takes a batch and says so", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  expect(scope.run(server.telemetryOff, {})).toEqual({ ok: true, telemetry: "off" });
  await scope.close();
});
