#!/usr/bin/env bun
// Asks the live tabs of this machine's Mission server what they hold, through its inspection socket
// (src/inspect/inspect.server.ts): only this user on this machine can ask. Read only.
//
//   bun scripts/inspect.ts <what> [filter] [--tab <id>] [--wait <ms>]
//
// what: where (every tab: its id, address, view, build), storage, worker, scope, react, memory (the JS heap in
// Chromium or Edge, the elements and the chat's rows; the whole tab's bytes only when it is cross-origin isolated).
// filter: a key (storage), a cell's label (scope), a component's name (react); none for all.
// --tab: one tab's id from `where`; by default every tab answers.
// The socket: APP_INSPECT_SOCKET, else mission-app/inspect.sock in XDG_RUNTIME_DIR.

export {};

const args = process.argv.slice(2);

const flag = (name: string) => {
  const at = args.indexOf(name);

  return at < 0 ? undefined : args.splice(at, 2)[1];
};

const tab = flag("--tab");
const wait = flag("--wait");

const [what = "where", filter = ""] = args;

const socket =
  process.env.APP_INSPECT_SOCKET ?? `${process.env.XDG_RUNTIME_DIR ?? ""}/mission-app/inspect.sock`;

const response = await fetch("http://inspect/ask", {
  unix: socket,
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ what, filter, ...(tab ? { tab } : {}), ...(wait ? { wait: Number(wait) } : {}) }),
}).catch((error: unknown) => {
  console.error(`no inspection socket at ${socket}: ${String(error)}`);
  process.exit(2);
});

console.log(JSON.stringify(await response.json(), null, 2));
process.exit(response.ok ? 0 : 1);
