import { useRouter } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { createContext, use, type ReactNode } from "react";

import { bridge } from "./bridge";
import { agents } from "./chat";
import { openFile } from "./files";
import { homes } from "./homes";
import { hostList, hostViews } from "./hosts";
import { openSubagent, subagents } from "./subagents";

const NO_WORKSPACE = "no workspace to open it in";

// The links Paseo makes or opens, each to the Mission page that shows the same thing (the human, 12-16: "the current
// mission doesn't handle all of the link meant to be opened by paseo, for example, link to open subagent view, or
// terminal view etc"). Paseo's forms, from @getpaseo/protocol (internal-link.js, link-classification.js) and the routes
// of its app (its web app's route files under h/[serverId]/ and settings/):
// - paseo://h/<server>/agent/<id>, and the web app's /h/<server>/agent/<id>: an agent's chat
// - paseo://h/<server>/workspace/<id>[?open=agent:|terminal:|file:|draft:|setup:]: a workspace, with a tab open in it
//   (a workspace id that is not plain is "b64_" and base64url; a file path is base64url)
// - paseo://h/<server>[/sessions|/settings|/open-project|/plugin/<plugin>/<surface>], paseo://settings[/<section>],
//   paseo://sessions, paseo://schedules, paseo://open-project, paseo://new, paseo://pair#offer=... (a host to add)
// - what an agent prints: a file path (from its folder, or absolute, with :line or #L12), a file: URL
// Paseo opens a provider's sub-agent in a pane, with no route; its id in an agent link opens its panel here.

/**
 * Where a link goes in Mission: a route, a sub-agent's panel over its lead's chat, a file of the agent's workspace in a
 * panel over its chat (at `line`, 0 for none; `to` is its own page), the browser's, or nowhere (why).
 */
export type Place =
  | { kind: "route"; to: string }
  | { kind: "subagent"; agent: string; id: string; to: string }
  | {
      kind: "file";
      agent: string;
      space: string;
      host: string;
      path: string;
      line: number;
      to: string;
    }
  | { kind: "web" }
  | { kind: "none"; note: string };

/** Mission's own first path parts: a link to one is Mission's page. */
const missionRoots = new Set([
  "",
  "m",
  "agents",
  "workspaces",
  "terminals",
  "hosts",
  "chats",
  "plugins",
  "tinker",
]);

/**
 * A bare name and its line ("Makefile:12", "README:3:1", "Makefile:12-20"): a file, not a scheme. A scheme a link of
 * digits can have (tel:, sms:, mailto:, irc:, xmpp:), a host and its port (localhost:3000) or a script's stays a
 * scheme.
 */
export const nameLine =
  /^(?!(?:tel|sms|fax|mailto|irc|ircs|xmpp|localhost|javascript|vbscript|data|blob):)[a-z0-9_][\w.-]*:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/i;

