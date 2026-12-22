import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterAll, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { paseoServer } from "@/paseo/bridge.server";
import { daemonAt, daemonEnv, otherAt } from "@/paseo/own.server";

// Which daemon the server links to: Mission's own when the config file says "daemon": "own", else PASEO_URL's.

const root = mkdtempSync(`${tmpdir()}/own-daemon-`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A config file of the test, with these words. */
function config(name: string, words: object | string) {
  const file = `${root}/${name}.json`;
  writeFileSync(file, typeof words === "string" ? words : JSON.stringify(words));
  return file;
}

/** Where the server would link with this env: null for PASEO_URL's daemon. */
async function linkedWith(env: Record<string, string>) {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const at = await scope.run(daemonAt, { tags: [daemonEnv(env)] });
  await scope.close();
  return at;
}

/** The daemon beside the home one with this env: null for none. */
async function besideWith(env: Record<string, string>) {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const at = await scope.run(otherAt, { tags: [daemonEnv(env)] });
  await scope.close();
  return at;
}

/** A daemon's home with its pid file, as a running one leaves it: a live pid (this test's), and its socket file. */
function running(home: string, listen: string, pid = process.pid) {
  mkdirSync(home, { recursive: true });
  writeFileSync(`${home}/paseo.pid`, JSON.stringify({ pid, listen }));
  if (listen.startsWith("unix://")) writeFileSync(listen.slice("unix://".length), "");
  return home;
}

/** A fake daemon: a WebSocket server on a Unix socket or a port, and the first hello each connect sends it. */
function fakeDaemon(at: { unix: string } | { port: 0 }) {
  const hellos: { path: string; hello: unknown }[] = [];
  const said = Promise.withResolvers<void>();
  const server = Bun.serve({
    ...at,
    fetch: (request, server) =>
      server.upgrade(request, { data: new URL(request.url).pathname })
        ? undefined
        : new Response(null, { status: 400 }),
    websocket: {
      data: "",
      message: (socket, message) => {
        hellos.push({ path: socket.data, hello: JSON.parse(String(message)) });
        said.resolve();
      },
    },
  });
  return { server, hellos, said: said.promise };
}

/** The server's Paseo side with this env, until the fake daemon gets its hello. */
async function helloOf(
  url: string,
  env: Record<string, string>,
  daemon: ReturnType<typeof fakeDaemon>,
) {
  const live = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url, env }),
      bridge.live({ serve: true }),
    ],
  }).ready;
  await Promise.race([daemon.said, Bun.sleep(15_000)]);
  await live.close();
  await daemon.server.stop(true);
  return daemon.hellos[0];
}

test("without the word daemon: own the server keeps PASEO_URL's daemon", async () => {
  expect(await linkedWith({ HOME: `${root}/nobody` })).toBeNull();
  expect(await linkedWith({ MISSION_CONFIG: config("plain", { projects: {} }) })).toBeNull();
  expect(await linkedWith({ MISSION_CONFIG: config("broken", "{") })).toBeNull();
  expect(await linkedWith({ MISSION_CONFIG: config("other", { daemon: "paseo" }) })).toBeNull();
});

test("with daemon: own the server takes the socket of Mission's daemon from its home", async () => {
  const home = `${root}/dhome`;
  mkdirSync(home, { recursive: true });
  writeFileSync(
    `${home}/paseo.pid`,
    JSON.stringify({ pid: 1, listen: `unix://${root}/moved.sock` }),
  );
  const own = config("own", { daemon: "own", daemonHome: home });
  expect(await linkedWith({ MISSION_CONFIG: own })).toEqual({
    listen: `unix://${root}/moved.sock`,
    credential: `${home}/local-credential`,
  });

  // MISSION_DAEMON=own says it with no config; before its first start the home has no pid file: the socket mission daemon makes
  const data = `${root}/data/mission-daemon/home`;
  expect(
    await linkedWith({
      HOME: `${root}/nobody`,
      MISSION_DAEMON: "own",
      XDG_DATA_HOME: `${root}/data`,
    }),
  ).toEqual({
    listen: `unix://${data}/paseo.sock`,
    credential: `${data}/local-credential`,
  });

  // daemonHome with ~ is under HOME; MISSION_DAEMON_HOME wins over the config
  const tilde = config("tilde", { daemon: "own", daemonHome: "~/d" });
  expect(await linkedWith({ HOME: root, MISSION_CONFIG: tilde })).toMatchObject({
    credential: `${root}/d/local-credential`,
  });
  expect(
    await linkedWith({ MISSION_CONFIG: tilde, MISSION_DAEMON_HOME: `${root}/e` }),
  ).toMatchObject({
    credential: `${root}/e/local-credential`,
  });
});

