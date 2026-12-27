import { execFileSync } from "node:child_process";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { test, expect, vi } from "vite-plus/test";

import type { AccountRequest } from "@/paseo/account-contract";
import { accountInventory, accountChange } from "@/paseo/accounts.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import type { TermSeen } from "@/paseo/contract";
import { loginTerminal } from "@/paseo/login-terminal.server";
import { pairAccount, loginProcess, loginPrompt } from "@/paseo/pairing.server";
import { cli, signedIn } from "@/paseo/profile-cli.server";

import { loginWorkspace } from "./browser/login-workspace";
import { fakeLink } from "./browser/paseo-side";

async function fixture(terminal = false) {
  const calls: { method: string; args: readonly unknown[]; server?: string }[] = [];
  const entry = {
    id: "lead",
    provider: "a",
    background: true,
    model: "current",
    currentModeId: "auto",
    thinkingOptionId: "high",
    labels: { role: "lead", project: "demo", mission: "fix" },
  };
  const config = {
    providers: {
      a: { extends: "codex", enabled: true, env: { CODEX_HOME: "/a" } },
      b: { extends: "codex", env: { CODEX_HOME: "/b" } },
    },
    agentProfiles: [{ id: "other", provider: "b", name: "Unrelated", model: "old" }],
  };
  const state = {
    output: (_event: TermSeen) => {},
    screens: [] as string[][],
    script: "",
    wrong: false,
    full: false,
    pending: false,
    login: "LOGIN_YES",
    exit: 0,
    stopped: 0,
    code: "none",
    end: () => {},
    verified: 0,
    checking: Promise.resolve(),
    afterRead: () => {},
    launching: Promise.resolve(),
    logged: true,
  };

  const fake = fakeLink([], false, {
    term: (_id, listener) => {
      state.output = listener;
      return () => {};
    },
    input: () => {},
    call: async (method, args = [], server) => {
      calls.push({ method, args, server });
      const reads: Record<string, () => unknown> = {
        getLastServerInfoMessage: () => ({ serverId: state.wrong ? "wrong" : (server ?? "home") }),
        getDaemonConfig: async () => {
          await state.checking;
          const answer = structuredClone({ config });
          state.afterRead();
          return answer;
        },
        getProvidersSnapshot: () => ({
          entries: ["a", "b"].map((provider) => ({
            provider,
            status: "ready",
            source: "custom",
            modes: [{ id: "read-only" }, { id: "auto-review" }],
            models: [{ id: "new", thinkingOptions: [{ id: "high" }] }],
          })),
        }),
        listProviderUsage: () => ({
          providers: [
            { providerId: "b", status: "available", windows: [{ usedPct: state.full ? 100 : 30 }] },
          ],
        }),
        createProjectDirectory: () => loginWorkspace(method, args, server),
        createWorkspace: () => loginWorkspace(method, args, server),
        createTerminal: () => ({ terminal: { id: "temp" } }),
        captureTerminal: () => ({ lines: state.screens.shift() ?? [state.login] }),
        killTerminal: () => ({}),
        switchAgentProvider: () => {
          if (!state.pending) entry.provider = "b";
          return {};
        },
      };
      if (reads[method]) return reads[method]();

      switch (method) {
        case "fetchAgents": {
          expect(args[0]).toMatchObject({ filter: { includeBackground: true } });
          return JSON.stringify(args[0]).includes("cursor")
            ? { entries: [{ agent: { ...entry } }], pageInfo: { nextCursor: null } }
            : {
                entries: [
                  { agent: { ...entry, id: "archived", archivedAt: "yesterday" } },
                  { agent: { ...entry, id: "chat", labels: {} } },
                ],
                pageInfo: { nextCursor: "next" },
              };
        }
        case "patchDaemonConfig": {
          const patch = JSON.parse(JSON.stringify(args[0]));
          if (patch.providers) config.providers.a.enabled = patch.providers.a.enabled;
          if (patch.agentProfiles) config.agentProfiles = patch.agentProfiles;
          return { config };
        }
        default:
          throw new Error("Unexpected call " + method);
      }
    },
  });
  const run = async (tool: string) => {
    if (tool === "claude") {
      state.verified++;
      return { code: 0, out: '{"loggedIn":true}' };
    }
    return state.logged
      ? { code: 0, out: "Logged in using API key: secret-suffix" }
      : { code: 1, out: "unavailable" };
  };
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [
      preset(link, async () => fake.link),
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
      terminal
        ? preset(
            loginTerminal,
            async () => async (_server: string | undefined, _title: string, args: string[]) => {
              if (args[2] === "check") state.script = args.at(-1)!;
              return { id: "mock", dir: "/mock" };
            },
          )
        : preset(
            loginProcess,
            async () =>
              async (
                base: string,
                folder: string,
                _own: string,
                job: {
                  end: (code: number) => void;
                  stop?: () => void;
                  send?: (code: string, lost: () => void) => void;
                  result: { url?: string };
                },
              ) => {
                if (base === "claude") {
                  await state.launching;
                  job.stop = () => state.stopped++;
                  if (state.code === "none") return;

                  job.result.url = "https://example.org/";
                  state.end = () => {
                    job.end(0);
                  };
                  job.send = () => {
                    if (state.code === "lost") throw Error("link gone");
                    if (state.code === "verifying") job.end(0);
                  };
                  return;
                }
                expect(base).toBe("codex");
                expect(folder).toBe("/b");
                if (state.code !== "pending") job.end(state.exit);
              },
          ),
    ],
  }).ready;
  return {
    scope,
    state,
    config,
    calls,
    entry,
    change: (input: AccountRequest) => scope.run(accountChange, { input }),
  };
}

