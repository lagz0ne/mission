import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test, vi } from "vite-plus/test";

import { link, paseoServer, type Link } from "@/paseo/bridge.server";
import type { Observed } from "@/paseo/contract";
import { updateFetch } from "@/paseo/update-read.server";
import { updateBook, updates } from "@/paseo/updates";
import { checkUpdates, updateWorker } from "@/paseo/updates.server";

import { fakeLink } from "./browser/paseo-side";

const minute = 60000;
const tested = "2.1.358";
const before = "2.1.354";
const newer = "2.1.359";

async function lab(flag?: string, tool = "claude") {
  const root = mkdtempSync(tmpdir() + "/roll-");
  const clock = makeTestClock({ now: Date.UTC(2026, 11, 26) });
  const calls: string[] = [];
  const problems = new Set<string>();
  const running = new Map<string, string>([
    ["here", tested],
    ["a", before],
    ["b", before],
  ]);

  const host = (serverId: string) => ({
    serverId,
    enabled: true,
    status: "online",
    label: serverId.toUpperCase(),
  });
  const pending = new Map<string, (seen: Observed) => void>();
  const agent = {
    id: "helper",
    provider: tool,
    status: "idle",
    pendingPermissions: [],
    waitingOn: 0,
    activeTurn: null,
  };

  const readAgents = (after: boolean) => {
    const pageInfo = { totalCount: 2, hasMore: !after, nextCursor: after ? null : "next" };
    if (!after) return { entries: [{ agent: { ...agent, id: "first" } }], pageInfo };
    if (problems.has("page")) return { entries: [], pageInfo: { hasMore: true, nextCursor: null } };

    const status = problems.has("busy") ? "running" : "idle";
    const permissions = problems.has("permission") ? [{}] : [];
    return {
      entries: [{ agent: { ...agent, status, pendingPermissions: permissions } }],
      pageInfo,
    };
  };

  const inspect = (at: string) => ({
    provider: tool,
    error: null,
    installation: {
      canUpdate: !problems.has("unsupported"),
      inspection: { status: "installed", version: running.get(at) },
    },
  });
  const lookup = (at: string) => {
    const change = ["busy", "queued", "permission", "wrong route"].find((one) =>
      problems.has("during lookup " + one),
    );
    if (at === "a" && change) problems.add(change);

    if (problems.has("preflight") && at === "a") {
      return {
        provider: tool,
        error: null,
        updateCheck: { status: "available", versions: [newer] },
      };
    }
    const version = problems.has("different") ? newer : tested;
    const available = problems.has("ambiguous") ? [tested, newer] : [version];
    const updateCheck =
      running.get(at) === version
        ? { status: "current" }
        : { status: "available", versions: available };
    return { provider: tool, updateCheck, error: null };
  };

  const update = (at: string) => {
    if (problems.has("refused")) return { provider: tool, update: null, error: "private details" };
    if (!problems.has("unchanged")) running.set(at, problems.has("race") ? newer : tested);
    return {
      provider: tool,
      error: null,
      update: { operation: { id: "step", status: "running" } },
    };
  };

  const reads: Record<string, (at: string, args: readonly unknown[]) => unknown> = {
    listHosts: () => ({ self: host("here"), hosts: [host("a"), host("b"), host("here")] }),
    getLastServerInfoMessage: (at) => ({
      serverId: problems.has("wrong route") && at === "a" ? "here" : at,
      version: "0.22.3",
      features: {
        providerInstallation: true,
        backgroundAgents: true,
        backgroundWorkspaces: !problems.has("workspaces"),
        agentMessageQueue: !problems.has("old"),
      },
    }),
    getProvidersSnapshot: () => ({ entries: [{ provider: tool, status: "ready", enabled: true }] }),
    getDaemonConfig: () => ({ config: { providers: {} } }),
    inspectProviderInstallation: (at) => {
      if (at === "a" && problems.has("inspect")) throw Error("unavailable");
      return inspect(at);
    },
    checkProviderUpdates: lookup,
    fetchAgents: (_, args) => {
      expect(JSON.stringify(args)).toContain('"includeBackground":true');
      return readAgents(JSON.stringify(args).includes('"cursor":"next"'));
    },
    listAgentQueue: (_, args) => {
      if (problems.has("missing")) throw Error("unavailable");
      const queued = args[0] === "helper" && problems.has("queued");
      return { held: false, items: queued ? [{}] : [] };
    },
    updateProvider: update,
    refreshProvidersSnapshot: (_, args) => {
      expect(args).toEqual([{ providers: [tool] }]);
      return { acknowledged: !problems.has("stale models") };
    },
    listProviderModels: () => ({
      provider: tool,
      error: null,
      models: problems.has("models") ? [] : [{ id: "model" }],
    }),
  };

  const call: Link["call"] = async (method, args, server) => {
    const at = server ?? "here";
    calls.push(at + " " + method);
    if (method === "checkProviderUpdates") expect(args[1]).toMatchObject({ refresh: true });
    if (method === "updateProvider") expect(args).toEqual([tool]);

    const read = reads[method];
    if (!read) throw Error(method);
    return read(at, args);
  };

  const routes = { opened: 0, closed: 0 };
  const idleRoute = async (server: string) => {
    routes.opened++;
    return {
      getLastServerInfoMessage: () =>
        reads.getLastServerInfoMessage!(problems.has("wrong idle route") ? "here" : server, []),
      fetchAgents: (ask: unknown) => call("fetchAgents", [ask], server),
      listAgentQueue: (id: string) => call("listAgentQueue", [id], server),
      close: async () => {
        routes.closed++;
      },
    };
  };

  const observe: Link["observe"] = (method, args, listener, server) => {
    pending.set(method, listener);
    if (method === "observeAgents") {
      expect(server).toBe("here");
      listener({
        kind: "snapshot",
        value: { entries: [{ agent: { ...agent, status: "running" } }] },
      });
    }
    if (method === "observeProviderUpdates" && !problems.has("hold")) {
      expect(server).toBeDefined();
      listener({
        kind: "snapshot",
        value: {
          provider: args[0],
          error: null,
          update: { operation: { id: "step", status: "succeeded" } },
        },
      });
    }
    return () => {
      pending.delete(method);
    };
  };

  const open = () =>
    createScope({
      clock,
      capsules: [
        exits({ file: process.env.TINKER_EXITS }),
        paseoServer({
          url: "ws://test/ws",
          env: { NODE_ENV: "production", APP_UPDATE_ROLL: flag, APP_STATE_DIR: root, HOME: root },
        }),
        updateWorker(),
      ],
      presets: [
        preset(link, async () => ({
          ...fakeLink([], false, {
            call: async (method, args, server) => {
              if (method === "fetchAgents" || method === "listAgentQueue") {
                throw Error("The shared client cannot see the whole roster");
              }
              return call(method, args, server);
            },
            observe,
          }).link,
          idleRoute,
        })),
        preset(updateFetch, () => async () => ({ version: "0.22.3" })),
      ],
    }).ready;

  let scope = await open();
  const book = () => scope.resolve(updates);
  const check = async () => {
    expect(await scope.run(checkUpdates, { input: {} })).toBe(true);
    await expect.poll(() => book().checking).toBe(false);
  };

  const event = (
    type: "turn_started" | "turn_completed" | "turn_canceled" | "turn_failed",
    at = clock.currentTimeMillis() + 1,
    provider = tool,
    turnId = "next",
  ) => {
    const stream = pending.get("observeTimeline");
    if (!stream) throw Error("no active turn watch");
    stream({
      kind: "update",
      message: {
        type: "agent_stream",
        payload: {
          agentId: "helper",
          timestamp: new Date(at).toISOString(),
          event:
            type === "turn_canceled"
              ? { type, provider, turnId, reason: "stopped" }
              : type === "turn_failed"
                ? { type, provider, turnId, error: "failed" }
                : { type, provider, turnId },
        },
      },
    });
  };

  const turn = (
    type: "turn_completed" | "turn_canceled" = "turn_completed",
    at = clock.currentTimeMillis() + 1,
    provider = tool,
  ) => {
    event("turn_started", at, provider);
    event(type, at + 1, provider);
  };

  const tick = async () => {
    clock.advance(5 * minute);
    await check();
  };
  return {
    clock,
    advance: async (minutes: number) => {
      const prior = book();
      clock.advance(minutes * minute);
      await expect.poll(() => book() !== prior).toBe(true);
    },
    book,
    saved: () => updateBook.parse(JSON.parse(readFileSync(root + "/updates.json", "utf8"))),
    raw: () => readFileSync(root + "/updates.json", "utf8"),
    damage: () => writeFileSync(root + "/updates.json", "{broken"),
    seed: (book: unknown) => writeFileSync(root + "/updates.json", JSON.stringify(book)),
    reads,
    routes,
    agent,
    calls,
    problems,
    running,
    check,
    turn,
    event,
    tick,
    pending,
    start: () => scope.run(checkUpdates, { input: {} }),
    writes: () => calls.filter((c) => c.endsWith(" updateProvider")),
    ready: async () => {
      await check();
      turn();
      await check();
    },
    restart: async (next = flag) => {
      flag = next;
      await scope.close();
      scope = await open();
    },
    close: async () => {
      await scope.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("off by default only previews eligible links and never reads chats or mutates", async () => {
  const w = await lab();
  try {
    await w.check();
    expect(w.book()).toMatchObject({
      rolls: [
        { server: "a", state: "preview" },
        { server: "b", state: "preview" },
      ],
    });
    expect(w.writes()).toEqual([]);
    expect(w.pending.size).toBe(0);
  } finally {
    await w.close();
  }
});

test("home must finish a successful turn after installation, and changing that version clears proof", async () => {
  const w = await lab("1");
  try {
    await w.check();
    w.turn("turn_completed", w.clock.currentTimeMillis() - 1);
    w.turn("turn_canceled");
    await w.tick();
    expect(w.book().rolls?.[0]?.state).toBe("wait");

    w.turn();
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("idle");
    expect(w.pending.size).toBe(0);

    w.running.set("here", newer);
    await w.tick();
    expect(w.pending.has("observeTimeline")).toBe(true);
    expect(w.writes()).toEqual([]);
    expect(w.book().rolls?.[0]?.state).toBe("wait");
  } finally {
    await w.close();
  }
});

for (const why of ["busy", "permission", "queued", "missing", "page", "unsupported", "ambiguous"]) {
  test("a second observation blocks on " + why, async () => {
    const w = await lab("server:a");
    try {
      await w.ready();
      w.problems.add(why);
      await w.tick();
      expect(w.writes()).toEqual([]);

      if (why === "ambiguous") expect(w.book().rolls?.[0]?.state).toBe("release");

      w.problems.clear();
      await w.check();
      expect(w.writes()).toEqual([]);
    } finally {
      await w.close();
    }
  });
}

test("only one linked server updates, after five minutes and a fresh release check, then version and models", async () => {
  const w = await lab("1", "codex");
  try {
    await w.ready();
    w.clock.advance(5 * minute - 1);
    await w.check();
    expect(w.writes()).toEqual([]);

    w.clock.advance(1);
    await w.check();
    expect(w.writes()).toEqual(["a updateProvider"]);

    const i = w.calls.indexOf("a updateProvider");
    const lookup = w.calls.lastIndexOf("a checkProviderUpdates");
    expect(w.calls.slice(lookup, i)).toEqual([
      "a checkProviderUpdates",
      "here listHosts",
      "a getLastServerInfoMessage",
      "a fetchAgents",
      "a fetchAgents",
      "a listAgentQueue",
      "a listAgentQueue",
      "a fetchAgents",
      "a fetchAgents",
    ]);
    expect(w.calls.slice(i, i + 4)).toEqual([
      "a updateProvider",
      "a inspectProviderInstallation",
      "a refreshProvidersSnapshot",
      "a listProviderModels",
    ]);

    expect(w.book().rolls?.[0]).toMatchObject({
      state: "updated",
      previous: before,
      installed: tested,
    });
    expect(w.book().places[1]?.items.find((i) => i.name === "Codex")?.installed).toBe(tested);
  } finally {
    await w.close();
  }
});

test("a later release is announced without updating", async () => {
  const w = await lab("server:a");
  try {
    await w.ready();
    w.problems.add("different");
    await w.tick();
    expect(w.writes()).toEqual([]);

    expect(w.book().rolls?.[0]).toMatchObject({ state: "wait", target: newer });
  } finally {
    await w.close();
  }
});

test("a good unexpected version holds every link across restart until the same version is tested at home", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.problems.add("race");
    await w.tick();

    expect(w.book().rolls?.[0]).toMatchObject({
      state: "untested",
      installed: newer,
      previous: before,
    });

    await w.restart();
    await w.tick();
    expect(w.writes()).toEqual(["a updateProvider"]);

    w.running.set("here", newer);
    w.problems.add("different");
    await w.check();

    w.turn();
    await w.check();
    await w.tick();
    expect(w.writes()).toEqual(["a updateProvider", "b updateProvider"]);
  } finally {
    await w.close();
  }
});

// Advance the fake clock only after the post-install inspection has answered.
async function stillOld(w: Awaited<ReturnType<typeof lab>>, late = false) {
  w.clock.advance(5 * minute);
  expect(await w.start()).toBe(true);

  const after = () => w.calls.slice(w.calls.indexOf("a updateProvider") + 1);
  await expect.poll(() => w.writes().length && after()).toEqual(["a inspectProviderInstallation"]);

  if (late) w.running.set("a", tested);
  w.clock.advance(2000);
  await expect.poll(() => w.book().checking).toBe(false);
}

const privateText = "private diagnostic";

async function failedWatch(w: Awaited<ReturnType<typeof lab>>, message: string, output: string) {
  w.problems.add("hold");
  w.problems.add("unchanged");
  w.clock.advance(5 * minute);
  expect(await w.start()).toBe(true);

  await expect.poll(() => w.pending.has("observeProviderUpdates")).toBe(true);
  const send = w.pending.get("observeProviderUpdates")!;
  if (message === "deadline") return w.clock.advance(10 * minute);
  if (message === "watch") return send({ kind: "error", error: privateText });

  send({
    kind: "snapshot",
    value: {
      provider: "claude",
      error: null,
      update: {
        operation: { id: "step", status: "running" },
        output: [{ type: "stderr", text: output + "\n" + privateText }],
      },
    },
  });
  w.clock.advance(3000);
  send({
    kind: "update",
    message: {
      type: "provider.installation.update.progress",
      payload: {
        provider: "claude",
        operation: {
          id: "step",
          status: "failed",
          startedAt: "now",
          finishedAt: "now",
          message,
        },
        output: [],
      },
    },
  });
}

async function failedUpdate(w: Awaited<ReturnType<typeof lab>>, message: string, output: string) {
  if (message.startsWith("request: ")) {
    const error = message.slice("request: ".length);
    w.reads.updateProvider = () => ({ provider: "claude", error, update: null });
    await w.tick();
    return before;
  }

  if (message === "inspect") {
    w.reads.updateProvider = () => {
      w.problems.add("inspect");
      return {
        provider: "claude",
        error: null,
        update: { operation: { id: "step", status: "succeeded" } },
      };
    };
    await w.tick();
    return;
  }

  if (message === "refused" || message === "models") {
    w.problems.add(message);
    await w.tick();
    return message === "models" ? tested : before;
  }

  await failedWatch(w, message, output);
  await expect.poll(() => w.book().checking).toBe(false);
  return before;
}

test.each([
  ["fake exited with code 1", "", "Updater failed", 3],
  ["spawn private diagnostic EACCES", "", "Permission denied", 3],
  ["Claude Code is not installed", "", "Couldn’t start update", 3],
  ["request: spawn fake EPERM", "", "Permission denied", 0],
  ["request: Codex is not installed", "", "Couldn’t start update", 0],
  ["fake exited with code 1", "Running update via npm…\nENOSPC", "Updater failed", 3],
  ["fake exited with code 1", "npm WARN cleanup EPERM\nENOSPC", "Updater failed", 3],
  ["spawn fake EACCES update exited with code 1", "", "Updater failed", 3],
  ["fake exited with code 1", "Another update is already running", "Updater failed", 3],
  ["fake exited with code 1", "Please update using your package manager", "Updater failed", 3],
  ["lock file", "npm warning", "Updater failed", 3],
  ["refused", "", "Couldn’t start update", 0],
  ["watch", "", "Lost update status", 0],
  ["deadline", "", "Update timed out", 600],
  ["inspect", "", "Couldn’t read version", 0],
  ["models", "", "Couldn’t verify models", 0],
] as const)(
  "a failed rollout keeps only the safe cause: %s %s",
  async (message, output, reason, seconds) => {
    const w = await lab("1");
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await w.ready();
      const installed = await failedUpdate(w, message, output);

      const failed = { state: "failed", reason };
      expect(w.book().rolls?.[0]).toMatchObject(failed);
      expect(w.saved().rolls?.[0]).toMatchObject(failed);

      const item = w.saved().places[1]?.items.find((i) => i.name === "Claude Code");
      expect(item).toMatchObject({ name: "Claude Code" });
      expect(item!.installed).toBe(installed);
      expect(item!.out).toBe(installed === before ? tested : undefined);
      expect(w.raw() + JSON.stringify(w.book())).not.toContain(privateText);

      await w.restart();
      await w.advance(6);
      expect(w.book().rolls?.[0]).toMatchObject(failed);
      expect(w.writes()).toHaveLength(1);
      expect(log.mock.calls).toEqual([["Claude Code · " + reason + " · " + seconds + " s"]]);
    } finally {
      log.mockRestore();
      await w.close();
    }
  },
);

