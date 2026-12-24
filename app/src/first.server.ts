import { capsule, operation, tag, transport } from "@tinkered/core";
import { z } from "zod/mini";

import { missions } from "@/board/contract";
import { order } from "@/board/order";
import { signedIn } from "@/gate.server";
import { timelineOf } from "@/paseo/bridge.server";
import { agents, daemonReach, firstItems, workspaces } from "@/paseo/contract";
import { farDoers, farLeads, farReach } from "@/paseo/far";

/**
 * Each screen's first data goes in its HTML (Done when 10): the missions, the menu's order (its rows draw in their
 * places), the agents, the leads and doers on linked hosts (a far lead's mission opens on its chat at once, mission/bugee g5d:
 * it drew its brief alone, then split), each linked host's reach (a far mission knows its lead at once), the workspaces (a brief draws its workspace over its road at once) and whether Paseo is in reach,
 * plus a chat's newest items. The page draws before its
 * socket opens; the socket brings only the changes (Tinker's remoteData `initial`, Remix's loader data in the document). The built page is read once at start.
 */
const shell = tag<string>({ label: "first.shell" });

/** The page's first data, in a script tag at the end of its body: JSON with each "<" escaped, so no text ends it. */
export const firstPage = operation({
  label: "first.page",
  input: z.object({ agent: z.optional(z.string()) }),
  depends: {
    shell,
    missions: missions.where({}),
    order,
    agents: agents.where({}),
    far: farLeads.where({}),
    farDoers: farDoers.where({}),
    hosts: farReach.controller,
    spaces: workspaces.where({}),
    reach: daemonReach,
    timeline: timelineOf,
    request: transport.request,
    signedIn,
  },
  run: async (
    {
      shell,
      missions,
      order,
      agents,
      far,
      farDoers,
      hosts,
      spaces,
      reach,
      timeline,
      request,
      signedIn,
    },
    { input },
  ) => {
    // No session: the sign-in page first (src/gate.server.ts).
    if (!(await signedIn.run({ input: request.headers.get("cookie") ?? "" }))) {
      return new Response(null, { status: 303, headers: { location: "/login" } });
    }

    const agent = input.agent;
    const read = agent ? await timeline.settle({ input: { agent, limit: firstItems } }) : undefined;
    const page = read?.status === "success" ? read.value : undefined;

    // the workspaces when Paseo is in reach: out of reach the mirror has none, and an empty list would read as ready
    // with none, so the tab reads them from the socket instead
    const spacesIn = () => (reach === "on" ? { workspaces: spaces.get() } : {});
    // the menu's order once the server keeps one: an empty one would draw the rows newest first, then move them when
    // the kept one came, so the tab reads it from the socket instead
    const orderIn = () => (order.projects.length > 0 ? { order } : {});
    const first = {
      missions: missions.get(),
      ...orderIn(),
      agents: agents.get(),
      farLeads: far.get(),
      // and their doers: a far pair opens on its two chats at once
      farDoers: farDoers.get(),
      // each linked host's reach, read with the far leads (after the waits above): a far mission whose host is on
      // knows its lead on its first frame, not "not known"
      farReach: hosts.get(),
      ...spacesIn(),
      reach,
      chat: agent && page ? { agent, page } : undefined,
    };
    const json = JSON.stringify(first).replaceAll("<", "\\u003c");
    // A function, not a string: replace expands $' and $` in a string, and chat text holds them (live 1353 hung).
    const html = shell.replace(
      "</body>",
      () => `<script id="first" type="application/json">${json}</script></body>`,
    );

    return new Response(Bun.gzipSync(html), {
      headers: {
        "content-type": "text/html;charset=utf-8",
        "content-encoding": "gzip",
        vary: "accept-encoding",
        "cache-control": "no-store",
      },
    });
  },
});

/**
 * The first page of a screen that is no chat: no chat's items, whatever its query says. A route's input is its query and
 * its path; a file opened full keeps the chat it came from in its query (?agent=, its way back), and the page would
 * wait on that chat's read for items it does not draw (b-first-rest).
 */
export const firstScreen = operation({
  label: "first.screen",
  input: z.object({}),
  depends: { firstPage },
  run: ({ firstPage }) => firstPage.run({ input: {} }),
});

/** The app's screens, as the server answers them: each with its first data. */
export const screens = {
  "GET /": firstPage,
  "GET /m/{project}/{slug}": firstPage,
  "GET /queue": firstPage,
  "GET /asks": firstPage,
  "GET /agents": firstPage,
  // before {agent}: the archived agents' page is no chat, and the daemon has no agent named "archived"
  "GET /agents/archived": firstPage,
  "GET /agents/{agent}": firstPage,
  "GET /accounts": firstPage,
  "GET /accounts/{login}": firstPage,
  "GET /harnesses": firstPage,
  "GET /harnesses/{id}": firstPage,
  "GET /engines": firstPage,
  "GET /settings": firstPage,
  "GET /settings/plugins/{plugin}/{screen}": firstPage,
  "GET /plugins/{plugin}/{screen}": firstPage,
  "GET /tinker": firstPage,
  // a direct terminal link, cold: its frame draws at once, not the splash till the socket opens (b-term-start)
  "GET /terminals": firstPage,
  "GET /terminals/{terminal}": firstPage,
  "GET /workspaces/{space}/terminals": firstPage,
  // the other direct links, cold, the same way (b-first-rest); a chat on no mission carries its newest items
  "GET /workspaces": firstScreen,
  "GET /workspaces/{space}/files": firstScreen,
  "GET /workspaces/{space}/file": firstScreen,
  "GET /chats": firstScreen,
  "GET /chats/{agent}": firstPage,
  "GET /hosts/{server}": firstScreen,
} as const;

/** The same screens as Bun route patterns, so they reach the route table before the static page. */
export const screenPaths = [
  "/",
  "/m/:project/:slug",
  "/queue",
  "/asks",
  "/agents",
  "/agents/archived",
  "/agents/:agent",
  "/accounts",
  "/accounts/:login",
  "/harnesses",
  "/harnesses/:id",
  "/engines",
  "/settings",
  "/settings/plugins/:plugin/:screen",
  "/plugins/:plugin/:screen",
  "/tinker",
  "/terminals",
  "/terminals/:terminal",
  "/workspaces/:space/terminals",
  "/workspaces",
  "/workspaces/:space/files",
  "/workspaces/:space/file",
  "/chats",
  "/chats/:agent",
  "/hosts/:server",
];

/** The built page the screens are made from. */
export const firstData = capsule({ label: "first", config: { shell: shell.required } });