/** What a link is, by how it starts; the first that matches. "a.ts:12" has no scheme: a dot is in it. */
const kinds: readonly (readonly [RegExp, string])[] = [
  [/^(#|\?|\/\/|$)/, "web"],
  [/^paseo:/i, "paseo"],
  [/^file:/i, "file"],
  [/^https?:/i, "http"],
  [nameLine, "name"],
  [/^[a-z][a-z0-9+-]*:/i, "web"],
  [/^\//, "path"],
];

/** A line an agent names after a file: `:12`, `:12:3`, `:12-20`, `#L12`, `#L12-L20`. */
const lineMark = /(?:#L\d+.*|:\d+(?::\d+)?(?:-\d+(?::\d+)?)?)$/;

/** Paseo's text as its app writes it in a route: a part of a path, a search, base64url. */
export const linkText = resource({
  label: "paseo.links.text",
  factory: () => ({
    /** A part of a path, decoded; one that does not decode stays as written. */
    decode: (part: string) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    },
    /**
     * A search of these values, the empty ones left out. A value the router would read as JSON ("123", "true") is
     * quoted, as TanStack Router writes it (its stringifySearch), so it reads back as the same text.
     */
    search: (values: Readonly<Record<string, string>>) => {
      const search = new URLSearchParams(
        Object.entries(values)
          .filter(([, value]) => value)
          .map(([key, value]) => {
            try {
              JSON.parse(value);
              return [key, JSON.stringify(value)];
            } catch {
              return [key, value];
            }
          }),
      ).toString();
      return search ? `?${search}` : "";
    },
    /**
     * A file's path from its agent's folder, cleaned ("./" parts go); null when it climbs out ("..") or is still
     * absolute ("//etc/passwd" less one "/"). Checked after every decode.
     */
    inside: (path: string) => {
      const parts = path.split(/[/\\]/);
      if (/^([/\\]|[a-z]:)/i.test(path) || parts.includes("..")) return null;

      return parts.filter((part) => part !== "" && part !== ".").join("/") || null;
    },
    /** A URL's hash when it names a line ("#L12"), for the file; any other hash ("#top") is no part of a file. */
    lineHash: (hash: string) => (/^#L\d/.test(hash) ? hash : ""),
    /** The line a mark at the end of a file's name names (the first of a range); 0 when it has none. */
    line: (named: string) => Number(/\d+/.exec(lineMark.exec(named)?.[0] ?? "")?.[0] ?? 0),
    /** Paseo's base64url text, read; null when it is not one (it must write back the same). */
    unb64: (text: string) => {
      try {
        const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (one) =>
          one.charCodeAt(0),
        );
        const read = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const again = btoa(String.fromCodePoint(...new TextEncoder().encode(read)))
          .replaceAll("+", "-")
          .replaceAll("/", "_")
          .replace(/=+$/, "");
        return again === text ? read : null;
      } catch {
        return null;
      }
    },
  }),
});

/**
 * Where each link Paseo makes or opens goes in Mission, from the chat of `from` (its workspace for a file, its
 * sub-agents for an agent link); `origin` is Mission's own address. It reads the agents, their hosts and the
 * sub-agents (and each host's agents, from its view) as they are when it is called. A file's name starts from
 * `folder` when it is given: a sub-agent's own, in its lead's.
 */
export const paseoLinks = resource({
  label: "paseo.links",
  depends: {
    agents: agents.controller,
    leads: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
    homes: homes.controller,
    hosts: hostList.controller,
    subs: subagents.controller,
    text: linkText,
    views: hostViews.controller,
  },
  factory: ({ agents, doers, homes, hosts, leads, subs, text, views }) => {
    const enc = encodeURIComponent;

    /** A server that is another host of the daemon's (one this daemon is not). */
    const far = (server: string) =>
      hosts.get().hosts.some((one) => one.serverId === server) ||
      Object.values(homes.get()).includes(server);

    /** The host an agent lives on, "" for this daemon (an own key only: "constructor" is no agent's). */
    const hostOf = (agent: string) =>
      Object.hasOwn(homes.get(), agent) ? (homes.get()[agent] ?? "") : "";

    /** A Mission path's search with a host added after its own values, which stay as written. */
    const hostAdded = (search: string, host: string) => {
      const added = text.search({ host }).slice(1);
      return search ? `${search}&${added}` : `?${added}`;
    };

    /** A host's page; this daemon's: its agents. */
    const homeOf = (server: string) => (far(server) ? `/hosts/${enc(server)}` : "/agents");

    /** An agent's chat: here, or through its host. */
    const chatOf = (agent: string, server: string) =>
      far(server) ? `/hosts/${enc(server)}/a/${enc(agent)}` : `/agents/${enc(agent)}`;

    /** An agent link: its chat; an id Mission knows as a sub-agent, its panel over its lead's chat. */
    const agentPlace = (id: string, server: string): Place => {
      const lead = agents.get().some((one) => one.id === id)
        ? undefined
        : [...subs.get()].find((one) => one.id === id);
      if (!lead) return { kind: "route", to: chatOf(id, server) };

      const to = chatOf(lead.agent, hostOf(lead.agent));
      return { kind: "subagent", agent: lead.agent, id, to };
    };

    /** A workspace id as Paseo's route writes it: plain, "b64_" and base64url, or (older) a path in base64url. */
    const spaceOf = (part: string) => {
      const id = text.decode(part);
      if (id.startsWith("b64_")) return text.unb64(id.slice(4)) ?? id;

      const path = text.unb64(id);
      return path?.includes("/") ? path : id;
    };

    /** A workspace link: the tab its `open` names (`<kind>:<id>`), else the workspace's files. */
    const spacePlace = (part: string, server: string, open: string): Place => {
      const space = spaceOf(part);
      // Keep the explicit server even before hosts load. The bridge and Paseo recognize their own id.
      const host = server;
      const [kind, ...rest] = open.split(":");
      const id = rest.join(":");

      const files = `/workspaces/${enc(space)}/files${text.search({ host })}`;
      const tabs: Readonly<Record<string, () => Place>> = {
        agent: () => agentPlace(id, server),
        terminal: () => ({
          kind: "route",
          to: `/terminals/${enc(id)}${text.search({ space, host })}`,
        }),
        file: () => {
          const read = text.unb64(id);
          const path = read === null ? null : text.inside(read);
          if (read !== null && path === null) {
            return { kind: "none", note: "outside this agent's workspace" };
          }

          const to = path ? `/workspaces/${enc(space)}/file${text.search({ path, host })}` : files;
          return { kind: "route", to };
        },
      };

      // an own key only: "?open=constructor:x" or "__proto__:x" is no tab
      const tab = id && kind && Object.hasOwn(tabs, kind) ? tabs[kind] : undefined;
      // a draft or a setup tab: Mission has neither; the workspace's files
      return tab ? tab() : { kind: "route", to: files };
    };

    /** A group of a route's match, decoded. */
    const group = (match: RegExpExecArray, at: number) => text.decode(match[at] ?? "");

    /** Paseo's routes, as its app has them (the path, still encoded), each with its Mission place. */
    const routes: readonly {
      path: RegExp;
      place: Place | ((match: RegExpExecArray, open: string) => Place);
    }[] = [
      {
        path: /^\/h\/([^/]+)\/?$/,
        place: (match) => ({ kind: "route", to: homeOf(group(match, 1)) }),
      },
      {
        path: /^\/h\/([^/]+)\/sessions\/?$/,
        place: (match) => ({ kind: "route", to: homeOf(group(match, 1)) }),
      },
      {
        path: /^\/h\/([^/]+)\/settings\/?$/,
        place: (match) => ({
          kind: "route",
          to: far(group(match, 1)) ? homeOf(group(match, 1)) : "/settings",
        }),
      },
      {
        path: /^\/h\/[^/]+\/open-project\/?$/,
        place: { kind: "route", to: "/workspaces" },
      },
      {
        path: /^\/h\/([^/]+)\/agent\/([^/]+)\/?$/,
        place: (match) => agentPlace(group(match, 2), group(match, 1)),
      },
      {
        path: /^\/h\/([^/]+)\/workspace\/([^/]+)\/?$/,
        place: (match, open) => spacePlace(match[2] ?? "", group(match, 1), open),
      },
      {
        path: /^\/h\/[^/]+\/plugin\/([^/]+)\/([^/]+)\/?$/,
        place: (match) => ({
          kind: "route",
          to: `/plugins/${enc(group(match, 1))}/${enc(group(match, 2))}`,
        }),
      },
      {
        path: /^\/h\/[^/]+\/plugin\//,
        place: { kind: "none", note: "a plugin's part Mission has no page for" },
      },
      {
        path: /^\/settings\/(?:hosts\/[^/]+\/)?plugins\/([^/]+)\/([^/]+)\/?$/,
        place: (match) => ({
          kind: "route",
          to: `/settings/plugins/${enc(group(match, 1))}/${enc(group(match, 2))}`,
        }),
      },
      {
        path: /^\/settings\/(?:device-)?hosts\/([^/]+)/,
        place: (match) => ({
          kind: "route",
          to: far(group(match, 1)) ? homeOf(group(match, 1)) : "/settings",
        }),
      },
      { path: /^\/settings(\/|$)/, place: { kind: "route", to: "/settings" } },
      {
        path: /^\/schedules\/?$/,
        place: { kind: "none", note: "Mission has no schedules screen" },
      },
      { path: /^\/(sessions|new|welcome)?\/?$/, place: { kind: "route", to: "/agents" } },
      { path: /^\/open-project\/?$/, place: { kind: "route", to: "/workspaces" } },
    ];

    /** A route of Paseo's app (its path, still encoded, and its search); null when Paseo has no such route. */
    const paseoPlace = (path: string, search: string): Place | null => {
      const open = new URLSearchParams(search).get("open") ?? "";
      for (const route of routes) {
        const match = route.path.exec(path);
        if (!match) continue;

        return typeof route.place === "function" ? route.place(match, open) : route.place;
      }
      return null;
    };

    /** Wait for the linked workspace. Home can have an unrelated agent with the same id. */
    const agentOf = (id: string, host: string) => {
      if (!host) return agents.get().find((agent) => agent.id === id);

      const lead = [...leads.get(), ...doers.get()].find(
        (one) => one.server === host && one.agent.id === id,
      );
      const theirs = Object.hasOwn(views.get(), host) ? (views.get()[host]?.agents ?? []) : [];
      return lead?.agent ?? theirs.find((agent) => agent.id === id);
    };

    /**
     * A file an agent names: in its workspace, the path from the agent's folder, at the line its mark names (the first
     * of a range); as Paseo's app does it, beside the chat, and its own page (`to`) for a new tab.
     */
    const filePlace = (raw: string, from: string, folder: string): Place => {
      const host = hostOf(from);
      const one = agentOf(from, host);
      if (!one?.workspaceId) return { kind: "none", note: NO_WORKSPACE };

      // a query string after its name ("a.ts?x") is no part of the file; a folder with a trailing slash is the same folder
      // cut before the decode: an encoded "?" (%3F) is part of the name
      const named = text.decode(raw.replace(/\?[^#]*/, ""));
      const bare = named.replace(lineMark, "");
      const line = text.line(named);
      const cwd = one.cwd.replace(/\/+$/, "");
      // a name starts from the folder it was said in: a sub-agent's own (its worktree, in its lead's), else the agent's
      const base = folder.replace(/\/+$/, "") || cwd;
      const full = bare.startsWith("/") ? bare : `${base}/${bare}`;
      const under = full.startsWith(`${cwd}/`) ? full.slice(cwd.length + 1) : full;
      const path = text.inside(under);
      if (!path) return { kind: "none", note: "outside this agent's workspace" };

      const space = one.workspaceId;
      // its own page at its line too (a new tab, a chat with no panel); a plain number, as the router writes one
      const at = line ? `&line=${line}` : "";
      const to = `/workspaces/${enc(space)}/file${text.search({ path, host })}${at}`;
      return { kind: "file", agent: from, space, host, path, line, to };
    };

    const missionPlace = (top: string, url: URL, from: string): Place => {
      // File and terminal links inherit the chat host unless they name their own.
      const scoped = top === "terminals" || /^\/workspaces\/[^/]+\/files?\/?$/.test(url.pathname);
      const away = scoped && !url.searchParams.get("host") ? hostOf(from) : "";
      return {
        kind: "route",
        to: url.pathname + (away ? hostAdded(url.search, away) : url.search),
      };
    };

    /** A path on Mission's own address: Mission's page, Paseo's route, or a file. */
    const pathPlace = (raw: string, url: URL, from: string, folder: string): Place => {
      // "//evil.com/x" as a path is another site's address, never a route of Mission's
      if (url.pathname.startsWith("//")) return { kind: "web" };

      const top = url.pathname.split("/")[1] ?? "";
      // the queue and Asks are gone: the missions show what waits (routes.tsx)
      if (/^\/(queue|asks)\/?$/.test(url.pathname)) return { kind: "route", to: "/#missions" };
      if (missionRoots.has(top)) return missionPlace(top, url, from);

      return paseoPlace(url.pathname, url.search) ?? filePlace(raw, from, folder);
    };

    /** A web address: Mission's own, Paseo's web app (a pairing link: Settings, where a host is added), or the web's. */
    const webPlace = (url: URL, from: string, origin: string, folder: string): Place => {
      const own = url.pathname + text.lineHash(url.hash);
      if (url.origin === origin) return pathPlace(own, url, from, folder);
      if (url.hostname !== "app.paseo.sh") return { kind: "web" };
      if (/^#(offer|connect)=/.test(url.hash)) return { kind: "route", to: "/settings" };

      return paseoPlace(url.pathname, url.search) ?? { kind: "web" };
    };

    /** A paseo: link: its host is the route's first part; the desktop app's own pages and a pairing have no route. */
    const deepPlace = (url: URL): Place => {
      const top = url.hostname.toLowerCase();
      if (top === "app") return { kind: "none", note: "a link inside Paseo's desktop app" };
      if (top === "pair") return { kind: "route", to: "/settings" };

      const place = paseoPlace(`/${top}${url.pathname}`, url.search);
      return place ?? { kind: "none", note: "a Paseo link Mission does not know" };
    };

    return {
      /** An agent by its id, and the host it lives on ("" for this daemon); none when Mission does not have it yet. */
      agent: (id: string) => {
        const host = hostOf(id);
        const agent = agentOf(id, host);
        return agent && { agent, host };
      },
      filePlace,
      place: (href: string, from: string, origin: string, folder = ""): Place => {
        const kind = kinds.find(([pattern]) => pattern.test(href))?.[1] ?? "name";
        const by: Readonly<Record<string, () => Place>> = {
          paseo: () => deepPlace(new URL(href)),
          file: () => {
            const url = new URL(href);
            return filePlace(url.pathname + text.lineHash(url.hash), from, folder);
          },
          http: () => webPlace(new URL(href), from, origin, folder),
          path: () => pathPlace(href, new URL(href, origin), from, folder),
          name: () => filePlace(href, from, folder),
        };
        try {
          return by[kind]?.() ?? { kind: "web" };
        } catch {
          // a link the URL parser refuses: the browser's, as it was
          return { kind: "web" };
        }
      },
    };
  },
});

/** The agent whose chat draws the links inside: a file link opens in its workspace, a sub-agent's over its chat. */
export const LinkFrom = createContext("");
/** The message dates a printed road whose header omits the year. */
export const ReportTime = createContext("");

/** The folder the links inside were said in, when it is not their agent's: a sub-agent's own worktree; "" for none. */
export const LinkFolder = createContext("");

/** Whether the chat around the links has a file panel (chat-screen.tsx): a file link opens there, else on its page. */
export const FilePanelHere = createContext(false);

/** Resolve both original and pasted picture URLs at the image or link, including in plain human messages. */
export function AttachmentUrl({
  agent,
  url,
  children,
}: {
  agent: string;
  url: string;
  children: (url: string) => ReactNode;
}) {
  const host = useData(homes, (byId) => (Object.hasOwn(byId, agent) ? byId[agent] : undefined));
  if (!host) return <>{children(url)}</>;
  const own = url.startsWith(location.origin + "/") ? url.slice(location.origin.length) : url;
  if (!own.startsWith("/api/attachment?")) return <>{children(url)}</>;

  const target = new URL(own, location.origin);
  if (target.searchParams.get("host")) return <>{children(url)}</>;
  target.searchParams.set("host", host);
  return <>{children(target.pathname + target.search + target.hash)}</>;
}

/**
 * A link in a chat. One for the web outside Mission and Paseo opens in a new tab; one Paseo would open in its app opens
 * the Mission page that shows the same thing, in the tab (its href is that page, for a new tab too); one Mission has no
 * page for is no link, and says why beside its words.
 */
export function ChatLink({ href, children }: { href?: string; children?: ReactNode }) {
  const agent = use(LinkFrom);
  // a link react-markdown dropped (javascript:, tel:): its words only, no link to this page
  if (!href) return <>{children}</>;

  // Mission's own address, as a path; its server's own files (a picture Paseo kept, through /api/attachment) and the web
  // outside Mission and Paseo open in a new tab, as before
  const own = href.startsWith(`${location.origin}/`) ? href.slice(location.origin.length) : href;
  const external = (url: string) => (
    <a href={url} target={url.startsWith("#") ? undefined : "_blank"} rel="noreferrer noopener">
      {children}
    </a>
  );
  if (agent && own.startsWith("/api/attachment?")) {
    return (
      <AttachmentUrl agent={agent} url={href}>
        {external}
      </AttachmentUrl>
    );
  }
  const web =
    own.startsWith("/api/") ||
    (/^(https?:|mailto:|tel:|#)/i.test(own) && !/^https:\/\/app\.paseo\.sh([/?#]|$)/i.test(own));
  return web ? external(href) : <PaseoLink href={href}>{children}</PaseoLink>;
}

/**
 * What a person writes as a link in plain text: a markdown link (`[words](href)`, its href with one level of paired
 * parentheses, as Wikipedia's "Rust_(programming_language)"), or a bare address (http, https, paseo), up to the next
 * space; its end is trimmed after (typedLinks: the stops, and a ) that pairs no (, GitHub's autolink rule). Each
 * part is bounded (words 300, with no [ in them; href 2000), so a long text with an unclosed "[" or "(" reads in linear time.
 */
const inline =
  /(^ {0,3}(`{3,}(?!`)|~{3,}(?!~))[^\n]*\n[\s\S]*?(?:^ {0,3}\2[ \t]*$|(?![\s\S])))|\[([^[\]\n]{1,300})\]\(((?:[^()\s]|\([^()\s]{0,2000}\)){1,2000})\)|((?:https?|paseo):\/\/[^\s<>]+)/gim;

/**
 * The places a link in a person's text may go: the web, Paseo's, mail, or Mission's own pages; no script, and no
 * "//host" or "/\host" (a browser reads both as another site).
 */
const safe = /^(?:https?:\/\/|paseo:\/\/|mailto:|\/(?![/\\]))/i;

/**
 * A bare address, its end given back to the sentence: the stops at its end, then a ) that pairs no ( (more close than
 * open), again until neither is there. Counted once, walked back once, cut once: linear in its length.
 */
export const bareEnds = resource({
  label: "paseo.links.bareEnds",
  factory: () => ({
    trim: (url = "") => {
      const opens = url.split("(").length - 1;
      let closes = url.split(")").length - 1;
      let end = url.length;
      for (;;) {
        while (end > 0 && `.,;:!?'"]`.includes(url.charAt(end - 1))) end--;
        if (url.charAt(end - 1) !== ")" || closes <= opens) break;

        end--;
        closes--;
      }

      return url.slice(0, end);
    },
  }),
});

/** A piece of a person's text: words as written (`href` ""), or a link's words and where it goes. */
export type Piece = { text: string; href: string };

/** A person's text cut into its words and its links (inline, safe); a resource, so it reads without a page. */
export const typedLinks = resource({
  label: "paseo.links.typed",
  depends: { ends: bareEnds },
  factory: ({ ends }) => {
    return {
      pieces: (text: string): Piece[] => {
        const pieces: Piece[] = [];
        let from = 0;
        const prose = (until: number) => {
          pieces.push({ text: text.slice(from, until), href: "" });
        };
        for (const match of text.matchAll(inline)) {
          const [found, fence, , words, written, bare] = match;
          prose(match.index);
          if (fence) {
            pieces.push({ text: fence, href: "" });
            from = match.index + fence.length;
            continue;
          }

          const href = written ? written : ends.trim(bare);
          const whole = written ? found : href;

          // a bare address trimmed down to its scheme alone ("see http://...") is no link
          const link = safe.test(href) && !/^[a-z]+:\/\/$/i.test(href);
          pieces.push(link ? { text: words ?? href, href } : { text: whole, href: "" });
          from = match.index + whole.length;
        }

        prose(text.length);
        return pieces;
      },
    };
  },
});

/**
 * A person's own text in a chat (the human, 12-16: "user post content sometime goes with link, render it as well"):
 * its links as a reply's (ChatLink), the rest as written, not as markdown. A markdown link to anywhere else (a script)
 * stays its text.
 */
export function LinkedText({ text, printed = false }: { text: string; printed?: boolean }) {
  const pieces = useResource(typedLinks).pieces(text);
  return (
    <>
      {pieces.map((one, at) =>
        one.href && !(printed && one.href.endsWith("…")) ? (
          <ChatLink key={at} href={one.href}>
            {one.text}
          </ChatLink>
        ) : (
          one.text
        ),
      )}
    </>
  );
}

/** A link Paseo makes or opens, to its place in Mission. */
function PaseoLink({ href, children }: { href: string; children?: ReactNode }) {
  const from = use(LinkFrom);
  const folder = use(LinkFolder);
  // The route can show a reply while its host is still reading the workspace.
  const server = useData(homes, (all) => all[from]);
  const workspace = useData(hostViews, (views) => {
    if (!server) return "";
    const view = views[server];
    if (!view || (view.state === "loading" && !view.read)) return null;

    const row = view.agents.find((one) => one.id === from);
    return row ? row.workspaceId + "\n" + row.cwd : "";
  });
  const place = useResource(paseoLinks).place(href, from, location.origin, folder);
  const router = useRouter();
  const open = useRun(openSubagent);
  const beside = use(FilePanelHere);
  const show = useRun(openFile);

  switch (place.kind) {
    case "web":
      return (
        <a href={href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    case "none":
      if (workspace === null && place.note === NO_WORKSPACE) return <span>{children}</span>;
      return (
        <span data-link-note>
          {children} <span className="text-xs text-muted-foreground">({place.note})</span>
        </span>
      );
    case "route":
      return (
        <a
          href={place.to}
          onClick={(event) => {
            // a new tab or window, as the browser does it: the href is Mission's page
            const tab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
            if (event.button || tab) return;

            event.preventDefault();
            router.history.push(place.to);
          }}
        >
          {children}
        </a>
      );
    case "file":
      return (
        <a
          href={place.to}
          onClick={(event) => {
            // a new tab or window, as the browser does it: the href is the file's own page
            const tab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
            if (event.button || tab) return;

            event.preventDefault();
            if (!beside) {
              router.history.push(place.to);
              return;
            }

            const { agent, space, host, path, line } = place;
            show.run({ input: { agent, space, host, path, line } });
          }}
        >
          {children}
        </a>
      );
    case "subagent":
      return (
        <a
          href={place.to}
          onClick={(event) => {
            // a new tab or window, as the browser does it: the href is its lead's chat
            const tab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
            if (event.button || tab) return;

            event.preventDefault();
            if (place.agent !== from) router.history.push(place.to);

            open.run({ input: { agent: place.agent, id: place.id } });
          }}
        >
          {children}
        </a>
      );
  }
}