test.each([true, false])(
  "success with the old version reads once more, late change: %s",
  async (late) => {
    const w = await lab("1");
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await w.ready();
      w.problems.add("unchanged");
      await stillOld(w, late);

      expect(w.writes()).toHaveLength(1);
      const after = w.calls.slice(w.calls.indexOf("a updateProvider") + 1);
      expect(after.filter((call) => call === "a inspectProviderInstallation")).toHaveLength(2);

      expect(w.saved().rolls?.[0]).toMatchObject(
        late
          ? { state: "updated", installed: tested }
          : { state: "failed", installed: before, reason: "Version unchanged" },
      );
      expect(log.mock.calls).toEqual(late ? [] : [["Claude Code · Version unchanged · 2 s"]]);
    } finally {
      log.mockRestore();
      await w.close();
    }
  },
);

test("a release 39 stop without a reason still blocks both links", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    const old = w.saved();
    w.seed({
      ...old,
      rolls: old.rolls?.map((row, i) => ({ ...row, state: i ? "held" : "failed" })),
    });

    await w.restart();
    await w.advance(6);
    expect(w.book().rolls?.map((r) => r.state)).toEqual(["failed", "held"]);
    expect(w.book().rolls?.[0]?.reason).toBeUndefined();
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

for (const why of ["refused", "unchanged", "models", "stale models"]) {
  test("a bad update stops all servers even after restart: " + why, async () => {
    const w = await lab("1");
    try {
      await w.ready();
      w.problems.add(why);
      if (why === "unchanged") await stillOld(w);
      else await w.tick();
      expect(w.book().rolls?.[0]).toMatchObject({ state: "failed", previous: before });

      await w.restart();
      await w.tick();
      expect(w.writes()).toEqual(["a updateProvider"]);
      expect(JSON.stringify(w.book())).not.toContain("private details");
    } finally {
      await w.close();
    }
  });
}

test("an automatic pass targets only the selected link after two readings, without a tab", async () => {
  const w = await lab("server:b");
  try {
    await w.check();
    w.turn("turn_completed", w.clock.currentTimeMillis() + 1, "codex");
    await w.advance(6);
    expect(w.calls).not.toContain("b fetchAgents");

    w.turn();
    w.clock.advance(5 * minute);
    await expect.poll(() => w.calls).toContain("b listAgentQueue");
    await expect.poll(() => w.book().rolls?.[1]?.state).toBe("idle");
    expect(w.writes()).toEqual([]);

    w.clock.advance(5 * minute);
    await expect.poll(() => w.book().rolls?.[1]?.state).toBe("updated");
    expect(w.writes()).toEqual(["b updateProvider"]);
    expect(w.calls.filter((c) => c === "b checkProviderUpdates")).toHaveLength(2);
    expect(w.calls).not.toContain("a fetchAgents");
  } finally {
    await w.close();
  }
});

for (const why of ["preflight", "wrong route", "old"]) {
  test("a changed preflight blocks the automatic step: " + why, async () => {
    const w = await lab("server:a");
    try {
      await w.ready();
      w.problems.add(why);
      w.clock.advance(6 * minute);
      const state = why === "preflight" ? "wait" : "unknown";
      await expect.poll(() => w.book().rolls?.[0]?.state).toBe(state);
      expect(w.writes()).toEqual([]);

      if (why === "preflight") {
        expect(w.book().rolls?.[0]?.target).toBe(newer);
        expect(w.book().places[1]?.items).toContainEqual(
          expect.objectContaining({ name: "Claude Code", out: newer }),
        );
        await w.advance(5);
        expect(w.book().rolls?.[0]?.target).toBe(newer);
      }
    } finally {
      await w.close();
    }
  });
}

test("a running operation excludes other work and an interrupted update stays stopped", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.problems.add("hold");
    w.clock.advance(5 * minute);
    expect(await w.start()).toBe(true);
    await expect.poll(() => w.pending.has("observeProviderUpdates")).toBe(true);
    expect(w.book().rolls?.[0]?.state).toBe("updating");
    expect(await w.start()).toBe(false);

    await w.restart();
    expect(w.book().rolls?.[0]?.state).toBe("failed");
    w.problems.add("models");
    await w.check();
    expect(w.writes()).toEqual(["a updateProvider"]);
    expect(w.book().rolls?.[1]?.state).toBe("held");

    w.problems.clear();
    await w.check();
    expect(w.book().rolls?.[0]).toMatchObject({ state: "updated" });
  } finally {
    await w.close();
  }
});