// a daemon before Paseo 0.22 has no owner socket: one with a password lets in its home's token
test("the link says hello to Mission's daemon on its socket with the home's token, when it names no owner socket", async () => {
  const home = `${root}/linked`;
  mkdirSync(home, { recursive: true });
  const daemon = fakeDaemon({ unix: `${home}/paseo.sock` });
  writeFileSync(`${home}/local-credential`, "tok-own\n");
  const own = config("linked", { daemon: "own", daemonHome: home });

  const said = await helloOf("ws://127.0.0.1:9/ws", { MISSION_CONFIG: own }, daemon);
  expect(said).toMatchObject({
    path: "/ws",
    hello: {
      type: "hello",
      clientId: expect.stringMatching(/^mission-server-[0-9a-f]{8}$/),
      auth: { kind: "localCredential", token: "tok-own" },
    },
  });
}, 20_000);

// Paseo 0.22 names its owner socket in paseo.pid: there the daemon lets its owner in with no password, and refuses the old token
test("the link says hello to Mission's daemon on its owner socket when the pid file names one, with no token, not on the shared one", async () => {
  const home = `${root}/owner`;
  mkdirSync(home, { recursive: true });
  const shared = fakeDaemon({ unix: `${home}/paseo.sock` });
  const owner = fakeDaemon({ unix: `${root}/owner.sock` });
  writeFileSync(
    `${home}/paseo.pid`,
    JSON.stringify({ pid: process.pid, listen: `${home}/paseo.sock`, ownerEndpoint: `${root}/owner.sock` }),
  );
  writeFileSync(`${home}/local-credential`, "tok-old\n");
  const own = config("owner", { daemon: "own", daemonHome: home });

  const said = await helloOf("ws://127.0.0.1:9/ws", { MISSION_CONFIG: own }, owner);
  await shared.server.stop(true);
  expect(said).toMatchObject({ path: "/ws", hello: { type: "hello" } });
  expect(said?.hello).not.toHaveProperty("auth");
  expect(shared.hellos).toEqual([]);
}, 20_000);

test("the link to Mission's daemon says hello with no token when its home has none", async () => {
  const home = `${root}/bare`;
  mkdirSync(home, { recursive: true });
  const daemon = fakeDaemon({ unix: `${home}/paseo.sock` });
  const own = config("bare", { daemon: "own", daemonHome: home });

  const said = await helloOf("ws://127.0.0.1:9/ws", { MISSION_CONFIG: own }, daemon);
  expect(said?.hello).toMatchObject({ type: "hello", clientId: expect.stringMatching(/^mission-server-/) });
  expect(said?.hello).not.toHaveProperty("auth.kind", "localCredential");
}, 20_000);

test("without the word the link says hello to the daemon at PASEO_URL", async () => {
  const daemon = fakeDaemon({ port: 0 });
  const said = await helloOf(
    `ws://127.0.0.1:${daemon.server.port}/ws`,
    { HOME: `${root}/nobody` },
    daemon,
  );
  expect(said).toMatchObject({ path: "/ws", hello: { type: "hello", clientId: expect.stringMatching(/^mission-server-/) } });
  expect(said?.hello).not.toHaveProperty("auth");
}, 20_000);

