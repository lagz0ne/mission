import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cloudflareFile } from "@repo/shared/cloudflare.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, transport } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { env, verified } from "@/gate.server";
import { cloudRequest } from "@/paseo/cloudflare-check.server";
import type { CloudAsk } from "@/paseo/cloudflare-contract";
import { cloudflare } from "@/paseo/cloudflare.server";
import { daemonEnv } from "@/paseo/own.server";

const north = "a".repeat(32);
const south = "b".repeat(32);
const fake = () => "invented-" + crypto.randomUUID();

const add = (token: string, name = "Publishing") =>
  ({ action: "save", name, token, owned: false, accountId: "" }) as const;

async function setup(existing?: string) {
  const dir = existing ?? (await mkdtemp(join(tmpdir(), "mission-cloud-")));
  const file = join(dir, "cloudflare", "keys.json");

  const events: unknown[] = [];

  const calls: string[] = [];
  const api = {
    fail: "",
    expires: undefined as string | null | undefined,
    zones: "both",
    tunnels: true,
    send: async (url: string, init: RequestInit) => {
      const path = new URL(url);
      expect(path.origin).toBe("https://api.cloudflare.com");
      expect(init.method).toBe("GET");
      expect(init.redirect).toBe("error");

      const auth = new Headers(init.headers).get("authorization") ?? "";
      expect(auth.startsWith("Bearer invented-")).toBe(true);
      calls.push(path.pathname + path.search);

      const ok = (result: unknown, pages = 1) =>
        Response.json({ success: true, result, result_info: { total_pages: pages } });
      const denied = () =>
        Response.json({ success: false, errors: [{ message: auth }] }, { status: 403 });
      const verify = () => {
        if (api.fail === "timeout") throw Error(auth);
        if (api.fail === "bad-date") return ok({ status: "active", expires_on: "unknown" });
        if (api.fail === "limited") return new Response(auth, { status: 429 });
        if (api.fail === "denied") return denied();
        if (api.fail === "invalid") {
          return Response.json(
            { success: false, errors: [{ code: 1000, message: "Invalid API Token" }] },
            { status: 400 },
          );
        }

        return ok({ status: api.fail || "active", expires_on: api.expires, extra: auth });
      };
      const second = () => {
        if (api.zones === "short") return ok([], 2);
        if (api.zones === "fewer") {
          return ok([{ name: "other.example", account: { id: north, name: "North" } }], 1);
        }
        if (["failed", "partial"].includes(api.zones)) return new Response(null, { status: 503 });
        return ok([{ name: "south.example", account: { id: south, name: "South" } }], 2);
      };
      const domains = () => {
        if (api.zones === "denied") return denied();
        if (api.zones === "empty") return ok([]);
        if (api.zones === "echo") {
          return ok([{ name: "example.org", account: { name: auth, id: north } }]);
        }

        if (api.zones === "partial") {
          return ok(
            [
              { name: "more.example", account: { id: north, name: "North" } },
              { name: "new.example", account: { id: "c".repeat(32), name: "New" } },
            ],
            2,
          );
        }
        const result = [{ name: "north.example", account: { id: north, name: "North" } }];
        if (api.zones === "unknown") return Response.json({ success: true, result });
        if (api.zones === "missing") {
          return Response.json({
            success: true,
            result,
            result_info: { total_pages: 1, total_count: 2 },
          });
        }
        return ok(result, ["both", "short", "fewer", "failed"].includes(api.zones) ? 2 : 1);
      };
      if (path.pathname.endsWith("/verify")) return verify();
      if (path.pathname.endsWith("/cfd_tunnel")) return api.tunnels ? ok([]) : denied();
      if (path.pathname !== "/client/v4/zones") throw Error("Unexpected path");
      return path.searchParams.get("page") === "2" ? second() : domains();
    },
  };
  const origin = "https://mission.test";
  const admitted = new WeakSet<Request>();
  const scope = await createScope({
    tags: [
      daemonEnv({ APP_STATE_DIR: dir }),
      env({ NODE_ENV: "production", APP_GATE: "off", PUBLIC_ORIGIN: origin }),
      verified(admitted),
      cloudRequest(api.send),
    ],
    observe: { export: (span) => events.push(span), log: (entry) => events.push(entry) },
    capsules: [exits({ file: process.env.TINKER_EXITS })],
  }).ready;
  const run = async (input: CloudAsk, from = origin) => {
    const request = new Request(origin, { headers: { origin: from } });
    admitted.add(request);
    const reply = await scope.run(cloudflare, {
      input,
      tags: [transport.request(request)],
    });
    events.push(reply);
    return reply;
  };
  return {
    dir,
    file,
    api,
    calls,
    run,
    events,
    close: async () => {
      await scope.close();
      if (!existing) await rm(dir, { recursive: true, force: true });
    },
  };
}

