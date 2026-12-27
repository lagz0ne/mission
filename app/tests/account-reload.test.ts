import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { noteChange, oldChats, reloadChats } from "@/paseo/account-reload.server";
import { tokenSave } from "@/paseo/account-token.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { daemonEnv, textOf } from "@/paseo/own.server";
import { loginProcess, pairAccount } from "@/paseo/pairing.server";
import { cli } from "@/paseo/profile-cli.server";
import { profileSignIn } from "@/paseo/profiles.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

// The chats on an account's old login (account-reload.server.ts), on this server ("home") and a linked one ("lab"). The
// fake daemon gives each loaded session a key, and a reload a new one, as Paseo 0.21 and 0.22 do. Every value is fake.

type Agent = {
  id: string;
  provider: string;
  title: string;
  status: string;
  usageScopeKey?: string;
  labels: Record<string, string>;
  backgroundWork?: { count: number; runningCount?: number };
  pendingPermissions?: unknown[];
};

const TOKEN = "tok-test-1-abcdefgh";

async function servers(shared = true) {
  const home = mkdtempSync(join(tmpdir(), "account-reload-"));
  const folder = join(home, "work");
  mkdirSync(folder);

  const chat = (id: string, provider: string, more: Partial<Agent> = {}): Agent => ({
    id,
    provider,
    title: "Chat " + id,
    status: "idle",
    usageScopeKey: "session-" + id + ":opus",
    labels: {},
    ...more,
  });
  const agents: Record<string, Agent[]> = { home: [], lab: [] };
  const providers = {
    "claude-work": { extends: "claude", env: { CLAUDE_CONFIG_DIR: folder } },
    "claude-twin": {
      extends: "claude",
      env: { CLAUDE_CONFIG_DIR: shared ? folder : join(home, "twin") },
    },
    "claude-other": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/other" } },
  };
  const state = {
    down: new Set<string>(),
    refuse: new Set<string>(),
    /** each file in the sign-in folder, on any server */
    files: [] as string[],
    terminals: [] as { args: string[] }[],
    /** the sign-in's terminal is gone: its CLI ended, or the human closed it */
    ended: false,
    /** how often the agents were read */
    reads: 0,
    reloads: [] as string[],
    onAgents: () => {},
  };

  const answers: Record<string, (at: string, args: readonly unknown[]) => unknown> = {
    getLastServerInfoMessage: (at) => ({ serverId: at }),
    getDaemonConfig: () => structuredClone({ config: { providers } }),
    listHosts: () => ({ self: { serverId: "home", label: "Home" }, hosts: [] }),
    fetchAgents: (at) => {
      state.reads++;
      state.onAgents();
      return {
        entries: (agents[at] ?? []).map((agent) => ({ agent: structuredClone(agent) })),
        pageInfo: { nextCursor: null },
      };
    },
    refreshAgent: (at, [id]) => {
      state.reloads.push(at + "/" + String(id));
      if (state.refuse.has(String(id))) throw new Error("no such session");
      const agent = agents[at]?.find((one) => one.id === id);
      if (agent?.usageScopeKey) agent.usageScopeKey = "again-" + agent.id + ":opus";
      return {};
    },
    createTerminal: (_, args) => {
      state.terminals.push(Object(args[3]));
      return { terminal: { id: "t1" } };
    },
    listTerminals: () => ({ terminals: state.ended ? [] : [{ id: "t1" }], requestId: "r1" }),
    listDirectory: () => ({ path: ".", entries: state.files.map((name) => ({ name })) }),
  };
  const fake = fakeLink([], false, {
    call: async (method, args = [], server) => {
      const at = server ?? "home";
      if (state.down.has(at)) throw new Error(at + " is down");
      const space = loginWorkspace(method, args, server);
      if (space) return space;

      const answer = answers[method];
      if (!answer) throw new Error("Unexpected call " + method);
      return answer(at, args);
    },
  });

  const run = async () => ({ code: 0, out: '{"loggedIn":true}' });
  const clock = makeTestClock({ now: Date.now() });
  const scope = await createScope({
    clock,
    tags: [daemonEnv({ HOME: home, APP_STATE_DIR: home })],
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      // a guided sign-in whose CLI ends at once, well
      preset(
        loginProcess,
        async () =>
          async (
            _base: unknown,
            _folder: unknown,
            _own: unknown,
            job: { end: (code: number) => void },
          ) => {
            job.end(0);
          },
      ),
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
    ],
  }).ready;

  const read = async () => {
    const said = await scope.run(oldChats, { input: {} });
    if (said.kind === "failed") throw new Error(said.error);
    return said;
  };
  return {
    agents,
    chat,
    state,
    read,
    /** "<server>/<provider>: <chat>, <chat> (works)" for each account with old chats */
    old: async () =>
      (await read()).places.map(
        (one) =>
          one.server +
          "/" +
          one.provider +
          ": " +
          one.chats.map((each) => each.name + (each.rest ? "" : " (works)")).join(", "),
      ),
    note: (server: string, provider: string) =>
      scope.run(noteChange, { input: { server, provider } }),
    reload: (server: string, provider: string) =>
      scope.run(reloadChats, { input: { server, provider } }),
    save: (id: string) => scope.run(tokenSave, { input: { id, token: TOKEN } }),
    /** Time goes on with no tab that reads; then what that started is over. */
    wait: async (ms: number) => {
      clock.advance(ms);
      for (let turn = 0; turn < 20; turn++) await new Promise((done) => setTimeout(done, 1));
    },
    signIn: (server?: string) => scope.run(profileSignIn, { input: { id: "claude-work", server } }),
    pair: async () => {
      const id = "claude-work";
      const begun = await scope.run(pairAccount, { input: { id, action: "start", attempt: "" } });
      const attempt = begun.attempt ?? "";
      return scope.run(pairAccount, { input: { id, action: "poll", attempt } });
    },
    kept: () => readFileSync(join(home, "account-reloads.json"), "utf8"),
    close: async () => {
      await scope.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test("a replaced token in a private folder marks the loaded chats for reload", async () => {
  const made = await servers(false);
  made.agents.home = [made.chat("a", "claude-work"), made.chat("twin", "claude-twin")];
  try {
    expect(await made.save("claude-work")).toEqual({ kind: "saved" });
    expect(await made.old()).toEqual(["home/claude-work: Chat a"]);
    expect(made.kept()).not.toContain(TOKEN);
  } finally {
    await made.close();
  }
});

test("a sign-in in a shared folder: its loaded chats are on the old login; the button reloads those at rest, the working one after its turn", async () => {
  const made = await servers();
  const { agents, chat, state } = made;
  const works = chat("c", "claude-work", { status: "running" });
  agents.home = [
    chat("a", "claude-work"),
    chat("b", "claude-work", { status: "error" }),
    works,
    chat("closed", "claude-work", { status: "closed", usageScopeKey: undefined }),
    // the same login folder under another profile, and another account
    chat("twin", "claude-twin"),
    chat("far", "claude-other"),
  ];

  try {
    expect(await made.old()).toEqual([]);
    expect(await made.save("claude-work")).toMatchObject({
      kind: "refused",
      why: expect.stringContaining("claude-twin"),
    });
    expect(await made.old()).toEqual([]);
    expect((await made.pair()).phase).toBe("finished");
    expect(await made.old()).toEqual([
      "home/claude-work: Chat a, Chat b, Chat c (works)",
      "home/claude-twin: Chat twin",
    ]);
    // a chat opened after the change has the new login; nothing reloads by itself, no token is kept
    agents.home.push(chat("new", "claude-work"));
    expect((await made.old())[0]).toBe("home/claude-work: Chat a, Chat b, Chat c (works)");
    expect(state.reloads).toEqual([]);
    expect(made.kept()).not.toContain(TOKEN);

    expect(await made.reload("home", "claude-work")).toEqual({ kind: "done", failed: [] });
    expect(state.reloads).toEqual(["home/a", "home/b"]);
    expect(await made.old()).toEqual([
      "home/claude-work: Chat c (works)",
      "home/claude-twin: Chat twin",
    ]);

    // pressed while it still works: it is left alone; after its turn it reloads
    await made.reload("home", "claude-work");
    expect(state.reloads).toHaveLength(2);
    works.status = "idle";
    await made.reload("home", "claude-work");
    await made.reload("home", "claude-twin");
    expect(state.reloads.slice(2)).toEqual(["home/c", "home/twin"]);
    expect(await made.old()).toEqual([]);
    expect(JSON.parse(made.kept())).toEqual({ changes: [] });
  } finally {
    await made.close();
  }
});

test("a sign-in on a linked server counts once it worked, for the chats loaded there until then", async () => {
  const made = await servers();
  const { agents, chat, state } = made;
  agents.home = [chat("here", "claude-work")];
  agents.lab = [chat("a", "claude-work")];

  try {
    expect(await made.signIn("lab")).toEqual({ kind: "opened", terminal: "t1" });
    // it runs, or it was given up: the chats are on the login the account has
    expect(await made.read()).toMatchObject({ places: [], signing: true });
    agents.lab.push(chat("b", "claude-work"));
    expect(await made.read()).toMatchObject({ places: [], signing: true });

    // the terminal leaves the file it was told to, only after its CLI ended well
    const [, script, mark] = state.terminals[0]?.args ?? [];
    expect(script).toMatch(/"\$@" && : > "\$0"$/);
    state.files = [String(mark)];
    expect(await made.old()).toEqual(["lab/claude-work: Chat a, Chat b"]);
    expect((await made.read()).signing).toBe(false);

    await made.reload("lab", "claude-work");
    expect(state.reloads).toEqual(["lab/a", "lab/b"]);
    expect(await made.old()).toEqual([]);
  } finally {
    await made.close();
  }
});

test("a chat that starts to work after the press is not stopped; a job in the background or an open question counts as work", async () => {
  const made = await servers();
  const { agents, chat, state } = made;
  const late = chat("late", "claude-work");
  const jobs = chat("jobs", "claude-work", { backgroundWork: { count: 2, runningCount: 1 } });
  const asks = chat("asks", "claude-work", { pendingPermissions: [{}] });
  agents.lab = [late, jobs, asks];

  try {
    expect(await made.note("lab", "claude-work")).toEqual({ kind: "noted" });
    expect(await made.old()).toEqual([
      "lab/claude-work: Chat late, Chat jobs (works), Chat asks (works)",
    ]);

    // its turn starts between the list and the reload
    let reads = 0;
    state.onAgents = () => {
      if (++reads === 2) late.status = "running";
    };
    expect(await made.reload("lab", "claude-work")).toEqual({ kind: "done", failed: [] });
    expect(state.reloads).toEqual([]);
  } finally {
    await made.close();
  }
});

test("a reload that fails names its chat and keeps it; one reloaded, closed or moved by hand leaves; a silent server is named", async () => {
  const made = await servers();
  const { agents, chat, state } = made;
  const [byHand, closed, moved] = ["hand", "closed", "moved"].map((id) => chat(id, "claude-work"));
  if (!byHand || !closed || !moved) throw new Error("no chats");
  agents.lab = [chat("bad", "claude-work"), byHand, closed, moved];

  try {
    await made.note("lab", "claude-work");
    byHand.usageScopeKey = "by-hand:opus";
    closed.status = "closed";
    Object.assign(moved, { provider: "claude-other", usageScopeKey: "moved:opus" });
    expect(await made.old()).toEqual(["lab/claude-work: Chat bad"]);

    state.refuse.add("bad");
    expect(await made.reload("lab", "claude-work")).toEqual({
      kind: "done",
      failed: [{ name: "Chat bad", why: "no such session" }],
    });
    expect(await made.old()).toEqual(["lab/claude-work: Chat bad"]);

    state.down.add("lab");
    expect(await made.read()).toMatchObject({ places: [], silent: ["lab"] });
    expect(await made.reload("lab", "claude-work")).toEqual({
      kind: "refused",
      why: "This server did not answer.",
    });
    state.down.clear();
    expect(await made.old()).toEqual(["lab/claude-work: Chat bad"]);
  } finally {
    await made.close();
  }
});

test("a chat Paseo has not loaded has no old login: it is not named, and no press starts it", async () => {
  const made = await servers();
  const { agents, chat, state } = made;
  // after a hard stop of Paseo its chats are idle on its disk, with no session
  const still = chat("still", "claude-work", { usageScopeKey: undefined });
  const stops = chat("stops", "claude-work");
  agents.lab = [still, chat("a", "claude-work"), stops];

  try {
    await made.note("lab", "claude-work");
    stops.usageScopeKey = undefined;
    expect(await made.old()).toEqual(["lab/claude-work: Chat a"]);
    await made.reload("lab", "claude-work");
    expect(state.reloads).toEqual(["lab/a"]);

    agents.lab = [still];
    expect(await made.note("lab", "claude-work")).toEqual({ kind: "none" });
    expect(await made.old()).toEqual([]);
  } finally {
    await made.close();
  }
});

test("a sign-in counts the chats loaded while no tab reads; the server reads until it worked, then no more", async () => {
  const made = await servers();
  const { agents, chat, state } = made;
  agents.lab = [chat("a", "claude-work")];

  try {
    await made.signIn("lab");
    agents.lab.push(chat("b", "claude-work"));
    await made.wait(5000);

    state.files = [String(state.terminals[0]?.args[2])];
    state.ended = true;
    await made.wait(5000);
    // it has the new login: it was loaded after the sign-in was seen to end
    agents.lab.push(chat("new", "claude-work"));
    const { reads } = state;
    await made.wait(5000);
    await made.wait(5000);
    expect(state.reads).toBe(reads);
    expect(await made.old()).toEqual(["lab/claude-work: Chat a, Chat b"]);
  } finally {
    await made.close();
  }
});

test("the server stops its reads when a sign-in fails or is left, and after an hour; a change with no sign-in starts none", async () => {
  const made = await servers();
  const { agents, chat, state } = made;
  agents.lab = [chat("a", "claude-work")];
  const quiet = async () => {
    const { reads } = state;
    await made.wait(5000);
    await made.wait(5000);
    return state.reads === reads;
  };

  try {
    await made.note("lab", "claude-other");
    expect(await quiet()).toBe(true);

    // its terminal ends, and leaves no mark
    await made.signIn("lab");
    expect(await quiet()).toBe(false);
    state.ended = true;
    await made.wait(5000);
    expect(JSON.parse(made.kept())).toEqual({ changes: [] });
    expect(await quiet()).toBe(true);

    // its terminal stays open, on a server that went silent: an hour at most
    state.ended = false;
    await made.signIn("lab");
    state.down.add("lab");
    await made.wait(61 * 60_000);
    state.down.clear();
    expect(await quiet()).toBe(true);
  } finally {
    await made.close();
  }
});

test("a guided sign-in here counts as it is verified", async () => {
  const made = await servers();
  made.agents.home = [made.chat("a", "claude-work")];

  try {
    expect((await made.pair()).phase).toBe("finished");
    expect(await made.old()).toEqual(["home/claude-work: Chat a"]);
  } finally {
    await made.close();
  }
});

test("a read of the old chats that breaks says why; the page never waits for an answer that does not come", async () => {
  const scope = await createScope({
    tags: [daemonEnv({ HOME: "/home/test", APP_STATE_DIR: "/state" })],
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fakeLink([], false).link),
      preset(textOf, async () => {
        throw new Error("the disk is gone");
      }),
    ],
  }).ready;

  expect(await scope.run(oldChats, { input: {} })).toEqual({
    kind: "failed",
    error: "the disk is gone",
  });
  await scope.close();
});