test("a matching progress event completes the step and keeps the previous version on later reads", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.problems.add("hold");
    w.clock.advance(5 * minute);
    expect(await w.start()).toBe(true);
    await expect.poll(() => w.pending.has("observeProviderUpdates")).toBe(true);

    w.pending.get("observeProviderUpdates")?.({
      kind: "update",
      message: {
        type: "provider.installation.update.progress",
        payload: {
          provider: "claude",
          operation: { id: "step", status: "succeeded", startedAt: "now", finishedAt: "now" },
          output: [],
        },
      },
    });
    await expect.poll(() => w.book().rolls?.[0]?.state).toBe("updated");
    expect(w.pending.has("observeProviderUpdates")).toBe(false);
    await w.check();
    expect(w.book().places[1]?.items.find((i) => i.name === "Claude Code")?.was).toBe(before);
  } finally {
    await w.close();
  }
});

test("switching off a worker clears an old idle reading from the saved sheet immediately", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    expect(w.book().rolls?.[0]?.state).toBe("idle");

    await w.restart("0");
    expect(w.book().rolls?.[0]?.state).toBe("preview");
    expect(w.pending.size).toBe(0);
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test("an unexpected version stays held when home changed again after the last check", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.problems.add("race");
    await w.tick();
    expect(w.book().rolls?.[0]?.state).toBe("untested");

    w.problems.add("different");
    w.running.set("here", newer);
    await w.check();
    w.turn();
    w.running.set("here", tested);
    await w.advance(1);
    expect(w.book().rolls?.[0]?.state).toBe("untested");
    expect(w.writes()).toEqual(["a updateProvider"]);
  } finally {
    await w.close();
  }
});

