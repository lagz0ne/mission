import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";

import { serve } from "@tinkered/bun";
import { exits } from "@tinkered/cli/test";
import type { Scope, transport } from "@tinkered/core";
import { afterAll, afterEach, expect, test, vi } from "vite-plus/test";

import { fakeLink, serverSide } from "./browser/paseo-side";

const fixture = vi.hoisted(() => ({
  staticDir: "",
  routes: [] as string[],
  services: [] as readonly transport.Service[],
  root: {} as Scope.RootOptions,
  pages: [
    "/manifest.webmanifest",
    "/icon.svg",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-512.png",
    "/apple-touch-icon.png",
    "/index.html",
    "/offline.html",
    "/sw.js",
    "/assets/main-a1b2.js",
    "/assets/*",
    "/*",
  ],
}));

// Capture the actual dispatch tables. Keep the app and its transports, replace only the daemon and built files.
vi.mock("../cmds/client-files", async () => {
  const dir = await mkdtemp(tmpdir() + "/test-static-");
  const large = new Uint8Array(1024 * 1024);
  for (let offset = 0; offset < large.length; offset += 65536) {
    crypto.getRandomValues(large.subarray(offset, offset + 65536));
  }

  await writeFile(dir + "/small", "<html><body></body></html>");
  await writeFile(dir + "/large", large);
  fixture.staticDir = dir;
  const paths = fixture.pages.filter((p) => !p.endsWith("*"));
  return {
    clientFiles: Object.fromEntries(
      paths.map((p) => [p, dir + (p.startsWith("/assets/") ? "/large" : "/small")]),
    ),
  };
});

afterAll(async () => {
  if (fixture.staticDir) await rm(fixture.staticDir, { recursive: true });
});

vi.mock("@tinkered/core", async (original) => {
  const core = await original<typeof import("@tinkered/core")>();
  return {
    ...core,
    createScope: (o: Scope.RootOptions) =>
      core.createScope({
        ...o,
        ...fixture.root,
        capsules: [fixture.root.capsules, o.capsules],
      }),
  };
});

vi.mock("@tinkered/bun", async (original) => {
  const bun = await original<typeof import("@tinkered/bun")>();
  return {
    ...bun,
    ws: {
      ...bun.ws,
      server: (o: Parameters<typeof bun.ws.server>[0]) => {
        if ("services" in o) fixture.services = o.services;
        return bun.ws.server(o);
      },
    },
  };
});

vi.mock("~/components/requests/index.server", async (original) => {
  const requests = await original<typeof import("~/components/requests/index.server")>();
  return {
    ...requests,
    routes: new Proxy(requests.routes, {
      apply(target, receiver, args) {
        fixture.routes = Object.keys(args[0].table);
        return Reflect.apply(target, receiver, args);
      },
    }),
  };
});

type Server = typeof import("../cmds/server");
const server: Server = await import(new URL("../cmds/server.ts", import.meta.url).href);
const origin = "https://app.example";
const header = "x-mission-door";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

// A test proxy replaces the header on the first request, including a WebSocket handshake.
async function proxy(target: URL, word: string) {
  const listener = createServer((client) => {
    let data = Buffer.alloc(0);
    const receive = (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      const end = data.indexOf("\r\n\r\n");
      if (end < 0) return;

      client.off("data", receive);
      const head = data
        .subarray(0, end)
        .toString()
        .split("\r\n")
        .filter((line) => !line.toLowerCase().startsWith(header + ":"));
      const upstream = connect(Number(target.port), "127.0.0.1");
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());

      upstream.write([...head, header + ": " + word, "", ""].join("\r\n"));
      upstream.write(data.subarray(end + 4));
      client.pipe(upstream).pipe(client);
    };

    client.on("data", receive);
  });

  await new Promise<void>((ready) => listener.listen(0, "127.0.0.1", ready));
  cleanups.push(async () => {
    listener.close();
  });
  const at = listener.address();
  if (!at || typeof at === "string") throw Error("no test port");
  return new URL("http://127.0.0.1:" + at.port);
}