const disable = {
  action: "disable",
  id: "a",
  server: "away",
  replacement: "b",
  leads: ["lead"],
} as const;

test("a remote lead on page two moves in place and only its host is changed, then enabled again", async () => {
  const { scope, change, calls, entry, config } = await fixture();
  try {
    const { book } = await scope.run(accountInventory, { input: { server: "away" } });
    expect(book.entries[0]?.leads).toEqual([{ id: "lead", name: "demo/fix", background: true }]);
    expect(JSON.stringify(book)).not.toContain("CODEX_HOME");

    expect((await change({ ...disable, leads: ["lead"] })).ok).toBe(true);
    expect(entry.provider).toBe("b");
    expect(config.providers.a.enabled).toBe(false);

    expect(calls.filter((one) => one.method === "switchAgentProvider")).toMatchObject([
      {
        server: "away",
        args: [
          "lead",
          {
            provider: "b",
            model: "current",
            modeId: "auto",
            thinkingOptionId: "high",
            activeTurnBehavior: "queue",
          },
        ],
      },
    ]);
    expect(
      calls
        .filter((one) => one.method !== "getLastServerInfoMessage")
        .every((one) => one.server === "away"),
    ).toBe(true);
    expect(calls.find((one) => one.method === "killTerminal")?.args).toEqual(["temp"]);

    expect(calls.find((one) => one.method === "patchDaemonConfig")?.args).toEqual([
      { providers: { a: { enabled: false } } },
    ]);
    expect((await change({ action: "enable", id: "a", server: "away" })).ok).toBe(true);
    expect(entry.provider).toBe("b");
  } finally {
    await scope.close();
  }
});

test("wrong host, stale plan, alias and full quota never disable", async () => {
  const { scope, change, state, config } = await fixture();
  const move = () => change({ ...disable, leads: ["lead"] });
  try {
    state.wrong = true;
    expect((await move()).ok).toBe(false);

    state.wrong = false;
    expect((await change({ ...disable, leads: [] })).ok).toBe(false);
    config.providers.b.env.CODEX_HOME = "/a";

    expect((await move()).ok).toBe(false);
    config.providers.b.env.CODEX_HOME = "/b";
    state.full = true;

    expect((await move()).ok).toBe(false);
  } finally {
    await scope.close();
  }
});