test("the home watch skips running agents of unrelated tools", async () => {
  const w = await lab("1");
  try {
    await w.check();
    expect(w.pending.has("observeTimeline")).toBe(true);
    w.pending.get("observeAgents")?.({
      kind: "snapshot",
      value: { entries: [{ agent: { id: "other", provider: "opencode", status: "running" } }] },
    });
    expect(w.pending.has("observeTimeline")).toBe(false);
  } finally {
    await w.close();
  }
});

test("a saved rollout discards diagnostic text in versions while retaining the stop", () => {
  const bad = "1.2.3 private diagnostics";
  const saved = updateBook.parse({
    attempt: 123,
    checking: false,
    places: [{ id: "a", name: "Loft", items: [{ name: "Codex", was: bad }] }],
    rolls: [
      {
        server: "a",
        tool: "codex",
        state: "failed",
        reason: bad,
        previous: bad,
        installed: bad,
        target: bad,
      },
    ],
  });
  expect(saved.rolls?.[0]?.state).toBe("failed");
  expect(JSON.stringify(saved)).not.toContain("private");
});

test("only Check now can release an unchanged installation, with two new idle readings", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.problems.add("unchanged");
    await stillOld(w);
    expect(w.book().rolls?.[0]?.state).toBe("failed");

    w.problems.clear();
    await w.restart();
    await w.advance(24 * 60);
    await expect.poll(() => w.book().checking).toBe(false);
    // Proof survived, but it cannot lift a failed update without a manual check.
    expect(w.pending.has("observeTimeline")).toBe(false);
    await w.advance(5);
    expect(w.book().rolls?.[0]?.state).toBe("failed");
    expect(w.calls).not.toContain("a listProviderModels");

    await w.check();
    expect(w.calls).toContain("a listProviderModels");
    expect(w.book().rolls?.[0]?.state).toBe("idle");
    expect(w.writes()).toEqual(["a updateProvider"]);
    await w.advance(5);
    expect(w.writes()).toEqual(["a updateProvider", "a updateProvider"]);
  } finally {
    await w.close();
  }
});

