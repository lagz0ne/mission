import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queueWatch } from "../server/term-watch.ts";

type Host = Parameters<ReturnType<typeof queueWatch>["subscribe"]>[0];
const place = { cwd: "/work", workspaceId: "hub" };

function fakeHost(open?: Promise<void>) {
  const commands: { command: string; args: string[] }[] = [];
  const killed: string[] = [], released: string[] = [], typed: string[] = [];
  let emit: (e: unknown) => void;
  let exit: () => void;
  const routes = new Set<(state: { status: string }) => void>();
  let status = "connected";
  const client = {
    subscribeConnectionStatus: (notify: (state: { status: string }) => void) => {
      routes.add(notify);
      notify({ status });
      return () => routes.delete(notify);
    },
    createTerminal: async (_cwd: string, _name: string, _x: unknown, opts: typeof commands[number]) => {
      const id = "t" + commands.push(opts);
      await open;
      return { terminal: { id } };
    },
    observeTerminal: (id: string, cb: typeof emit) => {
      emit = cb;
      return {
        ready: Promise.resolve({}),
        subscribe: (s: { update: (event: unknown) => void }) => {
          exit = () => s.update({ type: "terminal_stream_exit" });
        },
        release: () => released.push(id),
      };
    },
    sendTerminalInput: async (_id: string, message: { data: string }) => { typed.push(message.data); },
    killTerminal: async (id: string) => { killed.push(id); },
  } as unknown as Host;
  return {
    client, commands, killed, released, typed, routes,
    disconnect() {
      status = "disconnected";
      for (const notify of routes) notify({ status });
    },
    output: (data: string | Uint8Array) => emit({ type: "output", data }),
    exit: () => exit(),
  };
}

const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test("one shared terminal catches up late subscribers and releases on last abort", async () => {
  const host = fakeHost(), watch = queueWatch();
  const a = new AbortController(), b = new AbortController(), c = new AbortController();
  const first: string[] = [], second: string[] = [], late: string[] = [];
  const one = watch.subscribe(host.client, place, a.signal, event => first.push(event));
  const two = watch.subscribe(host.client, { ...place }, b.signal, event => second.push(event));
  await turn();
  expect(host.commands).toHaveLength(1);
  expect(host.typed).toHaveLength(1);
  host.output("changed\nrea");
  host.output(Buffer.from("dy\r\nchanged\r\nprivate\n"));
  const three = watch.subscribe(host.client, place, c.signal, event => late.push(event));
  await turn();
  expect(late).toEqual(["ready"]);
  a.abort();
  await one;
  expect(host.killed).toEqual([]);
  host.output("changed\n");
  b.abort();
  c.abort();
  await Promise.all([two, three]);
  host.output("changed\n");
  expect(first).toEqual(["ready", "changed"]);
  expect(second).toEqual(["ready", "changed", "changed"]);
  expect(late).toEqual(["ready", "changed"]);
  expect(host.killed).toEqual(["t1"]);
  expect(host.released).toEqual(["t1"]);
  expect(host.routes.size).toBe(0);
});

test("silent route loss after ready settles every tab without a terminal exit", async () => {
  const host = fakeHost(), watch = queueWatch(), signal = new AbortController().signal;
  const events: string[] = [];
  const one = watch.subscribe(host.client, place, signal, event => events.push(event));
  const two = watch.subscribe(host.client, place, signal, () => {});
  await turn();
  host.output("ready\n");
  host.disconnect();
  await turn();
  host.output("changed\n");
  expect(events).toEqual(["ready"]);
  expect(host.routes.size).toBe(0);
  expect(host.released).toEqual(["t1"]);
  expect(host.killed).toEqual(["t1"]);
  await Promise.all([one, two]);
});

test("an initially disconnected route settles the first join without creating a terminal", async () => {
  const host = fakeHost(), watch = queueWatch();
  host.disconnect();
  const done = watch.subscribe(host.client, place, new AbortController().signal, () => {});
  await turn();
  expect(host.commands).toHaveLength(0);
  expect(host.routes.size).toBe(0);
  await done;
});

test("a disconnected stream settles subscribers and a retry starts clean", async () => {
  const host = fakeHost(), next = fakeHost(), watch = queueWatch(), signal = new AbortController().signal;
  const join = () => watch.subscribe(host.client, place, signal, () => {});
  const one = join(), two = join();
  await turn();
  host.exit();
  await Promise.all([one, two]);
  const replies = [
    join(),
    watch.subscribe(host.client, { ...place, workspaceId: "other" }, signal, () => {}),
    watch.subscribe(next.client, place, signal, () => {}),
  ];
  await turn();
  watch.close();
  await Promise.all(replies);
  expect(host.killed.sort()).toEqual(["t1", "t2", "t3"]);
  expect(next.killed).toEqual(["t1"]);
});

test("a failed listener cannot strand another tab and a failed startup releases the terminal", async () => {
  const host = fakeHost(), watch = queueWatch(), signal = new AbortController().signal;
  const events: string[] = [];
  const first = watch.subscribe(host.client, place, signal, () => { throw new Error("closed"); });
  const other = watch.subscribe(host.client, place, signal, event => events.push(event));
  await turn();
  host.output("ready\nchanged\n");
  await first;
  expect(events).toEqual(["ready", "changed"]);
  expect(host.killed).toEqual([]);
  host.exit();
  await other;
  host.client.observeTerminal = () => { throw new Error("unavailable"); };
  await watch.subscribe(host.client, place, signal, () => {});
  expect(host.killed).toEqual(["t1", "t2"]);
});

test("aborting during terminal creation releases a late terminal without starting the feed", async () => {
  let finish!: () => void;
  const host = fakeHost(new Promise<void>(resolve => { finish = resolve; }));
  const watch = queueWatch(), control = new AbortController();
  const done = watch.subscribe(host.client, place, control.signal, () => {});
  await turn();
  control.abort();
  await done;
  await watch.subscribe(host.client, place, control.signal, () => {});
  finish();
  await turn();
  expect(host.killed).toEqual(["t1"]);
  expect(host.typed).toEqual([]);
});

test("the actual shell command projects only signals, including closures, with no Hub payload or diagnostics", async () => {
  const host = fakeHost(), watch = queueWatch();
  const done = watch.subscribe(host.client, place, new AbortController().signal, () => {});
  await turn();
  watch.close();
  await done;
  const dir = mkdtempSync(join(tmpdir(), "term-watch-"));
  try {
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "stty"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(dir, "lib/queue.sh"), `kvq() {
      [[ "$*" == watch ]] || exit 1
      echo 'private diagnostic' >&2
      echo '{"ready":true}'
      echo '{"id":"hq-a","status":"blocked","description":"secret"}'
      echo '{"id":"hq-a","status":"closed"}'
    }`);
    const { command, args } = host.commands[0]!;
    const run = spawnSync(command, args, {
      cwd: dir, encoding: "utf8", timeout: 3000,
      input: host.typed.join("").replaceAll("\r", "\n"),
      env: { ...process.env, PATH: dir + ":" + process.env.PATH },
    });
    expect(run.stdout).toBe("ready\nchanged\nchanged\n");
    expect(run.stderr).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