test("one private copy only, even when a response or failure echoes the paste", async () => {
  const s = await setup();
  const token = fake();
  try {
    const saved = await s.run(add(token));
    expect(saved.error).toBe("");
    const key = saved.keys[0];
    if (!key) throw Error("Missing key");

    expect(key.accounts.map((a) => a.domains)).toEqual([["north.example"], ["south.example"]]);
    expect(key.id).toMatch(/^[a-f0-9-]{36}$/);
    expect((await stat(s.file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(s.dir, "cloudflare"))).mode & 0o777).toBe(0o700);

    const disk = cloudflareFile.parse(JSON.parse(await readFile(s.file, "utf8")));
    expect(disk.version).toBe(1);
    expect(disk.keys[0]?.token === token).toBe(true);
    expect((await s.run(add(token, "Second"))).error).toContain("Publishing");
    expect((await s.run(add(fake(), token))).error).toBeTruthy();

    s.api.zones = "echo";
    await s.run({ action: "check", id: key.id });
    s.api.fail = "timeout";
    await s.run({ action: "check", id: key.id });
    await s.run({ action: "list" });

    for (const path of await readdir(s.dir, { recursive: true })) {
      const name = join(s.dir, path);
      if (name !== s.file && (await stat(name)).isFile()) {
        s.events.push(await readFile(name, "utf8"));
      }
    }
    expect(await readdir(join(s.dir, "cloudflare"))).toEqual(["keys.json"]);
    expect(JSON.stringify(s.events).includes(token)).toBe(false);
  } finally {
    await s.close();
  }
});

test("a token with a control character is refused before verification or replacement", async () => {
  const s = await setup();
  try {
    const saved = await s.run(add(fake()));
    const id = saved.keys[0]?.id;
    const before = await readFile(s.file, "utf8");
    s.calls.length = 0;

    for (const control of ["\0", "\x1f", "\x7f", "\u0085", "\n"]) {
      const answer = await s.run({ ...add(fake() + control), id });
      expect(answer.error).toBe("Paste a scoped API token.");
    }
    expect(s.calls).toEqual([]);
    expect((await readFile(s.file, "utf8")) === before).toBe(true);
  } finally {
    await s.close();
  }
});

test("the private file schema rejects controls in a saved token", async () => {
  const s = await setup();
  try {
    await s.run(add(fake()));
    const book = cloudflareFile.parse(JSON.parse(await readFile(s.file, "utf8")));
    for (const key of book.keys) key.token += "\0suffix";
    expect(cloudflareFile.safeParse(book).success).toBe(false);
  } finally {
    await s.close();
  }
});

test("choices are explicit per project, key and account, and never follow changed access", async () => {
  const s = await setup();
  const original = fake();
  try {
    const first = (await s.run(add(original))).keys[0];
    if (!first) throw Error("Missing key");
    const id = first.id;
    const two = await s.run(add(fake(), "Store"));
    expect(two.keys).toHaveLength(2);

    const pick = {
      action: "pick",
      project: "journal",
      pick: { keyId: id, accountId: south },
    } as const;
    expect((await s.run(pick)).projects.journal).toEqual(pick.pick);
    expect((await s.run({ ...pick, project: "/tmp/project" })).error).toBeTruthy();
    expect(
      (await s.run({ ...pick, pick: { keyId: id, accountId: "c".repeat(32) } })).error,
    ).toBeTruthy();

    const previous = await readFile(s.file, "utf8");
    s.api.fail = "disabled";
    expect((await s.run({ ...add(fake()), id })).error).toBeTruthy();
    expect((await readFile(s.file, "utf8")) === previous).toBe(true);

    const before = cloudflareFile.parse(JSON.parse(previous));
    expect(before.keys[0]?.token === original).toBe(true);
    expect(before.projects.journal).toEqual(pick.pick);
    s.api.fail = "";

    s.api.zones = "one";
    const replaced = await s.run({ ...add(fake()), id });
    expect(replaced.keys[0]?.id).toBe(id);
    expect(replaced.projects).toEqual({});
    expect((await s.run(pick)).error).toBeTruthy();

    const choose = { ...pick, pick: { keyId: id, accountId: north } };
    expect((await s.run(choose)).error).toBe("");
    expect((await s.run({ ...pick, pick: null })).projects).toEqual({});
    await s.run(choose);

    const removed = await s.run({ action: "remove", id, projects: ["journal"] });
    expect(removed.projects).toEqual({});
    expect(removed.keys.map((k) => k.name)).toEqual(["Store"]);
    expect((await readFile(s.file, "utf8")).includes(original)).toBe(false);
  } finally {
    await s.close();
  }
});