test("manual recovery verifies the exact link, a fresh version and nonempty models", async () => {
  const w = await lab("1", "codex");
  try {
    await w.ready();
    w.problems.add("models");
    await w.tick();
    await w.restart();

    for (const issue of ["models", "stale models", "inspect", "wrong route", "invalid"]) {
      w.problems.clear();
      w.problems.add(issue);
      w.running.set("a", issue === "invalid" ? "diagnostic" : tested);
      await w.check();
      expect(w.book().rolls?.map((r) => r.state)).toEqual(["failed", "held"]);
    }

    w.running.set("a", tested);
    w.problems.clear();
    await w.check();
    expect(w.book().rolls?.[0]).toMatchObject({
      state: "updated",
      installed: tested,
      previous: before,
    });
    // The second link can use the same home proof. Its idle checks start over.
    expect(w.book().rolls?.[1]?.state).toBe("idle");
    expect(w.writes()).toEqual(["a updateProvider"]);

    await w.restart();
    expect(w.book().rolls?.[0]).toMatchObject({ state: "updated" });
    expect(w.writes()).toEqual(["a updateProvider"]);
  } finally {
    await w.close();
  }
});

test("Check now preserves the global hold on an unexpected working version", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.problems.add("models");
    w.problems.add("race");
    await w.tick();
    w.problems.clear();

    await w.check();
    expect(w.book().rolls?.[0]).toMatchObject({ state: "untested", installed: newer });
    expect(w.book().rolls?.[1]?.state).toBe("held");
    await w.tick();
    expect(w.writes()).toEqual(["a updateProvider"]);
  } finally {
    await w.close();
  }
});

for (const change of ["busy", "queued", "permission", "wrong route"]) {
  test("a change during the last release lookup resets both idle readings: " + change, async () => {
    const w = await lab("server:a");
    try {
      await w.ready();
      w.problems.add("during lookup " + change);
      await w.advance(6);
      await expect.poll(() => w.book().checking).toBe(false);
      expect(w.writes()).toEqual([]);
      expect(w.book().rolls?.[0]?.state).toBe(change === "wrong route" ? "unknown" : "busy");
      if (change === "wrong route") expect(w.saved().rolls?.[0]?.reason).toBe("Link not confirmed");

      w.problems.clear();
      await w.check();
      expect(w.writes()).toEqual([]);
      await w.tick();
      expect(w.writes()).toEqual(["a updateProvider"]);
    } finally {
      await w.close();
    }
  });
}