test("a failed login and an unverified queued move never disable", async () => {
  const { scope, change, state, calls } = await fixture();
  const move = () => change({ ...disable, leads: ["lead"] });
  try {
    state.login = "LOGIN_NO";

    expect((await move()).ok).toBe(false);
    expect(calls.some((one) => one.method === "switchAgentProvider")).toBe(false);
    state.login = "LOGIN_YES";

    state.pending = true;
    expect((await move()).ok).toBe(false);
    expect(calls.some((one) => one.method === "patchDaemonConfig")).toBe(false);
  } finally {
    await scope.close();
  }
}, 15000);

test("defaults are host-specific and leave unrelated profiles intact", async () => {
  const { scope, change, config } = await fixture();
  const request = {
    server: "home",
    action: "defaults",
    hadProfile: false,
    model: "new",
    thinking: "high",
    id: "b",
  } as const;
  try {
    expect((await change({ ...request, model: "unknown" })).ok).toBe(false);
    expect((await change(request)).ok).toBe(true);

    expect(config.agentProfiles).toMatchObject([
      { id: "other", model: "old" },
      { id: "mission-b", model: "new", thinkingOptionId: "high" },
    ]);
    expect((await change({ ...request, hadProfile: true, model: "", thinking: "" })).ok).toBe(true);
    expect(config.agentProfiles).toHaveLength(1);

    expect((await change({ server: "home", action: "check", id: "b" })).ok).toBe(true);
  } finally {
    await scope.close();
  }
});

test("a successful login process alone cannot verify a profile, and prompts never return raw output", async () => {
  const { scope, state } = await fixture();
  const start = () => scope.run(pairAccount, { input: { action: "start", id: "b", attempt: "" } });
  const poll = (attempt: string) =>
    scope.run(pairAccount, { input: { action: "poll", id: "b", attempt } });
  try {
    const prompt = (text: string, base = "claude") =>
      scope.run(loginPrompt, { input: { base, text } });
    expect(prompt("https://claude.ai.evil.invalid/oauth/authorize?state=1")).toBeUndefined();
    const url = "https://claude.ai/oauth/authorize?state=ab&response_type=code&code_challenge=cd";

    expect(prompt("\x1b]8;;" + url)).toBeUndefined();
    expect(prompt("\x1b]8;;" + url + "\x07short\x1b]8;;\x07")).toEqual({ url });
    expect(prompt("Open " + url + "\nprivate")).toEqual({ url });
    expect(prompt(url + "&access_token=sensitive")).toBeUndefined();
    expect(prompt("https://auth.openai.com/codex/device\nABCD-1234\nsecret", "codex")).toEqual({
      url: "https://auth.openai.com/codex/device",
      code: "ABCD-1234",
    });

    expect(await scope.run(signedIn, { input: { base: "codex", env: {} } })).toEqual({
      signedIn: "yes",
      how: "API key",
    });
    state.logged = false;
    expect((await poll((await start()).attempt ?? "")).phase).toBe("failed");

    state.logged = true;
    expect((await poll((await start()).attempt ?? "")).phase).toBe("finished");
    const attempt = (await start()).attempt ?? "";

    expect(
      (await scope.run(pairAccount, { input: { id: "a", action: "poll", attempt } })).phase,
    ).toBe("failed");
    await scope.run(pairAccount, { input: { id: "b", action: "cancel", attempt } });
    expect((await poll(attempt)).phase).toBe("failed");
  } finally {
    await scope.close();
  }
});