async function boot(mode = "private") {
  const dir = await mkdtemp(tmpdir() + "/test-door-");
  const file = dir + "/word";
  const word = "test-" + crypto.randomUUID();
  if (mode !== "missing") {
    await writeFile(file, mode === "empty" ? " \n" : word + "\n", {
      mode: 0o600,
    });
    if (mode === "public") await chmod(file, 0o644);
  }

  const events: unknown[] = [];
  const write = (s: string) => {
    events.push(s);
    return true;
  };

  const fake = fakeLink([], false, {
    call: async (...args) => {
      events.push(args);
      return { bytes: new Uint8Array([1, 2]), mime: "image/png" };
    },
    upload: async (agent, file, host) => {
      events.push([agent, file, host]);
      return {
        requestId: "upload",
        error: null,
        file: {
          type: "uploaded_file",
          id: "test",
          path: "/file",
          fileName: file.fileName,
          mimeType: file.mimeType,
          size: file.bytes.length,
        },
      };
    },
  });

  const record = dir + "/exits.tsv";
  fixture.root = {
    observe: { export: (span) => events.push(span), log: (entry) => events.push(entry) },
    presets: serverSide(fake.link).presets,
    capsules: [exits({ file: record })],
  };

  const end = new AbortController();
  const root = (await server.default({
    env: {
      PORT: "0",
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      PUBLIC_ORIGIN: origin,
      APP_GATE: "off",
      ...(mode === "unset" ? {} : { APP_PROXY_SECRET_FILE: file }),
      HOME: dir,
      APP_STATE_DIR: dir,
      PASEO_URL: "ws://127.0.0.1:1",
    },
    args: [],
    cwd: dir,
    signal: end.signal,
    stdout: { write },
    stderr: { write },
    exit: (code, reason) => end.abort(reason ?? code),
  })) as Scope.Starting & { closed: Promise<unknown> };

  cleanups.push(async () => {
    end.abort();
    await root.closed;
    const text = await readFile(record, "utf8");
    expect(text.length).toBeGreaterThan(0);
    expect((text + JSON.stringify(events)).includes(word)).toBe(false);
  });
  const direct = root.resolve(serve.url).get()!;
  const via = await proxy(direct, word);
  return { direct, via, events, word };
}

async function call(base: URL, action: string, given = "", input: unknown = {}) {
  const ws = new WebSocket("ws://" + base.host + "/rpc", {
    headers: { origin, ...(given ? { [header]: given } : {}) },
  } as never);
  const reply = await new Promise<string>((resolve) => {
    ws.onopen = () => {
      const watch = !action.includes(".") ? { w: 1 } : {};
      ws.send(JSON.stringify([{ i: 1, a: action, t: JSON.stringify(input), ...watch }]));
    };
    ws.onmessage = (e) => {
      const message = JSON.parse(String(e.data))[0];
      resolve(message.t ?? "code-" + message.e);
    };
    ws.onerror = () => resolve("denied");
    ws.onclose = () => resolve("closed");
  });
  ws.close();
  return reply;
}

const request = (base: URL, path: string, method = "GET", given = "") =>
  fetch(new URL(path, base), {
    method,
    headers: { origin, ...(given ? { [header]: given } : {}) },
    redirect: "manual",
    keepalive: false,
  });

async function checkRoute(
  route: string,
  publicFiles: Set<string>,
  direct: URL,
  via: URL,
  word: string,
) {
  const [method, p] = route.split(" ") as [string, string];
  const path = p.replace(/\{\w+\}/g, "test");
  const free = path === "/api/health" || publicFiles.has(path);
  for (const given of ["", "wrong"]) {
    const res = await request(direct, path, method, given);
    expect(res.status, route).toBe(free ? 200 : 403);
    await res.arrayBuffer();
  }

  const allowed = await request(via, path, method, "wrong");
  if (method === "GET" && path !== "/login" && path !== "/api/attachment") {
    expect(allowed.status, route).toBe(path === "/assets/other" ? 404 : 200);
  } else expect(allowed.status, route).not.toBe(403);
  expect((await allowed.text()).includes(word)).toBe(false);
}

test("each HTTP route, asset and socket service requires a proxy before dispatch", async () => {
  const { direct, via, word } = await boot();
  expect(fixture.routes).toContain("GET /accounts");
  expect(fixture.services.length).toBeGreaterThan(0);

  const publicFiles = new Set(fixture.pages.slice(0, 6));
  const http = [
    ...fixture.routes,
    ...fixture.pages.map((p) => "GET " + p.replace("*", "other")),
    ...fixture.services.flatMap((service) =>
      Object.keys(service.uploads ?? {}).map((address) => "POST /rpc/" + address),
    ),
    "GET /unknown",
  ];

  expect(http).toContain("POST /rpc/file.send");
  for (const route of http) {
    await checkRoute(route, publicFiles, direct, via, word);
  }

  for (const path of [...publicFiles, "/api/health"]) {
    expect((await request(direct, path, "HEAD")).status).toBe(200);
    expect((await request(direct, path, "POST")).status).toBe(403);
  }

  for (const service of fixture.services) {
    for (const given of ["", "wrong"]) {
      expect(await call(direct, service.addresses[0]!, given)).toBe("denied");
    }

    // Exercise every service through the signed route. Invalid inputs cannot run a write.
    const address = service.addresses.find((key) => key.endsWith(".ask")) ?? service.addresses[0]!;
    const reply = await call(via, address, "wrong", null);
    expect(reply, address).not.toMatch(/denied|closed|signIn|^code-/);
  }
}, 20000);