test("cached checks are shared, manual checks bypass them and only proven invalidity asks for a new key", async () => {
  const s = await setup();
  try {
    const saved = await s.run(add(fake()));
    const key = saved.keys[0];
    if (!key) throw Error("Missing key");
    const check = { action: "check", id: key.id } as const;

    await Promise.all([s.run({ action: "list" }), s.run({ action: "list" })]);
    expect(s.calls).toHaveLength(3);
    for (const fail of ["limited", "timeout", "denied", "bad-date"]) {
      s.api.fail = fail;
      const stale = (await s.run(check)).keys[0];
      expect(stale).toMatchObject({ accounts: key.accounts, checked: key.checked, works: true });
      expect(stale?.issue).toBeTruthy();
    }

    for (const fail of ["expired", "disabled", "invalid"]) {
      s.api.fail = fail;
      expect((await s.run(check)).keys[0]?.works).toBe(false);
    }
    expect(s.calls).toHaveLength(10);
    expect((await s.run({ action: "list" }, "http://mission.test")).error).toBeTruthy();
  } finally {
    await s.close();
  }
});

test("account tokens use their verifier, tunnel-only access needs a successful read", async () => {
  const s = await setup();
  try {
    s.api.zones = "denied";
    const save = { ...add(fake()), owned: true, accountId: north };
    const key = (await s.run(save)).keys[0];
    expect(s.calls[0]).toContain("/accounts/" + north + "/tokens/verify");

    expect(s.calls.at(-1)).toContain("/accounts/" + north + "/cfd_tunnel");
    expect(key?.accounts[0]?.id).toBe(north);
    expect(key?.issue).toContain("Can’t list domains");

    s.api.zones = "empty";
    s.api.tunnels = false;
    const other = await s.run({ ...add(fake(), "Other"), accountId: south });
    expect(other.keys[1]?.issue).toContain("Can’t read tunnels");
    expect(other.keys[1]?.accounts).toEqual([]);

    const none = await s.run(add(fake(), "Empty"));
    expect(none.keys[2]?.issue).toBe("No domains visible");
    expect(none.keys[2]?.works).toBe(true);
  } finally {
    await s.close();
  }
});

test("two tabs share an overdue check after restart, including a timed-out attempt", async () => {
  const a = await setup();
  try {
    const token = fake();
    const replies = await Promise.all([a.run(add(token)), a.run(add(token, "Other"))]);
    expect(replies.filter((r) => !r.error)).toHaveLength(1);
    const key = replies[0]?.keys[0];
    if (!key) throw Error("Missing key");

    const pick = { keyId: key.id, accountId: south };
    const chosen = await a.run({ action: "pick", project: "journal", pick });
    expect(chosen.projects.journal).toEqual(pick);
    expect((await a.run({ action: "remove", id: key.id, projects: [] })).error).toContain(
      "changed",
    );

    const store = cloudflareFile.parse(JSON.parse(await readFile(a.file, "utf8")));
    for (const row of store.keys) row.attempt -= 600001;
    await writeFile(a.file, JSON.stringify(store));
    const b = await setup(a.dir);
    try {
      b.api.fail = "timeout";
      const answers = await Promise.all([b.run({ action: "list" }), b.run({ action: "list" })]);
      expect(b.calls).toHaveLength(1);
      expect(answers[1]?.projects.journal).toEqual(pick);
      expect(answers[1]?.keys[0]?.checked).toBe(key.checked);

      b.api.fail = "";
      b.api.zones = "one";
      expect((await b.run({ action: "check", id: key.id })).projects).toEqual({});
    } finally {
      await b.close();
    }
  } finally {
    await a.close();
  }
});

test("an unknown version stays untouched, a malformed account ID never reaches the network", async () => {
  const s = await setup();
  try {
    const bad = await s.run({ ...add(fake()), accountId: "../other", owned: true });
    expect(bad.error).toContain("account ID");
    expect(s.calls).toEqual([]);
    expect((await s.run(add(fake()))).error).toBe("");

    const future = JSON.stringify({ version: 2 });
    await writeFile(s.file, future);
    expect((await s.run(add(fake(), "Another"))).error).toBeTruthy();
    expect(await readFile(s.file, "utf8")).toBe(future);
  } finally {
    await s.close();
  }
});

for (const zones of ["both", "one"]) {
  test(
    "replacing a key keeps each visible account and reports only lost choices with " +
      zones +
      " visible",
    async () => {
      const s = await setup();
      try {
        const key = (await s.run(add(fake()))).keys[0];
        if (!key) throw Error("Missing key");
        const journal = { keyId: key.id, accountId: north };
        const shop = { keyId: key.id, accountId: south };

        await s.run({ action: "pick", project: "journal", pick: journal });
        await s.run({ action: "pick", project: "shop", pick: shop });
        s.api.zones = zones;
        const saved = await s.run({ ...add(fake()), id: key.id });
        expect(saved.error).toBe("");

        const expected = zones === "both" ? { journal, shop } : { journal };
        expect.soft(saved.projects).toEqual(expected);
        expect.soft(saved.keys[0]?.lostProjects ?? []).toEqual(zones === "both" ? [] : ["shop"]);
        const read = await s.run({ action: "list" });
        expect(read.keys[0]?.lostProjects).toBeUndefined();
        expect(read.projects).toEqual(expected);
      } finally {
        await s.close();
      }
    },
  );
}