test("each account lists its harness's pins first, in pin order: its own pins, else its base's", async () => {
  const model = (id: string) => ({ id, thinkingOptions: [] });
  const fake = fakeLink([], false, {
    call: async (method) => {
      const reads: Record<string, unknown> = {
        getLastServerInfoMessage: { serverId: "home" },
        getProvidersSnapshot: {
          entries: ["claude", "work"].map((provider) => ({
            provider,
            status: "ready",
            models: ["m1", "m2", "m3"].map(model),
          })),
        },
        getDaemonConfig: {
          config: {
            providers: { claude: { shownModels: ["m3", "m1"] }, work: { extends: "claude" } },
          },
        },
        fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
      };
      return reads[method];
    },
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), paseoServer({ url: "ws://test/ws" })],
    presets: [preset(link, async () => fake.link)],
  }).ready;

  try {
    const { book } = await scope.run(accountInventory, { input: {} });
    expect(book.entries.map((one) => [one.id, one.models.map((model) => model.id)])).toEqual([
      ["claude", ["m3", "m1", "m2"]],
      ["work", ["m3", "m1", "m2"]],
    ]);
  } finally {
    await scope.close();
  }
});

test("a second tap returns the same sign-in, scoped to its server", async () => {
  const { scope, state } = await fixture();
  const start = (server?: string) =>
    scope.run(pairAccount, { input: { action: "start", id: "b", attempt: "", server } });
  try {
    state.code = "pending";
    const first = await start();
    expect(first.attempt).toBeTruthy();
    expect(await start()).toEqual(first);
    expect((await start("away")).attempt).not.toBe(first.attempt);

    state.wrong = true;
    expect((await start("elsewhere")).phase).toBe("failed");
  } finally {
    await scope.close();
  }
});

test("a late draft cannot take the outcome from the tab or expose it to a different server", async () => {
  const { scope } = await fixture();
  try {
    const id = "b";
    const start = await scope.run(pairAccount, { input: { id, action: "start", attempt: "" } });
    const attempt = start.attempt ?? "";
    const ask = (server?: string) =>
      scope.run(pairAccount, { input: { id, action: "poll", attempt, server } });
    expect((await ask("away")).phase).toBe("failed");

    await scope.run(pairAccount, {
      input: { id, action: "draft", attempt, value: "ignored", revision: 1 },
    });
    expect((await ask()).phase).toBe("finished");
    expect((await ask()).phase).toBe("finished");
  } finally {
    await scope.close();
  }
});

test("Claude's short OSC 8 address and the long authorization forms are kept whole", async () => {
  const { scope } = await fixture();
  try {
    const prompt = (text: string) => scope.run(loginPrompt, { input: { base: "claude", text } });
    const osc = (target: string) =>
      "\x1b]8;;" + target + "\x07" + target + "\x1b]8;;\x07\r\nPaste code here if prompted > ";
    const word = "Fake_-".repeat(7) + "123";
    const short = "https://claude.ai/oauth/authorize?" + word;

    expect(short).toHaveLength(79);
    expect(prompt(osc(short))).toEqual({ url: short });
    expect(prompt("\x1b]8;;" + short)).toBeUndefined();

    for (const prefix of [
      "claude.ai",
      "claude.com/cai",
      "platform.claude.com",
      "console.anthropic.com",
    ]) {
      const url =
        "https://" +
        prefix +
        "/oauth/authorize?code=true&response_type=code&state=test&code_challenge=test";
      expect(prompt(osc(url))).toEqual({ url });
      expect(prompt(url + "\r\n")).toEqual({ url });
      expect(prompt(osc(url + "&access_token=test"))).toBeUndefined();
    }

    for (const bad of [
      "http://claude.ai",
      "https://claude.ai:443",
      "https://x@claude.ai",
      "https://claude.ai.evil.invalid",
      "https://else.invalid/https://claude.ai",
      "https://claude.ai:8888",
    ]) {
      expect(prompt(osc(bad + "/oauth/authorize?" + word))).toBeUndefined();
    }
    for (const suffix of ["=no", "&foo", "#fragment", "/more", ".bad"]) {
      expect(prompt(osc(short + suffix))).toBeUndefined();
    }
  } finally {
    await scope.close();
  }
});

