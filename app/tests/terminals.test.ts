import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import type { TermInput, TermSeen } from "@/paseo/contract";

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