test("a completion alone or a start from the previous installation proves nothing", async () => {
  const w = await lab("1");
  try {
    await w.check();
    w.event("turn_started");
    w.clock.advance(10);
    w.running.set("here", newer);
    w.problems.add("different");
    await w.check();

    w.event("turn_completed");
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    w.turn();
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("idle");
  } finally {
    await w.close();
  }
});

test("home proof needs a matching fresh start, with no cancellation", async () => {
  const w = await lab("1");
  try {
    await w.check();
    const now = w.clock.currentTimeMillis();
    w.event("turn_started", now - 5);
    w.event("turn_completed");
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");

    w.event("turn_started");
    w.event("turn_completed", now + 3, "claude", "other");
    w.event("turn_canceled");
    w.event("turn_completed", now + 5);
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
  } finally {
    await w.close();
  }
});

test("a running agent snapshot can prove the start missed before timeline subscription", async () => {
  const w = await lab("1", "codex");
  try {
    await w.check();
    const snapshot = (at: number) => {
      const activeTurn = { turnId: "next", startedAt: new Date(at).toISOString() };
      const agent = { id: "helper", status: "running", provider: "codex", activeTurn };
      w.pending.get("observeAgents")?.({ kind: "snapshot", value: { entries: [{ agent }] } });
    };

    snapshot(w.clock.currentTimeMillis() - 1);
    w.event("turn_completed");
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");

    w.clock.advance(5);
    snapshot(w.clock.currentTimeMillis());
    w.event("turn_completed");
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("idle");
  } finally {
    await w.close();
  }
});

test("an interrupted update keeps only the former version until a successful inspection", async () => {
  const w = await lab("server:a");
  const item = () => w.book().places[1]?.items.find((i) => i.name === "Claude Code");
  try {
    await w.ready();
    w.problems.add("hold");
    w.clock.advance(5 * minute);
    expect(await w.start()).toBe(true);
    await expect.poll(() => w.pending.has("observeProviderUpdates")).toBe(true);

    await w.restart();
    expect(item()?.installed).toBeUndefined();
    expect(item()?.out).toBeUndefined();
    expect(item()?.was).toBe(before);
    expect(w.book().rolls?.[0]).toMatchObject({ state: "failed", previous: before });

    w.problems.add("inspect");
    await w.check();
    expect(item()?.installed).toBeUndefined();
    expect(item()?.was).toBe(before);
    w.problems.clear();
    await w.check();
    expect(item()).toMatchObject({ installed: tested, was: before });
  } finally {
    await w.close();
  }
});

// Paseo 0.22.3 AgentBackgroundWorkStore.summary omits runningCount whenever it equals count.
// A stored agent can have no activeTurn. A closed agent still has a queue.
test.each([
  [
    "scheduled heartbeat",
    { backgroundWork: { count: 1, runningCount: 0, heartbeatCount: 1 } },
    "idle",
  ],
  ["running heartbeat", { backgroundWork: { count: 1, heartbeatCount: 1 } }, "busy"],
  ["part running", { backgroundWork: { count: 2, runningCount: 1, heartbeatCount: 2 } }, "busy"],
  ["another task", { backgroundWork: { count: 2, runningCount: 0, heartbeatCount: 1 } }, "busy"],
  ["bad heartbeat count", { backgroundWork: { count: 0, heartbeatCount: 1 } }, "unknown"],
  ["finished work", { backgroundWork: { count: 0 } }, "idle"],
  ["running work", { backgroundWork: { count: 1 }, waitingOn: 1 }, "busy"],
  ["pending work", { backgroundWork: { count: 1, runningCount: 0 } }, "busy"],
  ["waiting on another agent", { waitingOn: 1 }, "busy"],
  ["active turn", { activeTurn: { turnId: "turn" } }, "busy"],
  ["claimed turn", { nextTurnPending: true }, "busy"],
  ["stored", { activeTurn: undefined }, "idle"],
  ["closed", { status: "closed" }, "idle"],
  ["missing permissions", { pendingPermissions: undefined }, "unknown"],
  ["missing wait count", { waitingOn: undefined }, "unknown"],
  ["invalid pending turn", { nextTurnPending: null }, "unknown"],
  ["contradictory work counts", { backgroundWork: { count: 0, runningCount: 1 } }, "unknown"],
  ["incomplete work", { backgroundWork: { runningCount: 0 } }, "unknown"],
] as const)("idle reads the projected agent with %s", async (_, patch, state) => {
  const w = await lab("server:a");
  try {
    w.reads.fetchAgents = () => ({
      entries: [{ agent: { ...w.agent, ...patch } }],
      pageInfo: { totalCount: 1, hasMore: false, nextCursor: null },
    });
    await w.ready();
    expect(w.book().rolls?.[0]?.state).toBe(state);
    if (state === "idle") expect(w.calls).toContain("a listAgentQueue");

    await w.tick();
    expect(w.writes()).toEqual(state === "idle" ? ["a updateProvider"] : []);
    expect(w.routes.opened).toBeGreaterThan(0);
    expect(w.routes.closed).toBe(w.routes.opened);
  } finally {
    await w.close();
  }
});

