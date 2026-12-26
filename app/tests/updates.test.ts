import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { link, paseoServer } from "@/paseo/bridge.server";
import { updateFetch } from "@/paseo/update-read.server";
import { updates } from "@/paseo/updates";
import { checkUpdates, updateWorker } from "@/paseo/updates.server";

import { fakeLink } from "./browser/paseo-side";

const day = 86_400_000;

async function world() {
  const root = mkdtempSync(tmpdir() + "/updates-");
  const dir = root + "/packages/node_modules/@getpaseo/server";
  mkdirSync(dir, { recursive: true });
  const install = (version: string) =>
    writeFileSync(dir + "/package.json", JSON.stringify({ name: "@getpaseo/server", version }));
  install("0.22.4");
  const versions = { running: "0.22.3", harness: "1.2.3", status: "installed" };

  const clock = makeTestClock({ now: Date.UTC(2026, 11, 25) });
  const calls: string[] = [];
  const failures = new Set<string>();
  const host = (serverId: string, status = "online", enabled = true) => ({
    serverId,
    label: serverId.toUpperCase(),
    status,
    enabled,
  });

  const hosts = [
    host("away"),
    host("wrong"),
    host("old"),
    host("down", "offline"),
    host("off", "online", false),
    host("here"),
  ];

  const send = async (url: string, signal: AbortSignal) => {
    calls.push(url);
    if (failures.has("npm")) throw Error("private diagnostics");
    expect(signal).toBeDefined();
    return { version: url.includes("client") ? "0.20.2" : "0.22.5" };
  };

  const directory = (method: string, at: string) => {
    if (method === "listHosts") return { self: host("here"), hosts };
    if (method === "getLastServerInfoMessage") {
      return {
        serverId: at === "wrong" ? "another" : at,
        version: failures.has("version") ? null : versions.running,
        features: { providerInstallation: at !== "old" },
      };
    }
    if (method === "getDaemonConfig") {
      return {
        config: {
          providers: {
            alias: { extends: "claude" },
            custom: { extends: "acp" },
            off: { enabled: false },
          },
        },
      };
    }

    const ids = at === "here" ? ["claude", "alias", "codex", "custom", "off"] : ["codex"];
    if (method === "getProvidersSnapshot") {
      return { entries: ids.map((provider) => ({ provider, enabled: true, status: "ready" })) };
    }
    return null;
  };

  const updateOf = (provider: string) => {
    if (failures.has("no number")) return { status: "available" };
    if (failures.has("error")) return { status: "error", message: "private diagnostics" };
    return provider === "claude"
      ? { status: "available", versions: ["2.1.360"] }
      : provider === "custom"
        ? { status: "unknown" }
        : { status: "current" };
  };

  const release = (method: string, provider: string) => {
    if (method === "inspectProviderInstallation") {
      return {
        provider,
        installation: { inspection: { status: versions.status, version: versions.harness } },
        error: null,
      };
    }

    if (method !== "checkProviderUpdates") throw Error(method);
    if (failures.has("hang") && provider === "claude") return new Promise(() => {});
    const updateCheck = updateOf(provider);
    return { provider, updateCheck, error: null };
  };

  const call = async (method: string, args: readonly unknown[] = [], at = "here") => {
    const provider = String(args[0]);
    const key = at + " " + method;
    calls.push(key + (method.endsWith("Updates") ? " " + provider : ""));
    if (failures.has(key)) throw Error("private diagnostics");
    return directory(method, at) ?? release(method, provider);
  };

  const open = () =>
    createScope({
      clock,
      capsules: [
        exits({ file: process.env.TINKER_EXITS }),
        paseoServer({
          url: "ws://test/ws",
          env: {
            NODE_ENV: "production",
            APP_STATE_DIR: root,
            HOME: root,
            MISSION_DAEMON: "own",
            MISSION_DAEMON_SERVER: "~/packages",
          },
        }),
        updateWorker(),
      ],
      presets: [
        preset(link, async () => fakeLink([], false, { call }).link),
        preset(updateFetch, () => send),
      ],
    }).ready;

  let scope = await open();
  const read = () => scope.resolve(updates);
  const check = () => scope.run(checkUpdates, { input: {} });
  const done = async () => {
    await expect.poll(() => read().attempt > 0 && !read().checking).toBe(true);
  };

  return {
    calls,
    install,
    versions,
    failures,
    clock,
    read,
    check,
    done,
    restart: async () => {
      await scope.close();
      scope = await open();
    },
    close: async () => {
      await scope.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("one delayed daily pass survives restart and checks only enabled, identified, capable servers and harnesses", async () => {
  const w = await world();
  try {
    w.clock.advance(120000);
    expect(w.calls).toEqual([]);
    w.clock.advance(180000);
    await w.done();
    expect(w.calls.filter((c) => c.startsWith("https://"))).toHaveLength(2);
    expect(w.calls.filter((c) => c.includes("checkProviderUpdates"))).toEqual([
      "here checkProviderUpdates claude",
      "here checkProviderUpdates codex",
      "here checkProviderUpdates custom",
      "away checkProviderUpdates codex",
    ]);

    expect(w.calls.filter((c) => /^(wrong|old|down|off) /.test(c))).toEqual([
      "wrong getLastServerInfoMessage",
      "old getLastServerInfoMessage",
    ]);

    const [home, away, wrong, old, down] = w.read().places;
    if (!home || !away || !wrong || !old) throw Error("Missing server");
    expect(home.items).toMatchObject([
      { name: "Paseo server", installed: "0.22.4", running: "0.22.3", out: "0.22.5" },
      { name: "Paseo client", installed: expect.any(String) },
      { name: "Claude Code", installed: "1.2.3", out: "2.1.360" },
      { name: "Codex", installed: "1.2.3" },
      { name: "custom" },
    ]);

    expect(home.items[1]?.out).toBeFalsy();
    expect(home.items[4]?.checked).toBeFalsy();
    expect(away.items).toHaveLength(2);
    expect(away.items[0]?.installed).toBeFalsy();
    expect(wrong.items).toEqual([]);
    expect(wrong.error).toBeTruthy();
    expect(old.items).toHaveLength(1);
    expect(down).toMatchObject({ error: "Offline" });

    expect(JSON.stringify(w.read())).not.toMatch(/restart/i);

    const first = w.read();

    w.calls.length = 0;

    await w.restart();
    await expect.poll(w.read).toEqual(first);

    w.clock.advance(day - 1000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.calls).toEqual([]);
    w.clock.advance(301000);
    await expect.poll(() => w.read().attempt).toBeGreaterThan(first.attempt);
    await w.done();
  } finally {
    await w.close();
  }
});

test("Check now joins a busy pass, preserves last success through failures and clears errors on recovery", async () => {
  const w = await world();
  try {
    expect(await w.check()).toBe(true);
    await w.done();

    const first = w.read().attempt;
    w.failures.add("hang");
    w.failures.add("npm");
    w.failures.add("away getProvidersSnapshot");
    w.clock.advance(1000);

    w.calls.length = 0;
    expect(await w.check()).toBe(true);
    await expect.poll(() => w.calls).toContain("here checkProviderUpdates claude");
    expect(w.read().checking).toBe(true);
    expect(await w.check()).toBe(false);

    w.clock.advance(61000);
    await w.done();

    const [home, away] = w.read().places;
    if (!home || !away) throw Error("Missing server");
    expect(w.calls.filter((c) => c.includes("https://"))).toHaveLength(2);
    expect(home.items[0]).toMatchObject({
      out: "0.22.5",
      checked: first,
      error: expect.any(String),
    });
    expect(home.items[2]).toMatchObject({
      out: "2.1.360",
      checked: first,
      error: expect.any(String),
    });

    expect(home.items[3]?.checked).toBeGreaterThan(first);
    expect(away.error).toBeTruthy();
    expect(away.items[1]?.checked).toBe(first);

    expect(JSON.stringify(w.read())).not.toContain("private diagnostics");

    w.failures.clear();
    expect(await w.check()).toBe(true);
    await w.done();
    expect(w.read().places[0]?.items[2]?.error).toBeFalsy();
    expect(w.read().places[1]?.error).toBeFalsy();
  } finally {
    await w.close();
  }
});

test("a slow provider leaves completed checks visible and failure to list servers keeps the last results", async () => {
  const w = await world();
  try {
    w.failures.add("hang");
    expect(await w.check()).toBe(true);
    await expect.poll(() => w.calls).toContain("here checkProviderUpdates claude");
    expect(w.read().places[0]?.items[0]?.out).toBe("0.22.5");
    w.clock.advance(61000);
    await w.done();

    const first = w.read();
    w.failures.clear();
    w.failures.add("here listHosts");
    expect(await w.check()).toBe(true);
    await w.done();
    expect(w.read().places.slice(1)).toEqual(first.places.slice(1));
    expect(w.read().places[0]?.items[2]?.out).toBe("2.1.360");
    expect(w.read().error).toBe("Couldn’t list linked servers");
  } finally {
    await w.close();
  }
});

test("a missing server version does not hide supported providers and a release needs no invented number", async () => {
  const w = await world();
  try {
    w.failures.add("version");
    w.failures.add("no number");
    expect(await w.check()).toBe(true);
    await w.done();
    expect(w.read().places[1]?.items).toMatchObject([{ name: "Codex", out: "New version" }]);

    w.failures.clear();
    w.failures.add("error");
    expect(await w.check()).toBe(true);
    await w.done();
    expect(w.read().places[1]?.items[1]).toMatchObject({
      out: "New version",
      error: "Check failed",
    });
    expect(JSON.stringify(w.read())).not.toContain("private diagnostics");
  } finally {
    await w.close();
  }
});

test("a restart mid-check preserves its attempt and does not run another automatic pass", async () => {
  const w = await world();
  try {
    w.failures.add("hang");
    expect(await w.check()).toBe(true);
    await expect.poll(() => w.calls).toContain("here checkProviderUpdates claude");
    const attempt = w.read().attempt;
    await w.restart();

    expect(w.read()).toMatchObject({ attempt, checking: false, error: "Check interrupted" });
    w.clock.advance(300000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(w.calls.filter((c) => c.startsWith("https://"))).toHaveLength(2);
  } finally {
    await w.close();
  }
});

test("a new inspection replaces absence and an older release even when the lookup fails", async () => {
  const w = await world();
  const claude = () => w.read().places[0]?.items.find((i) => i.name === "Claude Code");
  const check = async () => {
    w.clock.advance(1000);
    expect(await w.check()).toBe(true);
    await w.done();
  };
  try {
    w.versions.status = "not_installed";
    await check();
    expect(claude()?.absent).toBe(true);
    w.versions.status = "installed";
    w.failures.add("error");
    await check();
    expect.soft(claude()).toMatchObject({ installed: "1.2.3", error: "Check failed" });
    expect.soft(claude()?.absent).toBeUndefined();

    w.failures.clear();
    await check();
    const checked = claude()?.checked;
    expect(claude()?.out).toBe("2.1.360");
    w.failures.add("here inspectProviderInstallation");
    await check();
    expect(claude()).toMatchObject({
      installed: "1.2.3",
      out: "2.1.360",
      checked,
      error: "Check failed",
    });

    w.failures.clear();
    w.failures.add("here checkProviderUpdates");
    w.versions.harness = "2.1.361";
    await check();
    expect(claude()).toMatchObject({ installed: "2.1.361", error: "Check failed" });
    expect.soft(claude()?.out).toBeUndefined();
    expect.soft(claude()?.checked).toBeUndefined();
  } finally {
    await w.close();
  }
});

test("an npm failure retains results only for the same local or linked Paseo version", async () => {
  const w = await world();
  try {
    expect(await w.check()).toBe(true);
    await w.done();
    const first = w.read().attempt;
    const servers = () =>
      w
        .read()
        .places.slice(0, 2)
        .map((p) => p.items[0]);
    for (const row of servers()) expect(row).toMatchObject({ out: "0.22.5", checked: first });

    w.install("0.22.6");
    w.versions.running = "0.22.7";
    w.failures.add("npm");
    w.clock.advance(1000);
    expect(await w.check()).toBe(true);
    await w.done();

    expect(servers()[0]).toMatchObject({ installed: "0.22.6", running: "0.22.7" });
    expect(servers()[1]).toMatchObject({ running: "0.22.7" });
    for (const row of servers()) {
      expect(row).toMatchObject({ error: "Check failed" });
      expect.soft(row?.out).toBeUndefined();
      expect.soft(row?.checked).toBeUndefined();
    }
    expect(w.read().places[0]?.items[1]?.checked).toBe(first);
  } finally {
    await w.close();
  }
});
