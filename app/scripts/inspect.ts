#!/usr/bin/env bun
// Asks the live tabs of this machine's Mission server what they hold, through its inspection socket
// (src/inspect/inspect.server.ts): only this user on this machine can ask. Read only.
//
//   bun scripts/inspect.ts <what> [filter] [--tab <id>] [--text <text>] [--wait <ms>]
//
// Reads: where (every tab: its id, address, view, build), storage, worker, scope, react, memory (the JS heap in
// Chromium or Edge, the elements and the chat's rows; the whole tab's bytes only when it is cross-origin isolated),
// screen (what is in view: role, name, text, box; focus, open dialogs, scroll), look <selector> (box, styles, a
// cover), errors (the last 50 since load), picture [selector] (the tab writes a copy of its view, and a Chrome on the
// server's machine draws it: a PNG file, its path in the answer; with no Chrome the answer has the facts and says so.
// Only when the server has APP_LEAD_PICTURES=1, and the tab then shows a note each time; else the facts alone), facts
// (what goes with a picture: the time, the path, the build, the view's size, the last five errors).
// Acts, one tab only (--tab): click <selector>, type <selector> --text <text>, key [selector] --text <key>,
// scroll <selector> or --text x,y, go <path>, reload.
// filter: a key (storage), a cell's label (scope), a component's name (react), text (screen, errors), a CSS selector
// (look, picture, the acts), a path (go); none for all.
// --tab: one tab's id from `where`: the answer comes as soon as that tab gave it. By default every tab answers, and the
// ask waits its whole time for the slowest (2 s; a picture 10 s): name the tab for a quick picture.
// The socket: APP_INSPECT_SOCKET, else mission-app/inspect.sock in XDG_RUNTIME_DIR.

export {};

const args = process.argv.slice(2);

const flag = (name: string) => {
  const at = args.indexOf(name);

  return at < 0 ? undefined : args.splice(at, 2)[1];
};

const tab = flag("--tab");
const text = flag("--text");
const wait = flag("--wait");

const [what = "where", filter = ""] = args;

const socket =
  process.env.APP_INSPECT_SOCKET ?? `${process.env.XDG_RUNTIME_DIR ?? ""}/mission-app/inspect.sock`;

const response = await fetch("http://inspect/ask", {
  unix: socket,
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    what,
    filter,
    ...(tab ? { tab } : {}),
    ...(text ? { text } : {}),
    // a picture takes longer than a read: the tab writes its view down in small slices
    ...(wait ? { wait: Number(wait) } : what === "picture" ? { wait: 10_000 } : {}),
  }),
}).catch((error: unknown) => {
  console.error(`no inspection socket at ${socket}: ${String(error)}`);
  process.exit(2);
});

console.log(JSON.stringify(await response.json(), null, 2));
process.exit(response.ok ? 0 : 1);