test("a held queue on a closed agent still stops the update", async () => {
  const w = await lab("server:a");
  try {
    w.reads.fetchAgents = () => ({
      entries: [{ agent: { ...w.agent, status: "closed" } }],
      pageInfo: { totalCount: 1, hasMore: false, nextCursor: null },
    });
    w.reads.listAgentQueue = () => ({ held: true, items: [] });

    await w.ready();
    expect(w.calls).toContain("a listAgentQueue");
    expect(w.book().rolls?.[0]?.state).toBe("busy");

    await w.tick();
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test("a failed step has one safe reason on disk, on screen and in the log only when it changes", async () => {
  const w = await lab("server:a");
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await w.ready();
    w.reads.listAgentQueue = () => {
      throw Error("private detail");
    };
    await w.tick();

    const stopped = { state: "unknown", reason: "Couldn’t read a queue" };
    expect(w.book().rolls?.[0]).toMatchObject(stopped);
    expect(w.saved().rolls?.[0]).toMatchObject(stopped);
    await w.tick();

    w.problems.add("page");
    await w.tick();
    expect(log.mock.calls).toEqual([
      ["Tool update waiting · Couldn’t read a queue"],
      ["Tool update waiting · Couldn’t read agents"],
    ]);

    expect(w.writes()).toEqual([]);
    expect(JSON.stringify(w.saved())).not.toContain("private detail");
    await w.restart();
    expect(w.book().rolls?.[0]?.reason).toBe("Couldn’t read agents");
  } finally {
    log.mockRestore();
    await w.close();
  }
});

test.each([
  ["old", "Queue checks unavailable"],
  ["workspaces", "Background checks unavailable"],
  ["wrong route", "Link not confirmed"],
  ["wrong idle route", "Link not confirmed"],
  ["listHosts", "Link not confirmed"],
  ["fetchAgents", "Couldn’t read agents"],
  ["checkProviderUpdates", "Couldn’t confirm versions"],
  ["page", "Couldn’t read agents"],
  ["missing", "Couldn’t read a queue"],
  ["unsupported", "Couldn’t confirm versions"],
] as const)("a blocked check says which step failed: %s", async (fault, reason) => {
  const w = await lab("server:a");
  try {
    await w.ready();
    if (Object.hasOwn(w.reads, fault)) {
      w.reads[fault] = () => {
        throw Error("private detail");
      };
    } else w.problems.add(fault);

    await w.advance(6);
    await expect.poll(() => w.book().checking).toBe(false);
    expect(w.saved().rolls?.[0]).toMatchObject({ state: "unknown", reason });
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test.each([undefined, 2])(
  "an incomplete list with total %s cannot count as idle",
  async (totalCount) => {
    const w = await lab("server:a");
    try {
      w.reads.fetchAgents = () => ({
        entries: [{ agent: w.agent }],
        pageInfo: { totalCount, hasMore: false, nextCursor: null },
      });
      await w.ready();
      await w.tick();
      expect(w.saved().rolls?.[0]).toMatchObject({
        state: "unknown",
        reason: "Couldn’t read agents",
      });
      expect(w.writes()).toEqual([]);
    } finally {
      await w.close();
    }
  },
);

test.each(["active", "replaced", "worked"])("during a queue read an agent %s", async (change) => {
  const w = await lab("server:a");
  try {
    await w.ready();

    let changed = false;
    w.reads.listAgentQueue = () => {
      changed = true;
      return { held: false, items: [] };
    };

    w.reads.fetchAgents = () => {
      const agent = {
        ...w.agent,
        id: changed && change === "replaced" ? "next" : "first",
        status: changed && change === "active" ? "running" : "idle",
        updatedAt: new Date(changed && change === "worked" ? 1 : 0).toISOString(),
      };
      return {
        entries: [{ agent }],
        pageInfo: { totalCount: 1, hasMore: false, nextCursor: null },
      };
    };

    await w.tick();
    expect(w.writes()).toEqual([]);
    expect(w.book().rolls?.[0]?.state).toBe("busy");
    expect(w.routes.closed).toBe(w.routes.opened);
  } finally {
    await w.close();
  }
});

test("only the separate idle route includes agents outside projects", async () => {
  const { DaemonClient } = await import("@getpaseo/client/internal/daemon-client");
  const home = mkdtempSync(tmpdir() + "/roll-route-");
  const connect = vi.spyOn(DaemonClient.prototype, "connect").mockResolvedValue();
  const open = vi.spyOn(DaemonClient.prototype, "openHostRoute").mockResolvedValue("route");

  try {
    const scope = await createScope({
      capsules: [
        exits({ file: process.env.TINKER_EXITS }),
        paseoServer({ url: "ws://test/ws", env: { HOME: home } }),
      ],
    }).ready;
    try {
      const on = await scope.resolve(link);
      const shared = await on.via?.("far");
      expect(shared).not.toHaveProperty("config.capabilities.projectless_workspaces");

      const check = await on.idleRoute?.("far");
      expect(check).toHaveProperty("config.capabilities.projectless_workspaces", true);
      expect(check).not.toBe(shared);
      await check?.close();
      expect(await on.via?.("far")).toBe(shared);

      connect.mockRejectedValueOnce(Error("gone"));
      await expect(on.idleRoute!("far")).rejects.toThrow("gone");
      expect(await on.via?.("far")).toBe(shared);
      expect(new Set(open.mock.calls.map(([, scope]) => scope)).size).toBe(3);
    } finally {
      await scope.close();
    }
  } finally {
    open.mockRestore();
    connect.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});

test("a good home turn survives a restart before the next tick, but neither idle reading survives", async () => {
  const w = await lab("server:a", "codex");
  try {
    await w.check();
    const since = w.clock.currentTimeMillis();
    w.turn();
    expect(w.book().rolls?.[0]?.state).toBe("proved");
    await w.restart();
    expect(JSON.parse(w.raw()).proofs).toEqual([
      { server: "here", tool: "codex", version: tested, since, start: since + 1, at: since + 2 },
    ]);
    expect(w.book().rolls?.[0]?.state).toBe("proved");
    expect(w.raw()).not.toContain("helper");
    expect(w.book()).not.toHaveProperty("proofs");

    await w.advance(6);
    expect(w.book().rolls?.[0]?.state).toBe("idle");
    expect(w.writes()).toEqual([]);
    await w.restart();
    await w.advance(6);
    expect(w.writes()).toEqual([]);
    await w.advance(5);
    expect(w.writes()).toEqual(["a updateProvider"]);
  } finally {
    await w.close();
  }
});

test("a newer check of the same installation keeps its proof, changing away and back loses it", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.clock.advance(minute);
    await w.check();
    await w.restart();
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("idle");

    w.running.set("here", newer);
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    w.running.set("here", tested);
    await w.restart();
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test("no proof from an old file, broken file, another installation or a turn outside its time", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    const prior = w.saved();
    const since = w.clock.currentTimeMillis();
    const good = {
      server: "here",
      tool: "claude",
      version: tested,
      since,
      start: since + 1,
      at: since + 2,
    };
    for (const patch of [
      { server: "b" },
      { version: newer },
      { tool: "codex" },
      { start: since - 1 },
      { at: since - 1 },
      { at: since + 5000 },
      { at: "broken" },
    ]) {
      w.seed({ ...prior, proofs: [{ ...good, ...patch }] });
      await w.restart();
      await w.check();
      expect(w.book().rolls?.[0]?.state).toBe("wait");
    }

    w.seed(prior);
    await w.restart();
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    w.damage();
    await w.restart();
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test("no failed or unfinished turn can be picked up after restart", async () => {
  const w = await lab("1");
  try {
    await w.check();
    w.event("turn_started");
    w.event("turn_failed");
    w.event("turn_completed");

    w.event("turn_started");
    await w.restart();
    await w.check();
    w.event("turn_completed");
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test("a change while the app was down invalidates proof even before the daily release read", async () => {
  const w = await lab("1");
  try {
    await w.ready();
    w.running.set("here", newer);
    await w.restart();
    await w.advance(6);
    expect(w.book().rolls?.[0]?.state).toBe("wait");

    w.running.set("here", tested);
    await w.check();
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test.each([
  "turn_completed",
  "turn_canceled",
  "turn_failed",
  "other turn",
  "archived",
  "missing",
] as const)("Paseo sends idle before the timeline ends with %s", async (end) => {
  const w = await lab("server:a", "codex");
  try {
    const wake = w.clock.currentTimeMillis() + 6 * minute;
    w.clock.advance(119000);
    await w.check();
    const roster = w.pending.get("observeAgents")!;
    roster({ kind: "snapshot", value: { entries: [] } });
    const upsert = (status: string, activeTurn: typeof turn | null) => {
      const agent = JSON.parse(JSON.stringify({ ...w.agent, status, activeTurn }));
      roster({
        kind: "update",
        message: { type: "agent_update", payload: { kind: "upsert", agent } },
      });
    };

    // The chat was created with its prompt, so the watch missed turn_started.
    w.clock.advance(25000);
    const turn = { turnId: "next", startedAt: new Date(w.clock.currentTimeMillis()).toISOString() };
    upsert("running", turn);
    expect(w.pending.has("observeTimeline")).toBe(true);
    w.clock.advance(4000);
    upsert("idle", null);
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    const settle = () => {
      if (end === "other turn") w.event("turn_completed", undefined, "codex", "other");
      else if (end !== "missing" && end !== "archived") w.event(end);

      w.clock.advance(10000);
      if (end !== "missing") {
        w.pending.get("observeAgents")?.({
          kind: "update",
          message: { type: "agent_update", payload: { kind: "remove", agentId: w.agent.id } },
        });
      }
    };
    settle();
    expect(w.pending.has("observeTimeline")).toBe(end === "missing");

    // The automatic pass still requires two independent idle reads on the link.
    await w.advance((wake - w.clock.currentTimeMillis()) / minute);
    expect(w.pending.has("observeTimeline")).toBe(false);
    const good = end === "turn_completed";
    expect(w.book().rolls?.[0]?.state).toBe(good ? "idle" : "wait");
    expect(w.writes()).toEqual([]);
    await w.advance(5);
    expect(w.writes()).toEqual(good ? ["a updateProvider"] : []);
  } finally {
    await w.close();
  }
});

test("a different first inspection retires the proof even if the refresh sees the old version", async () => {
  const w = await lab("server:a", "codex");
  try {
    await w.ready();
    await w.restart();
    const inspect = w.reads.inspectProviderInstallation!;
    w.reads.inspectProviderInstallation = (at, args) => {
      w.reads.inspectProviderInstallation = inspect;
      w.running.set("here", newer);
      const answer = inspect(at, args);
      w.running.set("here", tested);
      return answer;
    };

    await w.advance(6);
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    expect(JSON.parse(w.raw()).proofs).toEqual([]);
    await w.advance(5);
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});

test("a different home version at preflight retires the proof too", async () => {
  const w = await lab("server:a", "codex");
  try {
    await w.ready();
    w.running.set("here", newer);
    await w.advance(6);
    expect(w.book().rolls?.[0]?.state).toBe("unknown");

    w.running.set("here", tested);
    await w.advance(5);
    expect(w.book().rolls?.[0]?.state).toBe("wait");
    expect(w.writes()).toEqual([]);
  } finally {
    await w.close();
  }
});
