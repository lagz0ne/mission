// The command line's client of a home's daemon: on Paseo 0.22 the owner socket paseo.pid names, else the socket it listens on.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonClient, homeReach } from "../server/daemon-port.ts";

const root = mkdtempSync(join(tmpdir(), "mission-dc-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A fake daemon on a Unix socket: it counts the hellos it gets and answers none. */
function fakeDaemon(unix: string) {
  const hellos: unknown[] = [];
  const server = Bun.serve({
    unix,
    fetch: (request, server) => (server.upgrade(request, { data: "" }) ? undefined : new Response(null, { status: 400 })),
    websocket: { data: "", message: (_socket, message) => void hellos.push(JSON.parse(String(message))) },
  });
  return { server, hellos };
}

/** Whichever fake gets the hello: the client gives up after a short wait, as no answer comes. */
async function helloAt(pid: Record<string, unknown>, home: string) {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "paseo.pid"), JSON.stringify({ pid: process.pid, ...pid }));
  await daemonClient({ paseoHome: home } as Parameters<typeof daemonClient>[0], {}, 1500).then(
    (c) => c.close(),
    () => undefined,
  );
}

test("with an owner socket in paseo.pid the client says hello there, not on the shared socket a password guards", async () => {
  const home = join(root, "owner");
  const shared = fakeDaemon(join(root, "shared.sock"));
  const owner = fakeDaemon(join(root, "owner.sock"));
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "local-credential"), "tok-old\n");
  await helloAt({ listen: join(root, "shared.sock"), ownerEndpoint: join(root, "owner.sock") }, home);
  await Promise.all([shared.server.stop(true), owner.server.stop(true)]);
  expect(owner.hellos.length).toBeGreaterThan(0);
  expect(shared.hellos).toEqual([]);
  expect(JSON.stringify(owner.hellos[0])).not.toContain("localCredential");
}, 20_000);

test("with no owner socket (a Paseo before 0.22) the client says hello on the socket the daemon listens on, with the home's token", async () => {
  const home = join(root, "plain");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "local-credential"), "tok-old\n");
  const shared = fakeDaemon(join(root, "plain.sock"));
  await helloAt({ listen: join(root, "plain.sock") }, home);
  await shared.server.stop(true);
  expect(shared.hellos[0]).toMatchObject({ auth: { kind: "localCredential", token: "tok-old" } });
}, 20_000);

test("PASEO_HOST naming another socket gets no token of this home, even when the home has one", async () => {
  const home = join(root, "elsewhere");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "local-credential"), "tok-old\n");
  writeFileSync(join(home, "paseo.pid"), JSON.stringify({ pid: process.pid, listen: join(root, "home-own.sock") }));
  const other = fakeDaemon(join(root, "other.sock"));
  await daemonClient({ paseoHome: home } as Parameters<typeof daemonClient>[0], { PASEO_HOST: join(root, "other.sock") }, 1500).then(
    (c) => c.close(),
    () => undefined,
  );
  await other.server.stop(true);
  expect(other.hellos.length).toBeGreaterThan(0);
  expect(other.hellos[0]).not.toHaveProperty("auth");
}, 20_000);

test("homeReach, as the probes use it: the owner socket and no token; else the socket the daemon listens on and the home's token", async () => {
  const a = join(root, "reach-owner"), b = join(root, "reach-old");
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  for (const h of [a, b]) writeFileSync(join(h, "local-credential"), "tok-old\n");
  writeFileSync(join(a, "paseo.pid"), JSON.stringify({ pid: 1, listen: "/x/shared.sock", ownerEndpoint: "/x/owner.sock" }));
  writeFileSync(join(b, "paseo.pid"), JSON.stringify({ pid: 1, listen: "/x/old.sock" }));
  expect(homeReach(a)).toEqual({ where: "/x/owner.sock", legacy: "" });
  expect(homeReach(b)).toEqual({ where: "/x/old.sock", legacy: "tok-old" });
});

test("homeReach sends the home's token to its own daemon however PASEO_HOST spells it, and to no other", async () => {
  const h = join(root, "spell");
  mkdirSync(h, { recursive: true });
  writeFileSync(join(h, "local-credential"), "tok-old\n");
  writeFileSync(join(h, "paseo.pid"), JSON.stringify({ pid: 1, listen: "tcp://127.0.0.1:6767" }));
  expect(homeReach(h, "127.0.0.1:6767").legacy).toBe("tok-old");
  expect(homeReach(h, "127.0.0.1:6868").legacy).toBe("");
  writeFileSync(join(h, "paseo.pid"), JSON.stringify({ pid: 1, listen: "unix:///x/old.sock" }));
  expect(homeReach(h, "/x/old.sock").legacy).toBe("tok-old");
  expect(homeReach(h, "/x/other.sock").legacy).toBe("");
});

test("with no owner socket and no token file the client says hello with no token", async () => {
  const home = join(root, "bare");
  const shared = fakeDaemon(join(root, "bare.sock"));
  await helloAt({ listen: join(root, "bare.sock") }, home);
  await shared.server.stop(true);
  expect(shared.hellos[0]).not.toHaveProperty("auth");
}, 20_000);
