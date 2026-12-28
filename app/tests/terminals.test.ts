import { DaemonRpcError } from "@getpaseo/client/internal/daemon-client-core";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { followTerm } from "@/paseo/bridge.server";
import type { TermInput, TermSeen } from "@/paseo/contract";
import { typeTerminal } from "@/paseo/terminals";

import { fakeLink, joined } from "./browser/paseo-side";

// A Paseo terminal through Mission's server: a tab follows it (its screen's replay, its output, its end) and sends it
// keys and its size; the terminal calls and the watch of a workspace's terminals pass to the daemon.

/** A daemon with one terminal "t1": it replays its screen, then says what each key makes it print. */
function terminalLink() {
  const sent: string[] = [];
  const listeners = new Set<(seen: TermSeen) => void>();
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    term: (terminal, listener) => {
      if (terminal !== "t1") {
        listener({ kind: "end", error: `Terminal ${terminal} not found` });
        return () => undefined;
      }

      listeners.add(listener);
      listener({ kind: "begin", rows: 24, cols: 80 });
      listener({ kind: "data", data: btoa("$ ") });
      listener({ kind: "ready" });

      return () => void listeners.delete(listener);
    },
    input: (terminal: string, message: TermInput) => {
      if (terminal !== "t1") throw new Error("Paseo is down");
      sent.push(JSON.stringify(message));
      if (message.type === "input") {
        for (const one of listeners) one({ kind: "data", data: btoa(message.data) });
      }

      if (message.type === "input" && message.data === "exit\r") {
        for (const one of listeners) one({ kind: "end", error: null });
      }
    },
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      return { terminal: { id: "t2", name: "sudo: apt update" } };
    },
  });
  return { fake, sent, asked };
}

async function tab() {
  const daemon = terminalLink();
  const live = await joined(daemon.fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });
  return { ...daemon, live };
}

/** What a follow says until `until` is seen, as text where it is bytes. */
async function follow(
  live: Awaited<ReturnType<typeof tab>>["live"],
  terminal: string,
  then: () => Promise<unknown>,
) {
  const seen: string[] = [];
  const stream = await live.run(bridge.api["terminal.follow"], { input: { terminal } });
  const after = then();

  for await (const one of stream) {
    seen.push(one.kind === "data" ? `data ${atob(one.data)}` : JSON.stringify(one));
    if (one.kind === "end") break;
  }

  await after;
  return seen;
}

test("a tab follows a terminal: its screen, the keys it sends, its end", async () => {
  const { live, sent } = await tab();
  const input = (message: TermInput) =>
    live.run(bridge.api["terminal.input"], { input: { terminal: "t1", message } });

  const seen = await follow(live, "t1", async () => {
    await new Promise((done) => setTimeout(done, 20));
    expect(await input({ type: "resize", rows: 30, cols: 100 })).toEqual({ kind: "sent" });
    expect(await input({ type: "input", data: "exit\r" })).toEqual({ kind: "sent" });
  });

  expect(seen).toEqual([
    '{"kind":"begin","rows":24,"cols":80}',
    "data $ ",
    '{"kind":"ready"}',
    "data exit\r",
    '{"kind":"end","error":null}',
  ]);
  expect(sent).toEqual([
    '{"type":"resize","rows":30,"cols":100}',
    '{"type":"input","data":"exit\\r"}',
  ]);

  await live.close();
});

test("a terminal that is not there ends its follow with why; keys to it fail with why", async () => {
  const { live } = await tab();

  expect(await follow(live, "gone", async () => undefined)).toEqual([
    '{"kind":"end","error":"Terminal gone not found"}',
  ]);
  expect(
    await live.run(bridge.api["terminal.input"], {
      input: { terminal: "gone", message: { type: "input", data: "x" } },
    }),
  ).toEqual({
    kind: "failed",
    error: "Paseo is down",
  });

  await live.close();
});

test("a new size for a terminal that is not there fails with why", async () => {
  const { live, sent } = await tab();
  const message = { type: "resize", rows: 30, cols: 90 } as const;

  expect(await live.run(typeTerminal, { input: { terminal: "gone", message } })).toMatchObject({
    kind: "failed",
    error: expect.stringContaining("Paseo is down"),
  });
  expect(sent).toEqual([]);

  await live.close();
});