test("a missing sign-in link stops the CLI at 20 seconds and warns once without its output", async () => {
  const { scope, state } = await fixture();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const id = "claude";
    const { attempt = "" } = await scope.run(pairAccount, {
      input: { id, action: "start", attempt: "" },
    });
    const poll = () => scope.run(pairAccount, { input: { id, action: "poll", attempt } });

    await vi.advanceTimersByTimeAsync(19999);
    expect((await poll()).phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);

    expect(await poll()).toEqual({ phase: "failed", message: "Claude gave no sign-in link." });
    expect((await poll()).phase).toBe("failed");
    expect(state.stopped).toBe(1);
    expect(warn.mock.calls).toEqual([["sign-in: unrecognized"]]);
  } finally {
    vi.useRealTimers();
    warn.mockRestore();
    await scope.close();
  }
});

test("a slow terminal cannot leave the start call waiting after the link deadline", async () => {
  const { scope, state } = await fixture();

  let release = () => {};
  state.launching = new Promise<void>((resolve) => {
    release = resolve;
  });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const started = scope.run(pairAccount, {
      input: { id: "claude", action: "start", attempt: "" },
    });

    await vi.advanceTimersByTimeAsync(20001);
    const answer = await Promise.race([started, Promise.resolve(null)]);

    release();
    await started;
    await vi.advanceTimersByTimeAsync(0);

    expect(answer).toEqual({ phase: "failed", message: "Claude gave no sign-in link." });
    expect(state.stopped).toBe(1);
  } finally {
    release();
    vi.useRealTimers();
    warn.mockRestore();
    await scope.close();
  }
});

for (const code of ["lost", "silent", "verifying"]) {
  test("Finish frees the sign-in for a fresh try when the terminal is " + code, async () => {
    const { scope, state } = await fixture();
    state.code = code;
    const id = "claude";
    const start = () => scope.run(pairAccount, { input: { id, action: "start", attempt: "" } });
    const check = Promise.withResolvers<void>();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { attempt = "" } = await start();
      const poll = () => scope.run(pairAccount, { input: { id, action: "poll", attempt } });
      state.checking = check.promise;
      const answer = await scope.run(pairAccount, {
        input: { id, action: "finish", attempt, value: "fake" },
      });

      if (code === "lost") expect(answer.phase).toBe("failed");
      else {
        expect(answer.phase).toBe("waiting");
        const reading = poll();
        await vi.advanceTimersByTimeAsync(59999);
        if (code === "silent") expect((await reading).phase).toBe("waiting");

        await vi.advanceTimersByTimeAsync(1);
        if (code === "verifying") {
          const result = await Promise.race([reading, Promise.resolve(null)]);
          expect(result?.phase).toBe("failed");
        }
      }

      check.resolve();
      expect((await poll()).phase).toBe("failed");
      expect(state.stopped).toBe(1);

      const fresh = await start();
      expect(fresh.attempt).toBeTruthy();
      expect(fresh.attempt).not.toBe(attempt);
    } finally {
      check.resolve();
      vi.useRealTimers();
      await scope.close();
    }
  });
}

for (const delay of [0, 59000]) {
  test("a sleeping tab finds the verified outcome after the CLI ended at " + delay, async () => {
    const { scope, state } = await fixture();
    state.code = "accepted";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const id = "claude";
      const { attempt = "" } = await scope.run(pairAccount, {
        input: { id, action: "start", attempt: "" },
      });
      const gate = Promise.withResolvers<void>();
      state.checking = gate.promise;
      await scope.run(pairAccount, { input: { id, action: "finish", attempt, value: "fake" } });

      await vi.advanceTimersByTimeAsync(delay);
      state.end();
      await vi.advanceTimersByTimeAsync(delay ? 2000 : 0);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(61000);
      expect.soft(state.verified).toBe(1);
      expect.soft(state.stopped).toBe(1);

      const resume = () => scope.run(pairAccount, { input: { id, action: "resume", attempt } });
      expect((await resume()).phase).toBe("finished");
      expect((await resume()).phase).toBe("finished");
      expect(state.verified).toBe(1);
    } finally {
      vi.useRealTimers();
      await scope.close();
    }
  });
}