test("the proxy replaces caller input for upgrades, reads, attachments and byte uploads", async () => {
  const { direct, via, word } = await boot();
  expect(await call(direct, "ready.read", "", { project: "journal", host: "" })).toBe("denied");
  expect(await call(direct, "move.read", "", { kind: "list" })).toBe("denied");

  for (const [action, input] of [
    ["link.ping", {}],
    ["strategy.read", {}],
    ["ready.read", { project: "", host: "" }],
    ["move.read", { kind: "list" }],
    ["accounts.cloudflare", { action: "list" }],
  ] as const) {
    const raw = await call(via, action, "wrong", input);
    expect(raw.includes(word)).toBe(false);
    expect(JSON.parse(raw).ok).toBe(true);
    if (action === "accounts.cloudflare") expect(JSON.parse(raw).value.error).toBe("");
  }

  const removed = vi.spyOn(Headers.prototype, "delete");
  const picture = await request(
    via,
    "/api/attachment?path=/demo/paseo-attachments/" + "a".repeat(64) + ".png&host=linked",
  );
  expect(removed).toHaveBeenCalledWith(header);
  removed.mockRestore();
  expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([1, 2]);

  const upload = await fetch(new URL("/rpc/file.send", via), {
    method: "POST",
    headers: {
      origin,
      "x-input": JSON.stringify({
        agent: "demo",
        server: "linked",
        name: "doc",
        mimeType: "text/plain",
      }),
      "content-type": "application/octet-stream",
    },
    body: "hello",
    keepalive: false,
  });
  expect(await upload.text()).toContain('"taken"');
});

test.each(["missing", "empty", "public"])(
  "a %s proxy file refuses protected traffic and logs one safe line",
  async (mode) => {
    const { via, events } = await boot(mode);
    expect((await request(via, "/api/health")).status).toBe(200);
    expect((await request(via, "/accounts")).status).toBe(403);
    expect(await call(via, "link.ping")).toBe("denied");
    expect(
      events.filter((s) => typeof s === "string" && s.includes("APP_PROXY_SECRET_FILE")),
    ).toHaveLength(1);
  },
);

// Use the raw compressed responses so fetch cannot hide a change in wire size or encoding.
async function asset(base: URL, path: string, method: string, tag = "") {
  const res = await fetch(new URL(path, base), {
    method,
    headers: tag ? { "if-none-match": tag } : {},
    decompress: false,
    keepalive: false,
  });
  return {
    status: res.status,
    tag: res.headers.get("etag"),
    cache: res.headers.get("cache-control"),
    encoding: res.headers.get("content-encoding"),
    length: res.headers.get("content-length"),
    bytes: (await res.arrayBuffer()).byteLength,
  };
}

test("a protected page, worker, hashed asset and icon keep Bun's static responses", async () => {
  const { direct, via } = await boot();
  const { direct: native } = await boot("unset");

  const stale = await asset(native, "/assets/old.js", "GET", "*");
  expect(stale.status).toBe(404);
  expect(await asset(via, "/assets/old.js", "GET", "*")).toEqual(stale);
  for (const path of ["/index.html", "/sw.js", "/assets/main-a1b2.js", "/icon-192.png"]) {
    const first = await asset(native, path, "GET");
    expect(first.status).toBe(200);
    expect(first.tag).toMatch(/^"[0-9a-f]{16}"$/);
    expect(await asset(via, path, "GET"), path).toEqual(first);
    expect(await asset(via, path, "HEAD")).toEqual({ ...first, bytes: 0 });
    expect(await asset(via, path, "GET", '"other"')).toEqual(first);
    if (!path.startsWith("/icon")) {
      expect((await asset(direct, path, "GET", "*")).status).toBe(403);
    }

    for (const tag of [
      first.tag!,
      "W/" + first.tag,
      '"stale", W/' + first.tag + ', "other"',
      "*",
    ]) {
      for (const method of ["GET", "HEAD"]) {
        const cached = await asset(native, path, method, tag);
        expect(cached).toMatchObject({ status: 304, bytes: 0 });
        expect(await asset(via, path, method, tag), path).toEqual(cached);
      }
    }
  }
}, 20000);