for (const action of ["check", "replace"]) {
  const expected = action === "check" ? "" : "Choose an available account.";
  test.each(["denied", "short", "fewer", "unknown", "missing", "failed"])(
    action + " keeps a choice when the account list is incomplete (%s)",
    async (zones) => {
      const s = await setup();
      try {
        const key = (await s.run(add(fake()))).keys[0];
        if (!key) throw Error("Missing key");
        const pick = { keyId: key.id, accountId: south };
        const choose = { action: "pick", project: "shop", pick } as const;
        const check = { action: "check", id: key.id } as const;
        expect((await s.run(choose)).error).toBe("");

        s.api.zones = zones;
        const next = { ...add(fake()), id: key.id };
        const reply = await s.run(action === "check" ? check : next);
        expect(reply.error).toBe("");
        expect(reply.projects.shop, zones).toEqual(pick);
        expect(reply.keys[0]?.lostProjects).toBeUndefined();
        expect(reply.keys[0]?.issue).toBeTruthy();
        const chosen = await s.run(choose);
        expect(chosen.error).toBe(expected);
        const disk = cloudflareFile.parse(JSON.parse(await readFile(s.file, "utf8")));
        expect(disk.projects.shop).toEqual(pick);
        if (action === "replace") expect(disk.keys[0]?.token === next.token).toBe(true);

        s.api.zones = "both";
        const restored = await s.run(check);
        expect(restored.projects.shop).toEqual(pick);
        expect(restored.keys[0]?.accounts.some((a) => a.id === south)).toBe(true);
        s.api.zones = "empty";
        expect((await s.run(check)).projects).toEqual({});
      } finally {
        await s.close();
      }
    },
  );
}

test("key names use single spaces both on disk and when detecting duplicates", async () => {
  const s = await setup();
  try {
    const first = await s.run(add(fake(), "  News   desk  "));
    expect.soft(first.keys[0]?.name).toBe("News desk");
    const before = s.calls.length;
    expect.soft((await s.run(add(fake(), "News  desk"))).error).toBe("Choose another name.");
    expect.soft(s.calls).toHaveLength(before);

    const disk = cloudflareFile.parse(JSON.parse(await readFile(s.file, "utf8")));
    expect(disk.keys.map((key) => key.name)).toEqual(["News desk"]);
  } finally {
    await s.close();
  }
});

test("a failed second page adds what it saw until a complete check replaces the list", async () => {
  const s = await setup();
  try {
    const key = (await s.run(add(fake()))).keys[0];
    if (!key) throw Error("Missing key");
    const check = { action: "check", id: key.id } as const;
    s.api.zones = "partial";
    for (let i = 0; i < 2; i++) {
      const row = (await s.run(check)).keys[0];
      expect(row?.issue).toContain("Couldn’t");
      expect(row?.accounts.map((a) => [a.name, ...a.domains])).toEqual([
        ["North", "north.example", "more.example"],
        ["South", "south.example"],
        ["New", "new.example"],
      ]);
    }

    s.api.zones = "one";
    const again = (await s.run(check)).keys[0];
    expect(again?.issue).toBe("");
    expect(again?.accounts).toEqual(key.accounts.slice(0, 1));
  } finally {
    await s.close();
  }
});

test("the verification date survives a missed check, clears on replacement and can end", async () => {
  const s = await setup();
  try {
    const token = fake();
    s.api.expires = "2099-01-14T01:30:00+02:00";
    const expires = Date.parse(s.api.expires);
    const key = (await s.run(add(token))).keys[0]!;
    expect(key.expires).toBe(expires);
    expect(s.calls).toHaveLength(3);
    expect(cloudflareFile.parse(JSON.parse(await readFile(s.file, "utf8"))).keys[0]?.expires).toBe(
      expires,
    );

    const check = () => s.run({ action: "check", id: key.id });
    s.api.fail = "timeout";
    expect((await check()).keys[0]?.expires).toBe(expires);

    s.api.fail = "";
    s.api.expires = null;
    expect((await s.run({ ...add(fake()), id: key.id })).keys[0]?.expires).toBeUndefined();

    s.api.fail = "expired";
    s.api.expires = "2020-01-14T00:00:00Z";
    expect((await check()).keys[0]).toMatchObject({
      works: false,
      expires: Date.parse(s.api.expires),
    });
    expect(JSON.stringify(s.events)).not.toContain(token);
  } finally {
    await s.close();
  }
});