for (const order of [
  "end first",
  "end only",
  "marker first",
  "check late",
  "status catches up",
  "no login",
  "rejected",
]) {
  test("two tabs share one linked Claude result: " + order, async () => {
    const { scope, state, calls } = await fixture(true);
    const target = { id: "claude", server: "lab" };
    if (order === "end only") state.login = "LOGIN_NO";

    const pair = (action: "start" | "finish" | "poll", attempt = "") =>
      scope.run(pairAccount, { input: { ...target, action, attempt, value: "fake" } });
    const data = (text: string) => state.output({ kind: "data", data: btoa(text) });
    try {
      const { attempt = "" } = await pair("start");
      expect(attempt).toBeTruthy();
      data("https://claude.ai/oauth/authorize?state=ab&response_type=code&code_challenge=cd\n");
      expect(await pair("start")).toMatchObject({ attempt, url: expect.any(String) });

      calls.length = 0;
      await pair("finish", attempt);
      const late = ["check late", "status catches up"].includes(order);
      const exit = () => {
        if (order === "check late") state.screens.push(["UNKNOWN"]);
        if (order === "status catches up") state.screens.push(["LOGIN_NO"]);
        if (order === "no login") state.login = "LOGIN_NO";
        else state.screens.push(["LOGIN_EMAIL lee@example.com", "LOGIN_YES"]);

        const marker = () => data("\r\nMISSION_LOGIN_OK\r\n");
        if (order === "rejected") data("Invalid authorization code\n");
        if (order === "marker first" || late) marker();
        state.output({ kind: "end", error: null });
        if (order === "end first") marker();
      };
      exit();

      const [one, two] = await Promise.all([pair("poll", attempt), pair("poll", attempt)]);
      expect(one).toEqual(two);
      if (order === "marker first") {
        // Exercise the actual remote filter with a shell function instead of a CLI.
        const fake = 'claude() { printf "%s" "$reply_json"; }; sleep() { :; }; stty() { :; }; ';
        const screen = execFileSync("/bin/sh", ["-c", fake + state.script], {
          env: {
            PATH: "/usr/bin:/bin",
            reply_json: JSON.stringify(
              { loggedIn: true, email: "lee@example.com", other: "private" },
              null,
              2,
            ),
          },
          encoding: "utf8",
        });
        expect(screen).toBe("LOGIN_EMAIL lee@example.com\nLOGIN_YES\n");
      }
      if (order === "no login") {
        expect(one.phase).toBe("unconfirmed");
      } else if (order === "rejected") {
        expect(one.phase).toBe("failed");
      } else {
        expect(one).toMatchObject({ phase: "finished", message: "Signed in as lee@example.com" });
        expect(calls.filter((c) => c.method === "captureTerminal")).toHaveLength(late ? 2 : 1);
      }
    } finally {
      await scope.close();
    }
  });
}

for (const previous of ["LOGIN_YES", "UNKNOWN", "LOGIN_NO"]) {
  test("a lost terminal verdict needs a change from the previous status " + previous, async () => {
    const { scope, state } = await fixture(true);
    const pair = (action: "start" | "finish" | "poll" | "check", attempt = "") =>
      scope.run(pairAccount, {
        input: { action, attempt, server: "lab", id: "claude", value: "fake" },
      });
    try {
      state.login = previous;
      const { attempt } = await pair("start");
      const prompt =
        "https://claude.ai/oauth/authorize?state=ab&response_type=code&code_challenge=cd";
      state.output({ kind: "data", data: btoa(prompt + "\n") });
      expect((await pair("finish", attempt)).message).toBe("Checking sign-in…");

      state.login = previous === "LOGIN_NO" ? "UNKNOWN" : "LOGIN_YES";
      state.output({ kind: "end", error: null });
      expect(await pair("poll", attempt)).toEqual({
        phase: "unconfirmed",
        message: "Couldn't confirm the sign-in.",
        attempt,
      });
      state.login = "LOGIN_YES";
      const checked = await pair("check", attempt);
      expect(checked.phase).toBe(previous === "LOGIN_NO" ? "finished" : "unconfirmed");
      expect(await pair("poll", attempt)).toEqual(checked);
    } finally {
      await scope.close();
    }
  });
}