test("each server process says hello with its own client id, so a second copy never joins the live one's session", async () => {
  // Paseo resumes a session by its client id: a check or a probe with the live app's id took over its session
  const [one, two] = [fakeDaemon({ port: 0 }), fakeDaemon({ port: 0 })];

  const first = await helloOf(`ws://127.0.0.1:${one.server.port}/ws`, { HOME: `${root}/nobody` }, one);
  const second = await helloOf(`ws://127.0.0.1:${two.server.port}/ws`, { HOME: `${root}/nobody` }, two);

  const [a, b] = [first, second].map((said) => z.object({ hello: z.object({ clientId: z.string() }) }).parse(said).hello.clientId);
  expect(a).toMatch(/^mission-server-[0-9a-f]{8}$/);
  expect(b).toMatch(/^mission-server-[0-9a-f]{8}$/);
  expect(b).not.toBe(a);
}, 40_000);

test("while both run, the daemon beside the home one is linked too, when its pid file is there", async () => {
  // home is PASEO_URL's: beside it, Mission's own, from its home's pid file
  const own = running(`${root}/beside-own`, `unix://${root}/beside.sock`);
  expect(await besideWith({ MISSION_DAEMON_HOME: own, HOME: `${root}/nobody` })).toEqual({
    listen: `unix://${root}/beside.sock`,
    credential: `${own}/local-credential`,
  });
  // not running (no pid file): none
  expect(
    await besideWith({ MISSION_DAEMON_HOME: `${root}/never`, HOME: `${root}/nobody` }),
  ).toBeNull();

  // home is Mission's own: beside it, PASEO_URL's, when PASEO_HOME (else the config's paseoHome, else ~/.paseo) has one
  const paseo = running(`${root}/paseo-home`, "127.0.0.1:6767");
  expect(await besideWith({ MISSION_DAEMON: "own", PASEO_HOME: paseo })).toEqual({
    listen: "",
    credential: "",
  });
  const tilde = config("beside", { daemon: "own", paseoHome: "~/paseo-home" });
  expect(await besideWith({ MISSION_CONFIG: tilde, HOME: root })).toEqual({
    listen: "",
    credential: "",
  });
  expect(await besideWith({ MISSION_DAEMON: "own", HOME: `${root}/nobody` })).toBeNull();
});

test("the daemon beside counts only as embed's running() says: a live pid, its socket there, two homes, no PASEO_HOST", async () => {
  const nobody = `${root}/nobody`;
  // a pid file a dead daemon left: its pid names no process
  const dead = running(`${root}/dead`, "127.0.0.1:7001", 2 ** 22 + 7);
  expect(await besideWith({ MISSION_DAEMON_HOME: dead, HOME: nobody })).toBeNull();
  // a pid file with no pid
  const bare = `${root}/no-pid`;
  mkdirSync(bare, { recursive: true });
  writeFileSync(`${bare}/paseo.pid`, JSON.stringify({ listen: "127.0.0.1:7002" }));
  expect(await besideWith({ MISSION_DAEMON_HOME: bare, HOME: nobody })).toBeNull();
  // its unix socket is gone: the pid may be another process's now
  const gone = running(`${root}/gone`, `unix://${root}/gone.sock`);
  rmSync(`${root}/gone.sock`);
  expect(await besideWith({ MISSION_DAEMON_HOME: gone, HOME: nobody })).toBeNull();

  const own = running(`${root}/alive`, `unix://${root}/alive.sock`);
  expect(await besideWith({ MISSION_DAEMON_HOME: own, HOME: nobody })).toMatchObject({
    listen: `unix://${root}/alive.sock`,
  });
  // PASEO_HOST names one daemon: none beside it
  expect(
    await besideWith({ MISSION_DAEMON_HOME: own, HOME: nobody, PASEO_HOST: "h:1" }),
  ).toBeNull();
  // the live home and Mission's are one folder: one daemon, none beside it
  const one = config("one-home", { paseoHome: own });
  expect(await besideWith({ MISSION_DAEMON_HOME: own, MISSION_CONFIG: one })).toBeNull();
});
