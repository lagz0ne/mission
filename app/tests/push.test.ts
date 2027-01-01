import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { afterAll, expect, test } from "vite-plus/test";

import { missions, type Mission } from "@/board/contract";
import { type Agent, agents } from "@/paseo/contract";
import { farLeads } from "@/paseo/far";
import { push } from "@/push";
import { pushServer, seen } from "@/push/push.server";

// Push on the server, against a push service on this machine: it takes each request and answers 201, or 410 for a
// device it no longer knows (`/gone`).

const posts: { path: string; headers: Headers; body: Uint8Array }[] = [];

const service = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const path = new URL(request.url).pathname;
    posts.push({
      path,
      headers: request.headers,
      body: new Uint8Array(await request.arrayBuffer()),
    });
    return new Response(null, { status: path === "/gone" ? 410 : 201 });
  },
});

afterAll(() => service.stop());

/** A device as a browser's push manager makes one: its endpoint, its P-256 public key and its auth secret. */
const device = (path: string) => ({
  endpoint: `http://127.0.0.1:${service.port}${path}`,
  keys: {
    p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  },
});

/** The VAPID header of a request: whether the server's key signed its token, and the token's claims. */
async function vapidOf(headers: Headers, key: string) {
  const auth = headers.get("authorization") ?? "";
  const at = auth.indexOf(", k=");
  if (!auth.startsWith("vapid t=") || auth.slice(at + ", k=".length) !== key) {
    throw new Error("not this server's VAPID header: " + auth);
  }

  const token = auth.slice("vapid t=".length, at);
  const dot = token.lastIndexOf(".");
  const signer = await crypto.subtle.importKey(
    "raw",
    Buffer.from(key, "base64url"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const signed = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    signer,
    Buffer.from(token.slice(dot + 1), "base64url"),
    new TextEncoder().encode(token.slice(0, dot)),
  );
  const claims = token.slice(token.indexOf(".") + 1, dot);
  return { signed, claims: JSON.parse(Buffer.from(claims, "base64url").toString()) };
}

/** A built server's push, its files in `dir`, and a tab joined to it. */
async function server(env: Record<string, string>) {
  const pushed = pushServer({ env });
  const live = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      pushed,
      push.api({
        implement: {
          "push.key": pushed.key,
          "push.subscribe": pushed.subscribe,
          "push.unsubscribe": pushed.unsubscribe,
          "push.test": pushed.test,
        },
      }),
      memory.server({ services: [push.api] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [memory.client({ peer: live }), push.api({ remote: memory.client })],
  }).ready;
  return { live, tab, pushed };
}

test("a server with no push folder sends nothing and says so", async () => {
  const { live, tab, pushed } = await server({});

  expect(await tab.run(push.api["push.key"], { input: {} })).toEqual({ kind: "off" });
  expect(await tab.run(push.api["push.subscribe"], { input: device("/a") })).toEqual({
    kind: "off",
  });
  expect(await tab.run(push.api["push.unsubscribe"], { input: { endpoint: "x" } })).toEqual({
    kind: "off",
  });
  const note = { title: "t", body: "b", url: "/", tag: "x" };
  expect(await live.run(pushed.notify, { input: note })).toEqual({ kind: "off" });
  expect(await tab.run(push.api["push.test"], { input: {} })).toEqual({ kind: "off" });
  await tab.close();
  await live.close();
});

test("the key pair is made once, for this user only; a note reaches each device with VAPID, encrypted; a gone device is dropped", async () => {
  const dir = mkdtempSync(tmpdir() + "/mission-push-");
  const first = await server({ APP_PUSH_DIR: dir, PUBLIC_ORIGIN: "https://mission.test" });
  const key = await first.tab.run(push.api["push.key"], { input: {} });
  if (key.kind !== "on") throw new Error("no key");
  expect(statSync(dir + "/vapid.json").mode & 0o777).toBe(0o600);

  expect(await first.tab.run(push.api["push.subscribe"], { input: device("/a") })).toEqual({
    kind: "kept",
  });
  expect(await first.tab.run(push.api["push.subscribe"], { input: device("/gone") })).toEqual({
    kind: "kept",
  });
  expect(statSync(dir + "/push.json").mode & 0o777).toBe(0o600);
  await first.tab.close();
  await first.live.close();

  // A restart keeps the key and the devices.
  const again = await server({ APP_PUSH_DIR: dir, PUBLIC_ORIGIN: "https://mission.test" });
  expect(await again.tab.run(push.api["push.key"], { input: {} })).toEqual(key);

  posts.length = 0;
  const note = {
    title: "mission/app asks you",
    body: "Which one?",
    url: "/m/mission/app",
    tag: "ask:mission/app",
  };
  expect(await again.live.run(again.pushed.notify, { input: note })).toEqual({
    kind: "sent",
    sent: 1,
    dropped: 1,
  });
  const sent = posts.find((one) => one.path === "/a");
  if (!sent) throw new Error("nothing reached the device");
  expect(sent.headers.get("content-encoding")).toBe("aes128gcm");
  expect(sent.headers.get("urgency")).toBe("high");
  // The body is the note encrypted for the device: not the note itself.
  expect(sent.body.length).toBeGreaterThan(JSON.stringify(note).length);
  expect(new TextDecoder().decode(sent.body)).not.toContain("Which one?");

  // The VAPID header: a token for this push service, signed with the server's key (ES256), and the key itself.
  expect(await vapidOf(sent.headers, key.key)).toEqual({
    signed: true,
    claims: expect.objectContaining({
      aud: `http://127.0.0.1:${service.port}`,
      sub: "https://mission.test",
    }),
  });

  // The device its service no longer knows is gone; the other stays, and leaves when it asks.
  posts.length = 0;
  expect(await again.live.run(again.pushed.notify, { input: note })).toEqual({
    kind: "sent",
    sent: 1,
    dropped: 0,
  });
  const a = device("/a");
  expect(
    await again.tab.run(push.api["push.unsubscribe"], { input: { endpoint: a.endpoint } }),
  ).toEqual({
    kind: "dropped",
  });
  expect(await again.live.run(again.pushed.notify, { input: note })).toEqual({
    kind: "sent",
    sent: 0,
    dropped: 0,
  });
  // A test note from Settings goes the same way: no device left, none sent.
  expect(await again.tab.run(push.api["push.test"], { input: {} })).toEqual({
    kind: "sent",
    sent: 0,
    dropped: 0,
  });
  await again.tab.close();
  await again.live.close();
});

/** A mission with one leg in `state`. */
const mission = (state: "now" | "ask", since: string): Mission => ({
  project: "mission",
  slug: "app",
  legs: [{ leg: "push", state, text: "Which key?", since }],
  state,
  last: since,
  focus: { leg: "push", text: "Which key?", more: 0 },
});

/**
 * The lead of mission/app, in `status`, waiting on `asks` permissions (and on the human in `terminal`). `told`: how many
 * of its turns ended for the human, as the mirrors count them (turn-end.server.ts).
 */
const lead = (
  status: string,
  asks: number,
  terminal: Agent["terminal"] = null,
  told = 0,
): Agent => ({
  id: "a1",
  title: "m: mission/app",
  status,
  provider: "claude",
  project: "mission",
  workspaceId: "w1",
  cwd: "/repo",
  model: null,
  mode: "plan",
  modes: [],
  thinking: null,
  features: [],
  createdAt: "2026-12-12T10:00:00Z",
  updatedAt: "2026-12-12T10:00:00Z",
  attention: false,
  labels: { role: "lead", project: "mission", mission: "app" },
  asks: Array.from({ length: asks }, () => JSON.parse("{}")),
  terminal,
  told,
});

test("a new ask and a lead's ended turn or new permission tell each device; what waited at the start does not", async () => {
  const dir = mkdtempSync(tmpdir() + "/mission-push-");
  const { live, tab } = await server({ APP_PUSH_DIR: dir });
  await tab.run(push.api["push.subscribe"], { input: device("/alerts") });
  const said = () =>
    posts.filter((one) => one.path === "/alerts").map((one) => one.headers.get("content-length"));

  // What waits when the server starts was told before: no note.
  posts.length = 0;
  live.controller(missions).set(mission("ask", new Date(Date.now() - 3_600_000).toISOString()));
  live.controller(agents).set(lead("running", 0));
  await Bun.sleep(50);
  expect(said()).toEqual([]);

  // A new ask: one note.
  live.controller(missions).set(mission("ask", new Date(Date.now() + 1000).toISOString()));
  await expect.poll(() => said().length).toBe(1);

  // The lead's turn ends, then it waits on a permission, then it stops on an error: a note each.
  live.controller(agents).set(lead("idle", 0, null, 1));
  await expect.poll(() => said().length).toBe(2);
  live.controller(agents).set(lead("idle", 1, null, 1));
  await expect.poll(() => said().length).toBe(3);
  live.controller(agents).set(lead("running", 1, null, 1));
  await Bun.sleep(50);
  // the failed turn is counted too: one note all the same
  live.controller(agents).set(lead("error", 1, null, 2));
  await expect.poll(() => said().length).toBe(4);
  await Bun.sleep(50);
  expect(said().length).toBe(4);

  // It waits on the human in a terminal (mission term): a note; the same terminal again, or none, says nothing.
  const term = { id: "t1", workspace: "w1", name: "For you: sudo apt update" };
  live.controller(agents).set(lead("error", 1, term, 2));
  await expect.poll(() => said().length).toBe(5);
  live.controller(agents).set(lead("error", 1, { ...term }, 2));
  live.controller(agents).set(lead("error", 1, null, 1));
  await Bun.sleep(50);
  expect(said().length).toBe(5);
  await tab.close();
  await live.close();
});

test("a lead on a linked host tells the same: its ended turn, a new permission, an error (bugee xr2 item 2)", async () => {
  const dir = mkdtempSync(tmpdir() + "/mission-push-");
  const { live, tab } = await server({ APP_PUSH_DIR: dir });
  await tab.run(push.api["push.subscribe"], { input: device("/far") });
  const said = () => posts.filter((one) => one.path === "/far").length;
  const far = (status: string, asks: number, told = 1) =>
    live.controller(farLeads).set({
      agent: { ...lead(status, asks, null, told), id: "f1" },
      server: "srv_b",
      host: "b",
      stale: false,
    });

  posts.length = 0;
  far("running", 0, 0);
  await Bun.sleep(50);
  expect(said()).toBe(0);

  far("idle", 0);
  await expect.poll(said).toBe(1);
  far("idle", 1);
  await expect.poll(said).toBe(2);
  far("running", 1);
  await Bun.sleep(50);
  far("error", 1);
  await expect.poll(said).toBe(3);
  await tab.close();
  await live.close();
});

test("a lead's wait in a terminal names it as every screen does: the name given, else its two words, never the command", async () => {
  const scope = createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] });
  await scope.ready;
  const notes = scope.resolve(seen);

  const bare = notes.terminal(
    lead("idle", 0, { id: "t1", workspace: "w1", name: "For you: sudo apt update" }),
  );
  expect(bare.map((one) => one.body)).toEqual([
    "The lead waits for you in a terminal: honest-stork",
  ]);
  const given = notes.terminal(
    lead("idle", 0, { id: "t2", workspace: "w1", name: "Approve faster release" }),
  );
  expect(given.map((one) => one.body)).toEqual([
    "The lead waits for you in a terminal: Approve faster release",
  ]);
  // the terminal's owner record names it first, as on every screen
  const owned = notes.terminal(
    lead("idle", 0, { id: "t3", workspace: "w1", name: "For you: sudo true" }),
    "Build",
  );
  expect(owned.map((one) => one.body)).toEqual(["The lead waits for you in a terminal: Build"]);
  await scope.close();
});