test("a later attempt replaces an unconfirmed sign-in, including on Check again", async () => {
  const { scope, state } = await fixture(true);
  const pair = (action: "start" | "poll" | "check" | "resume", attempt = "") =>
    scope.run(pairAccount, { input: { action, server: "lab", id: "claude", attempt } });
  try {
    state.login = "LOGIN_NO";
    const { attempt } = await pair("start");
    const url = "https://claude.ai/oauth/authorize?state=ab&response_type=code&code_challenge=cd";

    state.output({ kind: "data", data: btoa(url + "\n") });
    state.output({ kind: "end", error: null });
    expect((await pair("poll", attempt)).phase).toBe("unconfirmed");

    const next = await pair("start");
    expect(next.attempt).not.toBe(attempt);
    state.login = "LOGIN_YES";
    const replaced = { phase: "finished", message: "A newer sign-in took its place." };
    expect(await pair("resume", attempt)).toEqual(replaced);
    expect(await pair("check", attempt)).toEqual(replaced);
  } finally {
    await scope.close();
  }
});

test("a lost verdict compares the checked login to the one before this attempt", async () => {
  const { scope, state } = await fixture(true);
  const pair = (action: "start" | "finish" | "poll" | "check", attempt = "") =>
    scope.run(pairAccount, {
      input: { action, attempt, server: "lab", id: "claude", value: "fake" },
    });
  const login = (name: string) => state.screens.push(["LOGIN_EMAIL " + name, "LOGIN_YES"]);
  try {
    login("ann@example.com");
    const { attempt } = await pair("start");
    const prompt =
      "https://claude.ai/oauth/authorize?state=ab&response_type=code&code_challenge=cd";
    state.output({ kind: "data", data: btoa(prompt + "\n") });
    await pair("finish", attempt);

    login("Ann@example.com");
    state.output({ kind: "end", error: null });
    expect((await pair("poll", attempt)).phase).toBe("unconfirmed");
    login("ann@example.com");
    expect((await pair("check", attempt)).phase).toBe("unconfirmed");

    login("lee@example.com");
    const checked = await pair("check", attempt);
    expect(checked).toMatchObject({ phase: "finished", message: "Signed in as lee@example.com" });
    expect(await pair("poll", attempt)).toEqual(checked);
  } finally {
    await scope.close();
  }
});

test("a sleeping tab cannot claim a sign-in replaced by a later attempt", async () => {
  const { scope, state } = await fixture(true);
  const pair = (action: "start" | "poll" | "resume", attempt = "") =>
    scope.run(pairAccount, { input: { action, attempt, server: "lab", id: "claude" } });
  try {
    const { attempt } = await pair("start");
    state.screens.push(["LOGIN_EMAIL ann@example.com", "LOGIN_YES"]);
    state.output({ kind: "data", data: btoa("\nMISSION_LOGIN_OK\n") });
    expect((await pair("poll", attempt)).email).toBe("ann@example.com");

    const next = await pair("start");
    expect(next.attempt).not.toBe(attempt);
    const replaced = { phase: "finished", message: "A newer sign-in took its place." };
    expect(await pair("resume", attempt)).toEqual(replaced);

    state.screens.push(["LOGIN_EMAIL lee@example.com", "LOGIN_YES"]);
    state.output({ kind: "data", data: btoa("\nMISSION_LOGIN_OK\n") });
    expect((await pair("poll", next.attempt)).email).toBe("lee@example.com");
    expect(await pair("poll", attempt)).toEqual(replaced);
  } finally {
    await scope.close();
  }
});