test("the terminal calls pass to the daemon", async () => {
  const { live, asked } = await tab();
  const call = (method: string, args: unknown[]) =>
    live.run(bridge.api["daemon.call"], { input: { method, args } });

  expect(
    await call("createTerminal", [
      "/w",
      "sudo: apt update",
      undefined,
      { command: "sudo", args: ["apt", "update"] },
    ]),
  ).toEqual({
    kind: "done",
    value: { terminal: { id: "t2", name: "sudo: apt update" } },
  });
  for (const method of ["listTerminals", "killTerminal", "captureTerminal", "renameTerminal"]) {
    expect(await call(method, ["t2"])).toMatchObject({ kind: "done" });
  }
  expect(asked.map((one) => one.split(" ")[0])).toEqual([
    "createTerminal",
    "listTerminals",
    "killTerminal",
    "captureTerminal",
    "renameTerminal",
  ]);

  await live.close();
});

test("a terminal Paseo does not have: its follow ends with Paseo's own words, not its client's error text", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const released: string[] = [];
  /** A daemon client whose follow of a terminal fails with this error, as Paseo's client 0.21.0 throws it. */
  const failing = (error: unknown) => ({
    observeTerminal: (terminal: string) => ({
      subscriptionId: null,
      ready: Promise.reject(error),
      subscribe: () => () => undefined,
      release: async () => void released.push(terminal),
    }),
  });
  const ended = async (error: unknown) => {
    const seen: TermSeen[] = [];
    const stop = await scope.run(followTerm, {
      input: { client: failing(error), terminal: "t9", listener: (one) => seen.push(one) },
    });
    await expect.poll(() => seen.length).toBe(1);
    stop();
    return seen;
  };

  // the daemon answers "Terminal not found"; the client's error says "Terminal not found requestType=..."
  const rpc = new DaemonRpcError({
    requestId: "r1",
    requestType: "subscribe_terminal_request",
    error: "Terminal not found",
  });
  expect(String(rpc)).toBe("DaemonRpcError: Terminal not found requestType=subscribe_terminal_request");
  expect(await ended(rpc)).toEqual([{ kind: "end", error: "Terminal not found" }]);

  // any other failure: its text, as it was
  expect(await ended(new Error("socket closed"))).toEqual([
    { kind: "end", error: "Error: socket closed" },
  ]);
  await expect.poll(() => released).toEqual(["t9", "t9"]);

  await scope.close();
});

test("two tabs share a PTY: only the last claimant can update it, and a closed tab cannot reclaim it", async () => {
  const { live, sent } = await tab();
  const open = async (id: string, cols: number) => {
    const stream = await live.run(bridge.api["terminal.follow"], {
      input: { terminal: "t1", view: { id, rows: 24, cols } },
    });
    const reader = stream[Symbol.asyncIterator]();
    expect((await reader.next()).value).toEqual({ kind: "begin", rows: 24, cols: 80 });
    return reader;
  };
  const size = async (viewer: string, intent: "claim" | "update", cols: number) => {
    expect(
      await live.run(bridge.api["terminal.input"], {
        input: { terminal: "t1", viewer, message: { type: "resize", rows: 24, cols, intent } },
      }),
    ).toEqual({ kind: "sent" });
  };

  const phone = await open("phone", 40);
  const desktop = await open("desktop", 120);
  await size("phone", "update", 39);
  await size("desktop", "update", 121);

  await size("phone", "claim", 41);
  await size("desktop", "update", 122);

  await phone.return?.();
  await expect.poll(() => sent.at(-1)).toBe(
    '{"type":"resize","rows":24,"cols":122,"intent":"update"}',
  );
  await size("phone", "claim", 42);
  await size("desktop", "claim", 123);
  await desktop.return?.();

  expect(sent).toEqual([
    '{"type":"resize","rows":24,"cols":121,"intent":"update"}',
    '{"type":"resize","rows":24,"cols":41,"intent":"claim"}',
    '{"type":"resize","rows":24,"cols":122,"intent":"update"}',
    '{"type":"resize","rows":24,"cols":123,"intent":"claim"}',
  ]);
  await live.close();
});