test("a saved permission survives a model change and clearing the model, and must be offered", async () => {
  const { scope, change, config } = await fixture();
  const request = {
    server: "home",
    action: "defaults",
    hadProfile: false,
    model: "new",
    thinking: "",
    id: "b",
  } as const;
  try {
    expect((await change({ ...request, mode: "read-only" })).ok).toBe(true);
    expect(config.agentProfiles.at(-1)).toMatchObject({ modeId: "read-only" });

    expect((await change({ ...request, hadProfile: true, mode: "full" })).ok).toBe(false);
    expect(
      (await change({ ...request, hadProfile: true, mode: "auto", wasMode: "" })).message,
    ).toBe("Permission changed. Read again.");
    expect((await change({ ...request, hadProfile: true, model: "" })).ok).toBe(true);
    expect(config.agentProfiles.at(-1)).toMatchObject({ provider: "b", modeId: "read-only" });
    expect(config.agentProfiles.at(-1)?.model).toBeUndefined();
  } finally {
    await scope.close();
  }
});

const defaultsEdit = {
  action: "defaults",
  server: "away",
  id: "b",
  hadProfile: true,
  model: "new",
  thinking: "high",
  wasMode: "",
} as const;

const savedProfile = {
  id: "mission-b",
  provider: "b",
  name: "Original",
  model: "old",
  options: { extraArgs: { settings: { count: 2 } } },
  featureValues: { extraArgs: { flag: null } },
  notes: "Keep",
};

test("defaults use the last list on that server and preserve unrelated changes and arguments", async () => {
  const { scope, config, state, calls, change } = await fixture();
  const other = config.agentProfiles[0]!;
  config.agentProfiles.unshift(savedProfile);
  const added = { ...other, id: "third" };
  const renamed = {
    ...savedProfile,
    name: "New name",
    options: { extraArgs: { settings: { count: 3 } } },
  };
  state.afterRead = () => {
    state.afterRead = () => {};
    config.agentProfiles = [added, renamed];
  };

  try {
    expect((await change(defaultsEdit)).ok).toBe(true);
    const updated = { ...renamed, model: "new", thinkingOptionId: "high" };
    expect(config.agentProfiles).toEqual([added, updated]);
    const patches = () => calls.filter((c) => c.method === "patchDaemonConfig");
    expect(patches()).toMatchObject([
      { server: "away", args: [{ agentProfiles: [added, updated] }] },
    ]);

    expect((await change({ ...defaultsEdit, model: "", thinking: "" })).ok).toBe(true);
    expect(config.agentProfiles).toEqual([added, { ...renamed, model: undefined }]);
    expect(
      calls.filter((c) => c.method === "getDaemonConfig").every((c) => c.server === "away"),
    ).toBe(true);
  } finally {
    await scope.close();
  }
});

test.each([
  "gone before save",
  "removed",
  "duplicate",
  "renamed id",
  "other provider",
  "added",
  "permission",
])("defaults ask for a fresh read when the target changed: %s", async (what) => {
  const { scope, config, state, calls, change } = await fixture();
  const hadProfile = what !== "added";
  if (hadProfile && what !== "gone before save") config.agentProfiles.push(savedProfile);
  state.afterRead = () => {
    state.afterRead = () => {};
    if (what === "removed") config.agentProfiles.pop();
    if (what === "duplicate" || what === "added") config.agentProfiles.push(savedProfile);

    if (what === "renamed id") config.agentProfiles[1] = { ...savedProfile, id: "moved" };
    if (what === "other provider") config.agentProfiles[1] = { ...savedProfile, provider: "a" };
    if (what === "permission") {
      const changed = { ...savedProfile, modeId: "read-only" };
      config.agentProfiles[1] = changed;
    }
  };

  try {
    expect(await change({ ...defaultsEdit, hadProfile })).toMatchObject({
      ok: false,
      message: expect.stringContaining("Read again"),
    });
    expect(calls.some((c) => c.method === "patchDaemonConfig")).toBe(false);
  } finally {
    await scope.close();
  }
});
