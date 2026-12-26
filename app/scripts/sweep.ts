// The sweep: a scripted, read-only pass over the live app on a phone and a desktop, to find bugs a person would meet.
// Per viewport: open the board, switch between missions (the menu, the recents), scroll a long chat, open and shut a
// steps fold and a sub-agent card (and its side panel), the brief, the New mission dialog (shut, never started), a
// row's held menu (shut with Escape, no command), offline and back, and tooltips hovered and left fast; then the brief's
// Commits (one commit's files and a diff, shut), a workspace's files (a folder, a subfolder, a file), a host's page, a
// host agent's chat (scrolled, a fold opened and shut) and a host workspace's files; then the agents (one chat), the
// archived agents and the workspaces (one's files); Settings and each plugin settings screen, with no secret in clear.
// It never writes: no mission made, no message sent, no lead started or stopped, no ask or permit answered, no command.
// The click script alone does not hold that: the relay below lets through only reads (see "Read only").
// Per step it records console errors and warnings, page errors, failed and 4xx/5xx requests, the layout shift (summed),
// the largest move a reader sees in a chat (visibleMove), long tasks over 100 ms, and a screenshot; it writes one JSON report, and exits 1 when a step failed or a frame was
// dropped.
// The app's address is a machine fact: SWEEP_URL, else the "mission" target's origin in the bench's config file.
// Reached at the server's own address (behind the sign-in proxy), the page goes through a relay on 127.0.0.1 that gives
// the public origin the server expects (SWEEP_ORIGIN, else the config's public-origin file) as each request's Origin.
// --direct opens the address as it is, with no relay (and so no read-only guard: the click script alone).
//   SWEEP_URL=<origin> SWEEP_OUT=<dir> bun scripts/sweep.ts [--config <file>] [--only phone|desktop] [--direct]
//   [--agent <id>] (the agents step opens this agent's chat, not the first)
// SWEEP_OUT defaults to a new dir under the system's temp dir; inside the repo use .sweep/ (ignored by git).
import { mkdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";

import {
  chromium,
  devices,
  type BrowserContext,
  type CDPSession,
  type Locator,
  type Page,
} from "playwright";
import { z } from "zod";

import { widgetRead } from "./sweep-guard";
import { frameMove } from "./sweep-move";
import { MARKER, pruneSweeps } from "./sweep-prune";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const configHome = process.env.XDG_CONFIG_HOME ?? homedir() + "/.config";
const config = flag("config", configHome + "/mission/bench.json");
const originFile = configHome + "/mission/public-origin";
const direct = process.argv.includes("--direct");

/** The live app's origin: the env, else the bench's "mission" target. */
const origin = async () => {
  if (process.env.SWEEP_URL) return new URL(process.env.SWEEP_URL).origin;

  const file = Bun.file(config);
  if (!(await file.exists())) {
    throw new Error(
      "no SWEEP_URL, and no bench config at " + config + " (or give --config <file>)",
    );
  }

  const targets = z
    .object({ targets: z.array(z.object({ name: z.string(), url: z.string() })) })
    .parse(await file.json()).targets;
  const mission = targets.find((one) => one.name === "mission");
  if (!mission) throw new Error("no SWEEP_URL, and no mission target in " + config);
  return new URL(mission.url).origin;
};

const base = await origin();

/** The origin the server checks (it refuses a live link from any other): the env, else the config file; none is an error. */
const publicOf = async () => {
  if (process.env.SWEEP_ORIGIN) return new URL(process.env.SWEEP_ORIGIN).origin;

  const file = Bun.file(originFile);
  const text = (await file.exists()) ? (await file.text()).trim() : "";
  if (!text) {
    throw new Error(
      "no public origin: set SWEEP_ORIGIN or write it in " + originFile + ", or run with --direct",
    );
  }

  return new URL(text).origin;
};

const publicOrigin = direct ? "" : await publicOf();

// Read only. The relay answers 405 to any method but GET and HEAD. The page's own telemetry (POST /api/telemetry) is
// answered 202 by the relay and never sent on, so the live server gets no write from it. On the live link, each call the
// page sends is checked against the reads below; any other is dropped, said in the report, and the run exits 1.

/** The live cells the page follows; each also has its ".ask". */
const cells = new Set([
  "build",
  "order",
  "reach",
  "agents",
  "missions",
  "labels",
  "inspectAsks",
  "workspaces",
  "faults",
  // the terminals' owners (src/terms/contract.ts), served from terminals.jsonl: mission/terminal, live 12-16 0806
  "termOwners",
  // the leads on linked hosts (src/paseo/far.ts), watched by the server through each host's route: a07eb0c, 12-16
  "farLeads",
  // each linked host's reach, by its names (src/paseo/far.ts farReach), watched like farLeads: xr-s8, live 12-22 0013
  "farReach",
  // each linked host's doers (role=doer), watched beside farLeads (src/paseo/far.ts): 9b062159, live 12-22 0644
  "farDoers",
]);

/** The calls that only read. */
const reads = new Set([
  "board.read",
  // Engines and its Auto compacting rows: the config file, the daemon's agents, usage and providers; nothing written
  // (src/paseo/engines.server.ts, compact.server.ts). Each is counted in the relay tally, so a sweep says how many went.
  "engines.read",
  "strategy.read",
  "compact.read",
  "mission.read",
  "mission.page",
  "projects.read",
  "agent.timeline",
  "agent.follow",
  "host.read",
  "terminal.follow",
  // a host's agents, as a watch: Paseo's own list of them, told as it changes
  "host.agents",
  // a workspace's file, read whole (Paseo's readFile): its text, or what it is
  "file.read",
  // Settings' profiles (profiles.server.ts): the daemon's getProvidersSnapshot and getDaemonConfig, and per profile
  // `claude auth status --json` or `codex login status`; each only says, none signs in or out or writes
  "profiles.read",
  // the socket's ping (src/shell/wake.ts): the server answers "pong" and does nothing else; dropped, the tab resets
  // its socket every 20 s, which is not what a human's tab sees
  "link.ping",
  // Accounts as logins and the harness list (account-book.server.ts, harness.server.ts; mission/horrible-account, live
  // 12-22 0543): no token spend, no account change. accounts.book and accounts.follow write only the caches of the list
  // (the logins seen, with hashed keys, and the last list); accounts.probe, add, retire, move and harness.set stay out
  "accounts.book",
  "accounts.follow",
  "harness.read",
]);

/** What "daemon.observe" may watch: the daemon's lists and events, never a plugin's own calls (observePluginRpc). */
const daemonWatches = new Set([
  "observeAgents",
  "observeWorkspaces",
  "observeEvents",
  "observeAgentBackgroundWork",
  "observeTerminals",
]);

/** The daemon's methods that only read, for "daemon.call". */
const daemonReads = new Set([
  "listAgents",
  "listHosts",
  // the daemon's config, read (account-add.server.ts configAt; Settings' profiles read it too): nothing written
  "getDaemonConfig",
  "listCommands",
  "listAvailableProviders",
  "listProviderSubagents",
  // the jobs list's read (p-jobs, 12-16): an agent's background work
  "listAgentBackgroundWork",
  "listProviderModels",
  "listTerminals",
  "fetchAgent",
  "fetchAgents",
  "fetchAgentHistory",
  "fetchAgentTimeline",
  "fetchProviderSubagentTimeline",
  "fetchRecentProviderSessions",
  "searchAgentTimeline",
  "getDirectorySuggestions",
  "getCheckoutDiff",
  // a folder's entries; a workspace's commits; a file's diff in one commit (git log, git show): each reads only
  "listDirectory",
  "listCheckoutCommits",
  "getCommitFileDiff",
  // a getter of the client's last server info, cached on the server's side: no message goes to the daemon
  "getLastServerInfoMessage",
  // plugin.list.request and plugin.catalog.get.request: reads (the catalog also refreshes the client's bundle cache)
  "listPlugins",
  "getPluginCatalog",
]);

/** One message of a live-link frame: a call (its name, its input as JSON, its meta, w) or the end of one (x). */
const Message = z.looseObject({
  i: z.number(),
  a: z.optional(z.string()),
  t: z.optional(z.string()),
  m: z.optional(z.unknown()),
  w: z.optional(z.unknown()),
  x: z.optional(z.number()),
});

/** JSON read, or undefined when it is not JSON. */
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const DaemonInput = z.looseObject({ method: z.string() });

/** A plugin call's plugin and its RPC's name (only the two names, never its input), so a drop says which one. */
const PluginNames = z.looseObject({ args: z.tuple([z.string(), z.string()], z.unknown()) });

// Only the settings screen's empty preference read can go through the plugin bridge.
const genuiSettings = z.strictObject({
  method: z.literal("invokePluginRpc"),
  args: z.tuple([z.literal("genui"), z.literal("settings.preferences.read"), z.strictObject({})]),
});

/** The daemon's methods each daemon call may use. */
const daemonAllowed = { "daemon.call": daemonReads, "daemon.observe": daemonWatches } as const;

/**
 * Calls that write, named so the drop says so: never on the allowlist. Settings' Add profile writes the daemon's config;
 * a profile's Sign in (and a token's Make one) starts a login terminal on the daemon; Save token keeps a token.
 */
const writes = new Set([
  "profiles.pair",
  "profiles.change",
  "profiles.add",
  "profiles.signin",
  "profiles.token",
  // Accounts (mission/horrible-account): a probe runs a harness on a login; add, move and retire change logins; harness.set
  // and engines.set keep a choice
  "accounts.probe",
  "accounts.add",
  "accounts.move",
  "accounts.retire",
  "harness.set",
  "engines.set",
  "strategy.set",
]);

/**
 * The daemon's methods that write and the app now calls, named so the drop says so: a chat's Purpose box (updateAgent)
 * and the Chats menu's + (createAgent, a real chat). Never on the allowlist.
 */
const daemonWrites = new Set(["updateAgent", "createAgent"]);

/** "write " for a daemon method that writes, else "". */
const writeMark = (method: string) => (daemonWrites.has(method) ? "write " : "");

/** A plugin call must match the exact settings read, including its arguments. */
const daemonRefused = (name: keyof typeof daemonAllowed, input: string) => {
  const daemon = DaemonInput.safeParse(parsed(input));
  if (!daemon.success) return name + " with no method";
  const method = daemon.data.method;
  if (name === "daemon.call" && genuiSettings.safeParse(daemon.data).success) return "";
  const plugin =
    method === "invokePluginRpc" ? PluginNames.safeParse(daemon.data).data?.args : undefined;

  // the page's text: only name characters, and short
  const which = plugin
    ? " " + [plugin[0], plugin[1]].map((one) => one.replace(/[^\w.-]/g, "?").slice(0, 80)).join("/")
    : "";
  return daemonAllowed[name].has(method) ? "" : writeMark(method) + name + " " + method + which;
};

/** Why a call may not go to the server, or "" when it reads only. */
const callRefused = (name: string, input: string) => {
  if (cells.has(name) || cells.has(name.replace(/\.ask$/, "")) || reads.has(name)) return "";
  if (name !== "daemon.call" && name !== "daemon.observe") return "call " + name;
  return daemonRefused(name, input);
};

/** Why a message may not go to the server, or "" when it reads only: a call that reads, or the end of one. */
const refused = (one: z.infer<typeof Message>) => {
  if (one.a !== undefined && writes.has(one.a)) return "write " + one.a;
  if (one.a !== undefined) return callRefused(one.a, one.t ?? "null");
  return one.x === undefined ? "neither a call nor an end" : "";
};

/** What the relay dropped on the live link; any makes the run fail. */
const dropped: string[] = [];

/** A terminal's input: keys (type "input") or its size (type "resize"). */
const TermSent = z.looseObject({ message: z.looseObject({ type: z.string() }) });

/**
 * A terminal's new size, which the page sends on its own as it opens one (terminals.ts, on "ready"; no key pressed): held
 * back as a write is, so the human's terminal keeps its size, but counted in the relay's tally, not as a drop. Keys stay
 * a drop.
 */
const sizeOnly = (one: z.infer<typeof Message>) =>
  one.a === "terminal.input" &&
  TermSent.safeParse(parsed(one.t ?? "null")).data?.message.type === "resize";

/** A GenUI widget's read (scripts/sweep-guard.ts): held and counted by its name, as it may not be read only. */
const heldWidget = (one: { t?: string }) => {
  const read = widgetRead(one.t ?? "null");
  if (read) count("held: " + read + " (widget data unverified)");
  return read !== "";
};

// A view on terminal.follow claims the PTY size before replay. Forward only the fields of a passive probe.
const termProbe = z.object({ terminal: z.string(), server: z.optional(z.string()) });

const passive = (one: z.infer<typeof Message>) => {
  if (one.a !== "terminal.follow") return true;
  const body = parsed(one.t ?? "null");
  const read = termProbe.safeParse(body);
  if (!read.success) {
    dropped.push("invalid terminal.follow");
    return false;
  }

  if (typeof body === "object" && body && "view" in body) count("held: a terminal's initial size");
  one.t = JSON.stringify(read.data);
  return true;
};

/** A frame from the page, as it may go on: its messages that read only, or null for none. */
const allowed = (frame: string) => {
  const calls = z.array(Message).safeParse(parsed(frame));
  if (!calls.success) {
    dropped.push("a frame that is not a list of calls: " + frame.slice(0, 80));
    return null;
  }

  // each kept message is made again from its known fields only: nothing else rides along to the server
  const kept = calls.data
    .filter(passive)
    .filter((one) => {
      if (held(one)) return false;

      const why = refused(one);
      if (!why && (one.a === "engines.read" || one.a === "compact.read")) count("read " + one.a);
      if (why.startsWith("daemon.call invokePluginRpc") && heldWidget(one)) return false;
      if (why) dropped.push(why);
      return !why;
    })
    .map(({ i, a, t, m, w, x }) => ({ i, a, t, m, w, x }));
  return kept.length ? JSON.stringify(kept) : null;
};

/** A message held back and counted, not a drop: a terminal's size, a doer control, or a tab's answer to an inspect ask. */
const held = (one: z.infer<typeof Message>) => {
  if (sizeOnly(one)) {
    count("held: a terminal's size");
    return true;
  }

  // a doer's control (End the doer, Stop its turn, Start, Mode, Model, Effort: src/board doer.run) changes a real doer:
  // held and counted, never sent on, even if a step presses one by mistake
  if (one.a === "doer.run") {
    count("held: doer.run (a doer control)");
    return true;
  }

  // a tab's answer to an inspect ask (src/inspect; mission/reverse-inspector's asks reach every tab, the sweep's too):
  // held and counted, never sent on, so no answer from a sweep tab reaches the asker
  if (one.a !== "inspect.answer") return false;
  count("held: inspect.answer (a sweep tab's answer to an inspect ask)");
  return true;
};

type Relay = { path: string; upstream: WebSocket | null; held: string[] };

/** What the relay saw: each answer's status by path, and the live links (opened, refused, closed and their codes). */
const relayed = new Map<string, number>();

const count = (key: string) => relayed.set(key, (relayed.get(key) ?? 0) + 1);

/** The page's telemetry as the relay takes it (tinker/components/telemetry/delivery.ts writes it): spans and log lines. */
const Stamp = z.optional(z.union([z.string(), z.number()]));

const Attribute = z.looseObject({
  key: z.string(),
  value: z.looseObject({ stringValue: z.optional(z.string()) }),
});

const Span = z.looseObject({
  name: z.optional(z.string()),
  startTimeUnixNano: Stamp,
  endTimeUnixNano: Stamp,
  attributes: z.optional(z.array(Attribute)),
});

const TelemetryBody = z.looseObject({
  traces: z.array(Span),
  logs: z.array(z.looseObject({ msg: z.optional(z.string()) })),
});

/** Records per span name and kind ("span <name> <tinker.kind>") or log message ("log <msg>"): how many, and the spans' summed time in ms. */
type Tally = Map<string, { records: number; ms: number }>;

/** The step's tally, and the whole run's; the relay adds to both, a step starts its own. */
const tallies: { step: Tally; run: Tally } = { step: new Map(), run: new Map() };

const tallyOne = (key: string, ms: number) => {
  for (const tally of [tallies.step, tallies.run]) {
    const was = tally.get(key) ?? { records: 0, ms: 0 };
    tally.set(key, { records: was.records + 1, ms: was.ms + ms });
  }
};

/** A span's time in ms, from its nanosecond stamps; 0 when it has none or one is not a whole number (BigInt would throw). */
const spanMs = (span: z.infer<typeof Span>) => {
  const start = String(span.startTimeUnixNano ?? "");
  const end = String(span.endTimeUnixNano ?? "");
  const whole = /^\d+$/;
  return whole.test(start) && whole.test(end) ? Number(BigInt(end) - BigInt(start)) / 1e6 : 0;
};

/** A span's key: its name, and its Tinker kind (operation, resource, ...) when it has one. */
const spanKey = (span: z.infer<typeof Span>) => {
  const kind = span.attributes?.find((one) => one.key === "tinker.kind")?.value.stringValue;
  return "span " + (span.name ?? "?") + (kind ? " " + kind : "");
};

/** Counts one telemetry body's records; a body that does not read is counted as such. */
const tallyBody = (text: string) => {
  const body = TelemetryBody.safeParse(parsed(text));
  if (!body.success) {
    count("telemetry unread");
    return;
  }

  for (const span of body.data.traces) tallyOne(spanKey(span), spanMs(span));
  for (const line of body.data.logs) tallyOne("log " + (line.msg ?? "?").slice(0, 100), 0);
};

/** The 15 biggest of a tally: records, records a second over `seconds`, and the spans' summed ms. */
const topOf = (tally: Tally, seconds: number) =>
  [...tally.entries()]
    .sort((a, b) => b[1].records - a[1].records)
    .slice(0, 15)
    .map(([name, one]) => ({
      name,
      records: one.records,
      perSecond: Math.round((one.records / Math.max(seconds, 0.001)) * 10) / 10,
      ms: Math.round(one.ms),
    }));

const recordsOf = (tally: Tally) => [...tally.values()].reduce((sum, one) => sum + one.records, 0);

/** A socket to the server with the public origin: Bun's WebSocket takes headers, which the DOM's type does not say. */
const upstreamOf = (path: string) => {
  const made: unknown = Reflect.construct(WebSocket, [
    base.replace(/^http/, "ws") + path,
    { headers: { Origin: publicOrigin } },
  ]);
  if (!(made instanceof WebSocket)) throw new Error("no WebSocket to the server");
  return made;
};

/** A close code a socket may send on: 1000, or 3000 to 4999; any other is said as 1000. */
const closeCode = (code: number) => (code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000);

/** This run's key: only the sweep's browser has it (a cookie), so no other local client can use the relay. */
const token = crypto.randomUUID();

const tokenName = "sweep-token";

/** The cookies a request carries, without the run's key. */
const cookiesOf = (header: string) => {
  const all = header.split(";").map((one) => one.trim());
  return {
    key: all.includes(tokenName + "=" + token),
    rest: all.filter((one) => one && !one.startsWith(tokenName + "=")).join("; "),
  };
};

/** A WebSocket upgrade, whatever the case of its header. */
const upgrading = (request: Request) =>
  request.headers.get("upgrade")?.toLowerCase() === "websocket";

/** The relay's no: 403 to a client without this run's key or an upgrade from another page, 405 to a write. */
const refuse = (request: Request, url: URL, key: boolean, own: string) => {
  if (!key) {
    count("refused: no key");
    return new Response("not this run's browser", { status: 403 });
  }

  const upgrade = upgrading(request);
  // only the app's own page (the relay's own origin, not the Host the request names) opens the live link
  if (upgrade && request.headers.get("origin") !== own) {
    count("refused: upgrade from " + request.headers.get("origin"));
    return new Response("not the app's page", { status: 403 });
  }

  const asked = request.method + " " + url.pathname;
  if (upgrade || /^(GET|HEAD) /.test(asked) || asked === "POST /api/telemetry") return null;

  count("refused: " + request.method + " " + url.pathname);
  return new Response("the sweep only reads", { status: 405 });
};

/** A read sent on to the server, with the public origin; its answer as the page may take it. */
const forward = async (request: Request, url: URL, cookies: string) => {
  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("cookie");
  if (cookies) headers.set("cookie", cookies);
  if (headers.has("origin")) headers.set("origin", publicOrigin);

  const answer = await fetch(base + url.pathname + url.search, {
    method: request.method,
    headers,
    redirect: "manual",
  });
  const where = url.pathname.replace(/\/assets\/.+/, "/assets/*");
  count("http " + request.method + " " + where + " " + answer.status);

  // fetch unpacked the body: its packed length and encoding no longer hold
  const back = new Headers(answer.headers);
  back.delete("content-encoding");
  back.delete("content-length");

  // a redirect to the server or its public origin stays on the relay; a cookie the server sets is said, not kept
  const location = back.get("location");
  if (location) {
    count("redirect to " + new URL(location, url).pathname);
    back.set("location", location.replace(base, url.origin).replace(publicOrigin, url.origin));
  }

  for (const one of answer.headers.getSetCookie()) count("set-cookie " + one.split("=")[0]);
  back.delete("set-cookie");
  return new Response(answer.body, { status: answer.status, headers: back });
};

/**
 * The page opens the app through a relay on 127.0.0.1 (a secure context, so the service worker runs, as it does behind
 * the public https origin): each read and the live link go on to the server with the public origin as their Origin.
 */
const relay = () =>
  Bun.serve<Relay>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request, server) => {
      const url = new URL(request.url);
      const cookies = cookiesOf(request.headers.get("cookie") ?? "");
      const said = refuse(request, url, cookies.key, "http://127.0.0.1:" + server.port);
      if (said) return said;

      if (upgrading(request)) {
        const path = url.pathname + url.search;
        return server.upgrade(request, { data: { path, upstream: null, held: [] } })
          ? undefined
          : new Response("no upgrade", { status: 400 });
      }

      if (request.method === "POST" && url.pathname === "/api/telemetry") {
        count("telemetry kept here");
        tallyBody(await request.text().catch(() => ""));
        return new Response(null, { status: 202 });
      }

      return forward(request, url, cookies.rest);
    },
    websocket: {
      open: (socket) => {
        const upstream = upstreamOf(socket.data.path);
        count("ws asked");
        upstream.binaryType = "arraybuffer";
        socket.data.upstream = upstream;

        upstream.addEventListener("error", () => count("ws error"));

        upstream.addEventListener("open", () => {
          count("ws open");
          for (const one of socket.data.held) upstream.send(one);
          socket.data.held = [];
        });

        upstream.addEventListener("message", (event) => {
          const data: unknown = event.data;
          if (typeof data === "string") socket.send(data);
          else if (data instanceof ArrayBuffer) socket.send(new Uint8Array(data));
        });

        upstream.addEventListener("close", (event) => {
          count("ws closed " + event.code);
          socket.close(closeCode(event.code));
        });
      },
      message: (socket, message) => {
        // the page's calls go on only when they read (allowed); a binary frame is no call the sweep knows
        if (typeof message !== "string") {
          dropped.push("a binary frame");
          return;
        }

        const frame = allowed(message);
        if (frame === null) return;

        const upstream = socket.data.upstream;
        if (upstream && upstream.readyState === WebSocket.OPEN) upstream.send(frame);
        else socket.data.held.push(frame);
      },
      close: (socket) => socket.data.upstream?.close(),
    },
  });

const proxy = direct ? null : relay();
// what the page opens
const app = proxy ? "http://127.0.0.1:" + proxy.port : base;

// outside the repo unless asked, so no run's output is ever committed
const out = process.env.SWEEP_OUT ?? tmpdir() + "/mission-sweep-" + Date.now();
const only = flag("only", "");
// --steps a,b: run only these steps; --profile: a CPU profile of each
const onlySteps = flag("steps", "").split(",").filter(Boolean);
const profiling = process.argv.includes("--profile");

/** The box's load (and, under --steps, the offload slots) at a step's edges: does a long task track it? */
const loadNow = async () => (await Bun.file("/proc/loadavg").text()).trim();

const slotsNow = () => {
  if (onlySteps.length === 0) {
    return "";
  }

  const run = Bun.spawnSync(["offload", "slots"]);
  return run.success ? run.stdout.toString().trim() : "";
};

// the old runs' dirs in the temp dir go first: the newest 5 of this user's sweeps stay (scripts/sweep-prune.ts)
// a clean-up that fails says why and the sweep goes on
try {
  const pruned = pruneSweeps(tmpdir(), process.getuid?.() ?? -1, Date.now());
  console.error(
    "removed " +
      pruned.removed +
      " old sweep dirs (" +
      Math.round(pruned.bytes / 1024 / 1024) +
      " MB)",
  );
} catch (error) {
  console.error(
    "old sweep dirs not removed: " + (error instanceof Error ? error.message : String(error)),
  );
}

await mkdir(out, { recursive: true });
// this run's own mark: a run that stops before its report is known as a sweep too
await Bun.write(out + "/" + MARKER, "");

// Runs in the page before its own code: the layout shift and the long tasks, read and cleared per step.
// visibleMove: Chrome's layout shift misreads a chat's reversed scroller (a line that grows or shrinks above the view
// reads as 0.14-0.40 while no line a reader sees moves; b-card-cls, b-scroll-row). So, each frame while a step runs, the
// chat lines in the view are measured after the frame is drawn (a message posted from requestAnimationFrame runs after
// the chat's scroll hold, a ResizeObserver, and the paint: what the reader saw). Between two frames, each line's move is
// the move of its edge that was in the view before, nearest to the view's whole move: a line that only grows at one edge
// does not move. With the scroll top the same, the largest move is kept, also of a line that left the view; when it
// changed (a scroll), only the lines in the view on both frames, each against the whole move, so the sweep's own scroll
// and a line that scrolled out are no move; a hold frame (the content grew, the sweep did not scroll) counts the whole
// move too. A frame the page changed after it was drawn is skipped (scripts/sweep-move.ts). Kept apart: pinned (the view at the newest,
// where a new line moves the older up) and scrolled up, and a move within 500 ms of a tap or key (the reader's own), or of
// a scroll a step makes to reach what it taps (__sweepOwn: Playwright's click scrolls with no tap; b-agents-move).
const probe = String.raw`(() => {
  const fresh = () => ({ scrolledUpPx: 0, row: "", pinnedPx: 0, pinnedRow: "", inputPx: 0, frames: 0, quiet: 0, skipped: 0 });
  const s = { shift: 0, shifts: 0, inputShift: 0, longs: [], sources: [], tasks: [], frames: [], move: fresh(), on: true };
  window.__sweep = s;
  // a move within 500 ms of a tap or a key is the reader's own (a fold they open), as Chrome's hadRecentInput: kept apart
  let input = -1e9;
  for (const kind of ["pointerdown", "keydown"]) addEventListener(kind, () => { input = performance.now(); }, { capture: true, passive: true });
  // a step's own scroll to what it taps is the reader's too: the rows that draw as the view jumps are not a move it did not make
  window.__sweepOwn = () => { input = performance.now(); };
  let last = new WeakMap();
  // the column's line an element is in, or null
  const lineOf = (el, column) => {
    let one = el;
    while (one && one.parentElement !== column) one = one.parentElement;
    return one;
  };
  const label = (line) => line.getAttribute("data-at") || "steps:" + (line.querySelector("[data-at]")?.getAttribute("data-at") || "");
  // only the lines in the view: one found by a hit down the view's middle, then its neighbours while they show
  const inView = (column, x, top, bottom) => {
    let start = null;
    for (let y = top + 1; y < bottom && !start; y += 12) {
      const hit = document.elementFromPoint(x, y);
      start = hit && column.contains(hit) ? lineOf(hit, column) : null;
    }
    if (!start) return [];
    const lines = [start];
    for (let one = start.previousElementSibling; one && one.getBoundingClientRect().bottom > top; one = one.previousElementSibling) lines.push(one);
    for (let one = start.nextElementSibling; one && one.getBoundingClientRect().top < bottom; one = one.nextElementSibling) lines.push(one);
    return lines;
  };
  const sample = (scroller) => {
    const column = scroller.firstElementChild;
    const box = scroller.getBoundingClientRect();
    const top = Math.max(box.top, 0), bottom = Math.min(box.bottom, innerHeight);
    if (!column || bottom - top < 1 || box.width < 1) return null;
    const lines = new Map();
    // a chat's lines only (not the spinner, the alerts, the older-page button)
    for (const line of inView(column, box.left + box.width / 2, top, bottom)) {
      if (!line.matches("[data-at], [data-steps]")) continue;
      const b = line.getBoundingClientRect();
      lines.set(line, [b.top, b.bottom]);
    }
    return { at: scroller.scrollTop, top, bottom, height: scroller.scrollHeight, lines };
  };
  // the move math is scripts/sweep-move.ts's frameMove, its own source run here
  const frameMove = ${frameMove.toString()};
  // a scroller the sweep scrolled itself (scrollBy) since its last frame: a scripted scroll, not a hold
  const scripted = new WeakSet();
  const scrollBy = Element.prototype.scrollBy;
  Element.prototype.scrollBy = function (...args) { scripted.add(this); return scrollBy.apply(this, args); };
  // each line its own id, so the math sees plain numbers
  const ids = new WeakMap();
  let nextId = 1;
  const idOf = (line) => { if (!ids.has(line)) ids.set(line, nextId++); return ids.get(line); };
  const plain = (f) => ({ at: f.at, top: f.top, bottom: f.bottom, height: f.height, lines: [...f.lines].map(([line, [t, b]]) => [idOf(line), t, b]) });
  const keep = (was, now, scroller) => {
    // a line that left the view (or the page) since: measured where it went, so a jump larger than the view counts
    const left = [], byId = new Map();
    for (const [line] of was.lines) {
      byId.set(idOf(line), line);
      if (now.lines.has(line) || !line.isConnected) continue;
      const b = line.getBoundingClientRect();
      if (b.height > 0) left.push([idOf(line), b.top, b.bottom]);
    }
    const r = frameMove(plain(was), { ...plain(now), left }, scripted.has(scroller));
    scripted.delete(scroller);
    if (!r) return;
    s.move.frames++;
    const own = performance.now() - input < 500;
    if (!own) s.move.quiet++;
    const row = byId.get(r.row), px = r.px;
    if (own) s.move.inputPx = Math.max(s.move.inputPx, px);
    else if (was.at >= -1 && px > s.move.pinnedPx) { s.move.pinnedPx = px; s.move.pinnedRow = row ? label(row) : ""; }
    else if (was.at < -1 && px > s.move.scrolledUpPx) { s.move.scrolledUpPx = px; s.move.row = row ? label(row) : ""; }
  };
  // a change to the page after the frame was drawn (a queued task that ran before the measure): that measure is not
  // what the reader saw, so it is skipped (and counted); the next frame is held against the last one measured
  let changed = false;
  new MutationObserver(() => { changed = true; }).observe(document, { childList: true, subtree: true, characterData: true });
  const measure = () => {
    if (changed) { s.move.skipped++; return; }
    for (const scroller of document.querySelectorAll("[data-scroller]")) {
      const now = sample(scroller);
      const was = last.get(scroller);
      if (now) last.set(scroller, now);
      else last.delete(scroller);
      if (now && was) keep(was, now, scroller);
      else scripted.delete(scroller);
    }
  };
  // after the frame is drawn: a message posted in requestAnimationFrame is handled after the frame's layout, its
  // ResizeObservers (the chat's scroll hold) and its paint
  const after = new MessageChannel();
  after.port1.onmessage = measure;
  const tick = () => {
    requestAnimationFrame(tick);
    // off (between steps) or hidden, the last frame is let go: a move is only seen between two frames of one step
    if (!s.on || document.hidden) { last = new WeakMap(); return; }
    changed = false;
    after.port2.postMessage(0);
  };
  requestAnimationFrame(tick);
  const name = (n) => {
    if (!n || !n.tagName) return String(n && n.nodeName);
    const marks = [...n.attributes].filter((a) => a.name.startsWith("data-") || a.name === "aria-label").map((a) => "[" + a.name + (a.value ? "=" + a.value.slice(0, 24) : "") + "]").join("");
    return n.tagName.toLowerCase() + marks + " ." + String(n.className && n.className.baseVal === undefined ? n.className : "").split(" ").slice(0, 3).join(".");
  };
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      if (e.hadRecentInput) { s.inputShift += e.value; continue; }
      s.shift += e.value; s.shifts++;
      for (const one of e.sources || []) {
        const dy = Math.round(one.currentRect.y - one.previousRect.y), dh = Math.round(one.currentRect.height - one.previousRect.height);
        const rect = (r) => [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
        s.sources.push({ value: Math.round(e.value * 10000) / 10000, node: name(one.node), dy, dh, before: rect(one.previousRect), after: rect(one.currentRect), path: location.pathname });
      }
    }
  }).observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      if (e.duration <= 100) continue;
      s.longs.push(Math.round(e.duration));
      const a = (e.attribution || [])[0] || {};
      s.tasks.push({ d: Math.round(e.duration), start: Math.round(e.startTime), attr: [a.name, a.containerType, a.containerSrc, a.containerName].filter(Boolean).join(" ") });
    }
  }).observe({ type: "longtask", buffered: true });
  // a long frame's scripts (Long Animation Frames): which script and function held it
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (e.duration <= 100) continue;
        const scripts = [...(e.scripts || [])].sort((a, b) => b.duration - a.duration).slice(0, 4).map((x) => ({ url: x.sourceURL, fn: x.sourceFunctionName, invoker: x.invoker, d: Math.round(x.duration) }));
        s.frames.push({ d: Math.round(e.duration), start: Math.round(e.startTime), blocking: Math.round(e.blockingDuration || 0), scripts });
      }
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch {}
})();`;

/** A shift's node: how far it moved (dy) and grew (dh), its rect before and after ([x, y, w, h]), and the page it was on. */
const Source = z.object({
  value: z.number(),
  node: z.string(),
  dy: z.number(),
  dh: z.number(),
  before: z.array(z.number()),
  after: z.array(z.number()),
  path: z.string(),
});

const Probe = z.object({
  shift: z.number(),
  shifts: z.number(),
  inputShift: z.number(),
  longs: z.array(z.number()),
  sources: z.array(Source),
  // each long task (duration, start, its attribution) and each long frame with its scripts
  tasks: z.array(z.object({ d: z.number(), start: z.number(), attr: z.string() })),
  frames: z.array(z.unknown()),
  move: z.object({
    scrolledUpPx: z.number(),
    row: z.string(),
    pinnedPx: z.number(),
    pinnedRow: z.string(),
    inputPx: z.number(),
    frames: z.number(),
    skipped: z.number(),
    quiet: z.number(),
  }),
});

const empty = {
  shift: 0,
  shifts: 0,
  inputShift: 0,
  longs: [],
  sources: [],
  tasks: [],
  frames: [],
  move: {
    scrolledUpPx: 0,
    row: "",
    pinnedPx: 0,
    pinnedRow: "",
    inputPx: 0,
    frames: 0,
    quiet: 0,
    skipped: 0,
  },
};

type Event = { kind: string; text: string };

type Step = {
  view: string;
  step: string;
  ms: number;
  ok: boolean;
  note: string;
  shot: string;
  layoutShift: number;
  shifts: number;
  inputShift: number;
  longTasks: number[];
  /** Each long task with its start and attribution, each long frame with its scripts, the box's load around the step. */
  tasks: z.infer<typeof Probe>["tasks"];
  frames: unknown[];
  load: { before: string; after: string; slots: string };
  shiftSources: z.infer<typeof Source>[];
  /** The largest move a reader sees in a chat (see the probe), scrolled up (scrolledUpPx, its line's data-at in row) and
   * at the newest (pinnedPx, pinnedRow); inputPx, the largest within 500 ms of a tap or key (the reader's own, as a fold
   * opening), in neither; frames compared, and quiet: how many of them fell outside that 500 ms;
   * skipped: frames not measured, since the page changed after it drew them. */
  visibleMove: z.infer<typeof Probe>["move"];
  events: Event[];
  /** The page's telemetry the relay took during the step (a tab sends every 5 s, so some of it lands in the next). */
  telemetry: { records: number; top: ReturnType<typeof topOf> };
};

const viewports = {
  phone: {
    ...devices["Pixel 7"],
    viewport: { width: 390, height: 844 },
    screen: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};

/** The first of a selector's matches that shows, or null. */
const shown = async (page: Page, selector: string) => {
  const one = page.locator(selector).filter({ visible: true }).first();
  return (await one.count()) ? one : null;
};

/** The missions in the menu, each key with the path of its link, and whether a lead runs it. */
const Missions = z.array(z.object({ key: z.string(), href: z.string(), lead: z.boolean() }));

const listMissions = async (page: Page) =>
  Missions.parse(
    await page.evaluate(
      "[...document.querySelectorAll(\"nav[aria-label='Missions menu'] li[data-mission]\")].map((li) => ({ " +
        "key: li.getAttribute('data-mission') || '', href: li.querySelector('a')?.getAttribute('href') || '', " +
        'lead: !!li.querySelector("[data-lead]") }))',
    ),
  );

/** The chat's scroller (column-reverse: 0 is the newest, up is negative), its height and place. */
const Scroll = z.object({ height: z.number(), top: z.number(), client: z.number() });

// the lead's chat: not the doer's full screen over it (mission-chat.tsx data-doer-full). The pair's two chats side by side
// (live 1007: the one not shown was invisible, so a click timed out) are gone since 3e28ebcf.
const scroller = "[data-chat-pane] [data-scroller]:not([data-doer-full] [data-scroller])";

const readScroll = async (page: Page, where = scroller) =>
  Scroll.parse(
    await page.evaluate(
      "(() => { const s = document.querySelector(" +
        JSON.stringify(where) +
        "); return s ? { height: s.scrollHeight, top: s.scrollTop, client: s.clientHeight } : { height: 0, top: 0, client: 0 }; })()",
    ),
  );

/** A step's visibleMove for its stderr line; none when no chat was in the view. */
const moveLine = (move: z.infer<typeof Probe>["move"]) =>
  move.frames === 0 && move.skipped === 0
    ? ""
    : `| visibleMove scrolled up ${move.scrolledUpPx}px ${move.row || "-"}, pinned ${move.pinnedPx}px ${move.pinnedRow || "-"}, after input ${move.inputPx}px (${move.quiet} of ${move.frames} frames outside input, ${move.skipped} skipped)`;

const sweep = async (context: BrowserContext, view: "phone" | "desktop") => {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.addInitScript({ content: probe });
  const steps: Step[] = [];
  let events: Event[] = [];
  const sent = new Map<string, number>();

  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      events.push({ kind: "console-" + message.type(), text: message.text().slice(0, 500) });
    }
  });

  page.on("pageerror", (error) =>
    events.push({ kind: "pageerror", text: String(error).slice(0, 500) }),
  );

  page.on("requestfailed", (request) =>
    events.push({
      kind: "requestfailed",
      text: request.method() + " " + request.url() + " " + (request.failure()?.errorText ?? ""),
    }),
  );

  page.on("response", (response) => {
    if (response.status() >= 400) {
      events.push({
        kind: "http-" + response.status(),
        text: response.request().method() + " " + response.url(),
      });
    }
  });

  // What the page sends on its live link, by its first words: the audit that the sweep wrote nothing.
  page.on("websocket", (socket) => {
    events.push({ kind: "ws-open", text: socket.url() });
    socket.on("close", () => events.push({ kind: "ws-close", text: socket.url() }));
    socket.on("socketerror", (error) => events.push({ kind: "ws-error", text: error }));

    socket.on("framesent", (frame) => {
      const head = String(frame.payload).slice(0, 48);
      sent.set(head, (sent.get(head) ?? 0) + 1);
    });
  });

  const read = async () =>
    Probe.parse(
      (await page
        .evaluate(
          "(() => { const s = window.__sweep; if (!s) return null; const now = { ...s, longs: [...s.longs], sources: [...s.sources], tasks: [...s.tasks], frames: [...s.frames], move: { ...s.move } }; " +
            "Object.assign(s, { shift: 0, shifts: 0, inputShift: 0, longs: [], sources: [], tasks: [], frames: [], move: { scrolledUpPx: 0, row: '', pinnedPx: 0, pinnedRow: '', inputPx: 0, frames: 0, quiet: 0, skipped: 0 } }); return now; })()",
        )
        .catch(() => null)) ?? empty,
    );

  // the probe's frames run only while a step does
  const watch = (on: boolean) =>
    page
      .evaluate("window.__sweep && (window.__sweep.on = " + String(on) + ")")
      .catch(() => undefined);

  // --profile: a CPU profile of each step, written beside its picture
  const profileStart = async () => {
    if (!profiling) return false;
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
    return true;
  };

  const profileStop = async (started: boolean, name: string) => {
    if (!started) return;
    const { profile } = await cdp.send("Profiler.stop");
    await Bun.write(out + "/" + view + "-" + name + ".cpuprofile", JSON.stringify(profile));
  };

  const step = async (name: string, run: () => Promise<string>) => {
    // --steps: only these (and open-board, which the others need)
    if (onlySteps.length > 0 && name !== "open-board" && !onlySteps.includes(name)) {
      return;
    }

    await read();
    await watch(true);
    const loadBefore = await loadNow();
    const profiled = await profileStart();
    events = [];
    tallies.step = new Map();
    const started = Date.now();
    let note = "";
    let ok = true;

    try {
      note = await run();
    } catch (error) {
      ok = false;
      note = String(error).split("\n")[0] ?? "";
    }

    await page.waitForTimeout(500);
    await profileStop(profiled, name);
    const perf = await read();
    await watch(false);
    const load = { before: loadBefore, after: await loadNow(), slots: slotsNow() };
    const shot =
      out + "/" + view + "-" + String(steps.length + 1).padStart(2, "0") + "-" + name + ".png";
    await page.screenshot({ path: shot }).catch(() => undefined);
    steps.push({
      view,
      step: name,
      ms: Date.now() - started,
      ok,
      note,
      shot,
      layoutShift: Math.round(perf.shift * 10000) / 10000,
      shifts: perf.shifts,
      inputShift: Math.round(perf.inputShift * 10000) / 10000,
      longTasks: perf.longs,
      tasks: perf.tasks,
      frames: perf.frames,
      load,
      // the biggest shifts' nodes, and how far each moved (dy) or grew (dh)
      // (the biggest four on each page the step was on, so a switch's rows are not lost among another page's)
      shiftSources: [...new Set(perf.sources.map((one) => one.path))]
        .flatMap((path) =>
          perf.sources
            .filter((one) => one.path === path)
            .sort((a, b) => b.value - a.value)
            .slice(0, 4),
        )
        .sort((a, b) => b.value - a.value)
        .slice(0, 16),
      visibleMove: perf.move,
      events,
      telemetry: {
        records: recordsOf(tallies.step),
        top: topOf(tallies.step, (Date.now() - started) / 1000),
      },
    });
    console.error(view, name, ok ? "ok" : "FAILED", note, moveLine(perf.move));
  };

  /** The missions menu in sight: a phone's under the chat, a desktop's column (folded beside a lead's chat). */
  const openMenu = async () => {
    const menu = page.locator("nav[aria-label='Missions menu']");
    if (await menu.isVisible()) return "already shown";

    const button = page.locator(
      view === "phone"
        ? "[data-phone-dock] [aria-label='Missions']"
        : "nav[aria-label='Places'] [aria-label='Missions']",
    );
    await menu.or(button).filter({ visible: true }).first().waitFor({ timeout: 10000 });
    if (await menu.isVisible()) return "already shown";
    await button.click();
    await menu.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(400);
    return "opened";
  };

  // each frame of a switch (menu-switch only): the chat's rows, its GenUI blocks, the first row's text, the column's opacity
  const PROBE =
    "(() => { const w = window; w.__fl = []; const t0 = performance.now(); const tick = () => { const rows = [...document.querySelectorAll('[data-at]')]; const col = document.querySelector('[data-chat-column]'); w.__fl.push({ t: Math.round(performance.now() - t0), p: location.pathname.split('/').slice(2, 4).join('/'), n: rows.length, g: document.querySelectorAll('[data-genui]').length, f: (rows[0]?.textContent || '').slice(0, 24), o: col ? getComputedStyle(col).opacity : '-' }); if (performance.now() - t0 < 2500) requestAnimationFrame(tick); }; requestAnimationFrame(tick); })()";
  const Frames = z.array(
    z.object({
      t: z.number(),
      p: z.string(),
      n: z.number(),
      g: z.number(),
      f: z.string(),
      o: z.string(),
    }),
  );
  const frames: string[] = [];
  // the missions whose own chat showed a frame with no row
  const blanks: string[] = [];

  const readFrames = async (key: string, atVideo: string) => {
    const seen = Frames.catch([]).parse(await page.evaluate("window.__fl"));
    const states = seen.filter((one, at) => {
      const prev = seen[at - 1];
      return (
        !prev ||
        prev.p !== one.p ||
        prev.n !== one.n ||
        prev.g !== one.g ||
        prev.f !== one.f ||
        prev.o !== one.o
      );
    });

    if (states.some((one) => one.p === key && one.n === 0)) blanks.push(key);
    const said = states.map(
      (one) =>
        one.t +
        "ms " +
        one.p +
        " rows " +
        one.n +
        " ui " +
        one.g +
        " o " +
        one.o +
        " '" +
        one.f +
        "'",
    );
    frames.push(key + " @" + atVideo + "s: " + said.join(" | "));
  };

  /** A link in the menu, by its mission's key; probe: read each frame of the switch (and wait out the probe). */
  const pick = async (key: string, probe = false) => {
    await openMenu();
    const atVideo = ((Date.now() - videoStart) / 1000).toFixed(2);
    if (probe) await page.evaluate(PROBE);

    await page
      .locator("nav[aria-label='Missions menu'] li[data-mission='" + key + "'] a")
      .first()
      .click();
    await page.waitForURL((url) => url.pathname.startsWith("/m/" + key), { timeout: 10000 });
    // the route entered, not only the address: until then the page still shows the mission before (a busy box can take
    // over a second), and the route's entry (shell.showMission) puts the chat back over a brief opened meanwhile
    // (b-brief-phone). The entry keeps the mission first in the tab's recents last of all; past 10 s the step goes on.
    await page
      .waitForFunction(
        "(() => { try { const [one] = JSON.parse(localStorage.getItem('mission.recent') || '[]'); return one && one.project + '/' + one.slug === " +
          JSON.stringify(key) +
          "; } catch { return false; } })()",
        undefined,
        { timeout: 10000 },
      )
      .catch(() => undefined);
    await page.waitForTimeout(probe ? 2600 : 1200);

    if (probe) await readFrames(key, atVideo);
  };

  let missions: z.infer<typeof Missions> = [];
  const heights = new Map<string, number>();
  // the build the server serves, from the page's stamp (cmds/index.html)
  let build = "";

  await step("open-board", async () => {
    await page.goto(app + "/", { waitUntil: "load", timeout: 30000 });
    const stamp = page.locator("meta[name='mission-build']");
    build = (await stamp.getAttribute("content").catch(() => null)) ?? "";
    await page.waitForFunction("document.getElementById('app')?.childElementCount > 0", undefined, {
      timeout: 30000,
    });

    // drawn: the menu is in the page (shown or not), and the live link has given the agents (a lead's mark, data-lead)
    await page
      .locator("nav[aria-label='Missions menu']")
      .waitFor({ state: "attached", timeout: 30000 });
    const live = await page
      .locator("nav[aria-label='Missions menu'] [data-lead]")
      .first()
      .waitFor({ state: "attached", timeout: 20000 })
      .then(
        () => "live",
        () => "no lead's dot after 20 s",
      );

    await page.waitForTimeout(1000);
    const how = await openMenu();
    missions = await listMissions(page);
    return (
      live +
      " (build " +
      (build || "none") +
      "); menu " +
      how +
      ", " +
      missions.length +
      " missions, " +
      missions.filter((one) => one.lead).length +
      " with a lead; at " +
      new URL(page.url()).pathname
    );
  });

  await step("menu-switch", async () => {
    // the leads' missions first: they have chats, so the crossfade has the most to draw
    const order = [
      ...missions.filter((one) => one.lead),
      ...missions.filter((one) => !one.lead),
    ].slice(0, 4);
    if (order.length < 3) throw new Error("fewer than 3 missions in the menu: " + order.length);

    for (const one of order) {
      await pick(one.key, true);
      heights.set(one.key, (await readScroll(page)).height);
    }

    // back to the first two: a recent mission's reads are held, so it draws at once
    for (const one of order.slice(0, 2)) await pick(one.key, true);
    // a lead's chat never shows empty on a switch (the route waits for its first page): said, not failed
    const leads = new Set(order.filter((one) => one.lead).map((one) => one.key));
    const blank = blanks.filter((key) => leads.has(key));
    const flash = blank.length ? "; EMPTY FRAME on " + blank.join(", ") : "";

    return (
      "switched " +
      order.map((one) => one.key).join(" -> ") +
      flash +
      "; frames: " +
      frames.join(" || ")
    );
  });

  await step("recents-switch", async () => {
    // back and forth through the menu on both views: the Rail draws no mission keys (mission/app 4a35c3d, 12-21)
    const visited = [...heights.keys()];
    for (const key of visited.slice(-3).reverse()) await pick(key);
    return view + ": back through the menu " + visited.slice(-3).reverse().join(" -> ");
  });

  // --scroll-chat: this mission's chat, not the longest one seen
  // the longest first; a mission whose chat is not here (its lead runs on a linked host: far.ts) shows its page, not a
  // chat, so the step goes on to the next one and says which it passed
  const byHeight = [...heights].sort((a, b) => b[1] - a[1]).map(([key]) => key);
  const chosen = flag("scroll-chat", "");
  const others = missions.map((one) => one.key).filter((key) => !heights.has(key));
  const candidates = chosen ? [chosen] : [...byHeight, ...others];

  await step("chat-scroll", async () => {
    if (candidates.length === 0) throw new Error("no mission with a chat");
    const passed: string[] = [];
    let longest = "";
    for (const key of candidates.slice(0, 10)) {
      await pick(key);
      const shown = await page
        .locator(scroller)
        .first()
        .waitFor({ state: "visible", timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      if (shown) {
        longest = key;
        break;
      }
      passed.push(key);
    }
    if (!longest) throw new Error("no chat shown in " + passed.join(", "));
    const first = await readScroll(page);

    // up: the older turns load as the top comes near
    for (let at = 0; at < 20; at++) {
      await page.evaluate(
        "(() => { const s = document.querySelector(" +
          JSON.stringify(scroller) +
          "); if (s) s.scrollBy(0, -1200); })()",
      );
      await page.waitForTimeout(200);
    }

    const up = await readScroll(page);

    for (let at = 0; at < 20; at++) {
      await page.evaluate(
        "(() => { const s = document.querySelector(" +
          JSON.stringify(scroller) +
          "); if (s) s.scrollBy(0, 1200); })()",
      );
      await page.waitForTimeout(120);
    }

    const down = await readScroll(page);
    return (
      (passed.length ? "no chat here in " + passed.join(", ") + "; " : "") +
      longest +
      ": height " +
      first.height +
      " -> " +
      up.height +
      " up (top " +
      up.top +
      "), back down top " +
      down.top
    );
  });

  await step("steps-fold", async () => {
    // the newest fold (the column runs oldest first), so no older page loads under it
    const fold = await page
      .locator(scroller + " details[data-steps]")
      .last()
      .elementHandle({ timeout: 3000 })
      .catch(() => null);
    if (!fold) return "no steps fold in this chat";

    const state = () =>
      fold.evaluate((node) => ({
        open: node instanceof HTMLDetailsElement && node.open,
        here: node.isConnected,
      }));
    const line = await fold.$("summary");
    if (!line) throw new Error("the steps fold has no summary");

    await line.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await line.click();
    await page.waitForTimeout(400);
    const open = await state();

    await line.click().catch(() => undefined);
    await page.waitForTimeout(300);
    const shut = await state();
    if (!open.open) {
      throw new Error("a click on the fold left it shut (still in the page: " + open.here + ")");
    }

    return (
      "opened " +
      open.open +
      ", shut again " +
      !shut.open +
      "; " +
      (await line.innerText()).slice(0, 60)
    );
  });

  // the card the steps below click, pinned by its id: older pages that load as the chat scrolls make another card first.
  // Only an Agent call's card has Open (its sub-agent's timeline); a SendMessage card carries data-subagent too.
  let card: string | undefined;

  // finding a card (chat switches, scroll-ups into older pages) and opening it are two steps, each with its own shift
  await step("subagent-find", async () => {
    const cards = page.locator(scroller + " details[data-subagent]");
    const line = cards
      .filter({ has: page.locator("button", { hasText: /^Open$/ }) })
      .locator("> summary")
      .first();
    const looked: string[] = [];

    // none in this chat: the leads' chats in turn, each scrolled up a little, until one has a card with Open
    for (const one of missions.filter((each) => each.lead).slice(0, 8)) {
      if (await line.count()) break;

      looked.push(one.key);
      await pick(one.key);
      for (let at = 0; at < 6 && !(await line.count()); at++) {
        await page.evaluate(
          "(() => { const s = document.querySelector(" +
            JSON.stringify(scroller) +
            "); if (s) s.scrollBy(0, -2500); })()",
        );
        await page.waitForTimeout(400);
      }
    }

    if (!(await line.count())) {
      const seen = await cards.count();
      return seen
        ? seen + " sub-agent cards, none with Open, in " + looked.join(", ")
        : "no sub-agent card in " + looked.join(", ");
    }

    card = (await line.locator("..").getAttribute("data-subagent")) ?? "";
    await page
      .locator(scroller + " details[data-subagent=" + JSON.stringify(card) + "] > summary")
      .scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    return "found " + card + "; chats switched to: [" + looked.join(", ") + "]";
  });

  await step("subagent-card", async () => {
    if (card === undefined) return "no sub-agent card with Open";

    const pinned = page.locator(
      scroller + " details[data-subagent=" + JSON.stringify(card) + "] > summary",
    );
    await pinned.click();
    await page.waitForTimeout(400);

    await pinned.click();
    await page.waitForTimeout(300);
    return "opened and shut " + card + ": " + (await pinned.innerText()).slice(0, 80);
  });

  await step("subagent-panel", async () => {
    if (card === undefined) return "no sub-agent card with Open, so no panel";

    const details = page.locator(scroller + " details[data-subagent=" + JSON.stringify(card) + "]");
    await details.locator("summary").click();
    const open = details.getByRole("button", { name: "Open", exact: true });
    if (!(await open.count())) return "the card has no Open (no sub-agent id)";

    await open.click();
    const panel = page.locator("[data-subagent-panel]");
    await panel.waitFor({ state: "visible", timeout: 8000 });
    await page.waitForTimeout(1500);

    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden", timeout: 5000 });
    await details.locator("summary").click();
    return "panel opened and shut with Escape";
  });

  await step("brief", async () => {
    const button = await shown(page, "[aria-label='The brief'], [aria-label='Open the brief']");
    const brief = page.locator("[data-brief]").first();
    const label = await button?.getAttribute("aria-label");
    if (button) await button.click();

    await brief.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(400);
    await brief.evaluate((node) => node.scrollBy(0, 600));
    await page.waitForTimeout(300);
    await brief.evaluate((node) => node.scrollTo(0, 0));

    const edge = page.locator("[data-chat-pane][data-aside]");
    if (view === "phone" && (await edge.count())) {
      const box = await edge.boundingBox();
      if (box) await page.mouse.click(box.x + box.width - 24, box.y + box.height / 2);
    }
    return button ? "opened with " + label : "already beside the chat";
  });

  await step("new-mission-dialog", async () => {
    await openMenu();
    const trigger = await shown(page, "nav[aria-label='Missions menu'] [aria-label='New mission']");
    if (!trigger) throw new Error("no New mission button in sight");

    const dialog = page.locator("[data-slot='dialog-content']");

    // shut however the step ends: never left open, nothing in it pressed
    try {
      await trigger.click();
      await dialog.waitFor({ state: "visible", timeout: 5000 });
      await page.waitForTimeout(800);
      await page.screenshot({ path: out + "/" + view + "-new-mission-open.png" });

      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 5000 });
      return "opened and shut with Escape, never started";
    } finally {
      if (await dialog.isVisible()) await page.keyboard.press("Escape");
    }
  });

  await step("row-held-menu", async () => {
    await openMenu();
    // the first row whose middle is its own on screen: a row scrolled under the menu's sticky head is not held
    const rows = page.locator("nav[aria-label='Missions menu'] li[data-mission]");
    const at = await rows.evaluateAll((all) =>
      all.findIndex((one) => {
        const box = one.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width * 0.6, box.y + box.height / 2);
        return box.height > 0 && hit !== null && one.contains(hit);
      }),
    );
    const row = rows.nth(at);
    const box = at < 0 ? null : await row.boundingBox();
    if (!box) throw new Error("no row in sight");
    const [x, y] = [box.x + box.width * 0.6, box.y + box.height / 2];

    // held, never let go over the menu: a phone's touch is cancelled, a desktop gets the contextmenu event alone, on
    // what is under the pointer there, as a real right click lands (not on the row's li, which a user never hits)
    if (view === "phone") {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await page.waitForTimeout(800);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    } else {
      const hit = await page.evaluate(
        ({ left, top }) => {
          const under = document.elementFromPoint(left, top);
          under?.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: left,
              clientY: top,
              button: 2,
            }),
          );
          return under !== null;
        },
        { left: x, top: y },
      );
      if (!hit) throw new Error("nothing under the pointer on the row");
    }

    const menu = page.locator("[role='menu']").filter({ visible: true }).first();

    // shut however the step ends: no item is ever pressed
    try {
      const opened = await menu.waitFor({ state: "visible", timeout: 3000 }).then(
        () => true,
        () => false,
      );
      if (!opened) throw new Error("the held menu did not open");

      const items = await menu.locator("[role='menuitem']").allInnerTexts();
      await page.waitForTimeout(400);
      await page.screenshot({ path: out + "/" + view + "-row-menu-open.png" });

      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      const still = await page.locator("[role='menu']").filter({ visible: true }).count();
      if (still) throw new Error("Escape left the held menu open");
      return "items: " + items.map((one) => one.trim()).join(" | ");
    } finally {
      if (await menu.isVisible()) await page.keyboard.press("Escape");
    }
  });

  await step("offline-bar", async () => {
    await context.setOffline(true);
    const bar = page.locator("[data-connection]");
    await bar.waitFor({ state: "visible", timeout: 20000 });
    await page.waitForTimeout(1500);
    return (
      "bar: " +
      (await bar.getAttribute("data-connection")) +
      ": " +
      (await bar.innerText()).slice(0, 160)
    );
  });

  await step("offline-reload", async () => {
    await page.reload({ waitUntil: "load", timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(3000);

    // what shows: the worker's offline page, the app from the worker's shell, or nothing
    const what = await page.evaluate("document.body.innerText.slice(0, 120)");
    const page2 = await page.evaluate(
      "document.querySelector('[data-offline-what]') ? 'offline page' : (document.getElementById('app')?.childElementCount ? 'the app from the worker' : 'blank')",
    );
    const bar = await page
      .locator("[data-connection]")
      .getAttribute("data-connection", { timeout: 2000 })
      .catch(() => "none");
    return String(page2) + "; bar " + bar + "; says " + JSON.stringify(what);
  });

  await step("online-recover", async () => {
    await context.setOffline(false);
    const began = Date.now();
    // the bar says "back" a moment, then goes; the offline page opens the app by itself at its next try
    const back = await page
      .waitForFunction(
        "!document.querySelector('[data-offline-what]') && document.getElementById('app')?.childElementCount > 0 && (!document.querySelector('[data-connection]') || document.querySelector('[data-connection]').getAttribute('data-connection') === 'back')",
        undefined,
        { timeout: 60000, polling: 250 },
      )
      .then(
        () => true,
        () => false,
      );
    if (!back) {
      throw new Error(
        "not back within 60 s: says " +
          JSON.stringify(
            await page.evaluate("document.querySelector('main')?.innerText.slice(0, 60) ?? ''"),
          ) +
          "; bar " +
          (await page
            .locator("[data-connection]")
            .getAttribute("data-connection", { timeout: 1000 })
            .catch(() => "none")),
      );
    }

    const took = Date.now() - began;
    await page.waitForTimeout(4000);
    return (
      "recovered in " +
      took +
      " ms; bar now " +
      (await page
        .locator("[data-connection]")
        .getAttribute("data-connection", { timeout: 1000 })
        .catch(() => "none"))
    );
  });

  await step("tooltips", async () => {
    const tips = page.locator("[data-tip]").filter({ visible: true });
    const count = Math.min(await tips.count(), 12);
    let seen = 0;

    // hover and leave fast, one after another, then the pointer away: no tip may stay
    for (let at = 0; at < count; at++) {
      const box = await tips.nth(at).boundingBox();
      if (!box) continue;

      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(at % 2 ? 40 : 700);
      seen += await page.locator("[role='tooltip']").filter({ visible: true }).count();

      await page.mouse.move(2, view === "phone" ? 400 : 450);
      await page.waitForTimeout(30);
    }

    await page.waitForTimeout(600);
    const left = await page.locator("[role='tooltip']").filter({ visible: true }).count();
    if (left) throw new Error(left + " tooltip(s) stayed after the pointer left");
    return count + " controls hovered; a tip showed " + seen + " times; none stayed";
  });

  // Round 3: what shipped 12-14 that no step saw: the brief's Commits, a workspace's files, a host's page, a host
  // agent's chat, and a host workspace's files. Each says "skipped" and why when the live app has none to show.

  /**
   * The brief in sight: beside the chat (wide), or with the chat aside (a phone). On a phone the chat that comes back
   * over the brief hides it only after a 200 ms transition, longer on a busy page: till then the brief reads as
   * visible, so the chat's pane says which shows (b-brief-phone).
   */
  const openBrief = async () => {
    const brief = page.locator("[data-brief]").first();
    const covered = await page.evaluate(
      "(() => { const pane = document.querySelector('[data-chat-pane]'); return Boolean(pane && !pane.hasAttribute('data-aside') && getComputedStyle(pane).position === 'relative'); })()",
    );
    if (!covered && (await brief.isVisible())) return;

    const button = await shown(page, "[aria-label='The brief'], [aria-label='Open the brief']");
    if (!button) throw new Error("no button opens the brief");

    await button.click();
    await brief.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(400);
  };

  /** Waits while a part says "Reading…" (15 s at most, else the step fails); then a refusal in it fails the step. */
  const readIn = async (part: ReturnType<Page["locator"]>, what: string) => {
    let reading = true;
    for (let at = 0; at < 75 && reading; at++) {
      // a part that is gone throws here: no pass for what is not on the page
      reading = (await part.innerText({ timeout: 5000 })).includes("Reading…");
      if (reading) await page.waitForTimeout(200);
    }

    if (reading) throw new Error(what + " still reading after 15 s");

    const refused = part.locator("[role='alert']");
    if (await refused.count()) {
      throw new Error(what + " not read: " + (await refused.first().innerText()));
    }
  };

  /** Scrolls a chat by `dy`, `times` times. */
  const scrollBy = async (where: string, dy: number, times: number) => {
    for (let at = 0; at < times; at++) {
      await page.evaluate(
        "(() => { const s = document.querySelector(" +
          JSON.stringify(where) +
          "); if (s) s.scrollBy(0, " +
          dy +
          "); })()",
      );
      await page.waitForTimeout(dy < 0 ? 200 : 120);
    }
  };

  /**
   * Opens and shuts a chat's first run of steps in sight, as a reader does: its line scrolled to first, told to the probe
   * as the reader's own scroll (Playwright's click scrolls with no tap, so the rows that draw as the view jumps read as a
   * move while scrolled up: 702 px on a long chat, b-agents-move), then the same fold tapped twice (a locator found again
   * after an older page came taps another). False when the chat shows none.
   */
  const foldOnce = async (chat: string) => {
    const first = page
      .locator(chat + " details[data-steps] > summary")
      .filter({ visible: true })
      .first();
    const fold = (await first.count()) ? await first.elementHandle() : null;
    if (!fold) return false;

    await page.evaluate("window.__sweepOwn?.()");
    await fold.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    // a fold drawn again as a new line (shut) under the tap is a bug the reader meets: said, not tapped past
    const again = (error: unknown) => {
      throw new Error(
        "the run of steps was drawn again as it was opened: " + String(error).split("\n")[0],
      );
    };
    await fold.click().catch(again);
    await page.waitForTimeout(400);
    await fold.click().catch(again);
    return true;
  };

  /** The list of a folder in the files page, by its path. */
  const folderAt = (path: string) => page.locator("[data-files=" + JSON.stringify(path) + "]");

  /** The folder's first subfolder, opened by its link (the path in the search), then back. */
  const subfolder = async () => {
    const folder = folderAt("").locator("li[data-entry] a[href*='/files']").first();
    if (!(await folder.count())) return "none";

    const path = (await folder.locator("..").getAttribute("data-entry")) ?? "";
    await folder.click();
    await page.waitForURL((url) => url.searchParams.get("path") === path, { timeout: 10000 });
    const inner = folderAt(path);
    // a list, "This folder is empty.", or why it was not read
    await inner
      .locator("ul, p, [role='alert']")
      .first()
      .waitFor({ state: "visible", timeout: 15000 });
    await readIn(inner, path);

    const entries = await inner.locator("li[data-entry]").count();
    await page.goBack();
    await folderAt("").locator("ul").first().waitFor({ state: "visible", timeout: 10000 });
    return path + " (" + entries + " entries)";
  };

  /** A file of the folder that is safe to show in a report: a README, a .md, package.json; never a dotfile (.env). */
  const fileToShow = async () => {
    const paths = await folderAt("")
      .locator("li[data-entry]:has(a[href*='/file?'])")
      .evaluateAll((all) => all.map((one) => one.getAttribute("data-entry") ?? ""));
    const name = (one: string) => one.split("/").at(-1) ?? "";
    const named = paths.filter((one) => !name(one).startsWith("."));
    return (
      named.find((one) => /^readme/i.test(name(one))) ??
      named.find((one) => name(one).endsWith(".md")) ??
      named.find((one) => name(one) === "package.json") ??
      ""
    );
  };

  /** One file of the folder (fileToShow), whole, then back. */
  const oneFile = async () => {
    const path = await fileToShow();
    if (!path) return "none to show (no README, .md or package.json)";

    const link = folderAt("").locator("li[data-entry=" + JSON.stringify(path) + "] a");
    await link.click();
    const whole = page.locator("[data-file=" + JSON.stringify(path) + "]");
    // the view shown: a Markdown file mounts its Rendered and its Source, one hidden (407b75a3); others their lines
    const shownView = whole
      .locator("[data-file-doc], [data-file-lines], pre, p")
      .filter({ visible: true })
      .first();
    await shownView.waitFor({ state: "visible", timeout: 15000 });
    await readIn(whole, path);

    const doc = whole.locator("[data-file-doc]").filter({ visible: true });
    const text = whole.locator("[data-file-lines], pre").filter({ visible: true }).first();
    if ((await doc.count()) && !(await doc.first().innerText()).trim()) {
      throw new Error(path + ": the rendered view is empty");
    }
    const said = (await doc.count())
      ? "rendered, " + (await doc.locator("h1, h2, h3").count()) + " headings"
      : (await text.count())
        ? (await text.innerText()).split("\n").length + " lines"
        : (await whole.locator("p").first().innerText()).slice(0, 80);
    await page.goBack();
    await folderAt("").locator("ul").first().waitFor({ state: "visible", timeout: 10000 });
    return path + ": " + said;
  };

  /** A workspace's files, opened by `open`: the folder, its first subfolder, one file whole; back each time. */
  const browse = async (open: () => Promise<void>) => {
    await open();
    const top = folderAt("");
    await top
      .locator("ul, p, [role='alert']")
      .first()
      .waitFor({ state: "visible", timeout: 15000 });
    await readIn(top, "the folder");

    const entries = await top.locator("li[data-entry]").count();
    const sub = await subfolder();
    const whole = await oneFile();
    return entries + " entries; subfolder " + sub + "; file " + whole + "; back each time";
  };

  /** A commit's first changed file: its diff shown, then shut. */
  const commitDiff = async (row: ReturnType<Page["locator"]>) => {
    // the commit's files show in a list under it once it opens (an empty one has no height: attached)
    await row.locator("> ul").waitFor({ state: "attached", timeout: 10000 });
    const files = await row.locator("li[data-commit-file]").count();
    const changed = row.locator("li[data-commit-file]").first();
    if (!files) return "no files";

    const line = changed.locator("> button");
    await line.click();
    await changed.locator("[data-line], p").first().waitFor({ state: "visible", timeout: 10000 });
    await readIn(changed, "a commit's diff");

    const lines = await changed.locator("[data-line]").count();
    await line.click();
    return files + " files, the first with " + lines + " diff lines";
  };

  await step("brief-commits", async () => {
    const space = page.locator("[data-mission-space]").filter({ visible: true }).first();
    const looked: string[] = [];
    for (const one of missions.filter((each) => each.lead)) {
      looked.push(one.key);
      await pick(one.key);
      await openBrief();
      // the brief reads its workspace after it draws: a moment on a busy box, so none yet is no skip (b-brief-phone)
      await space.waitFor({ state: "visible", timeout: 5000 }).catch(() => undefined);
      if (await space.count()) break;
    }

    if (!(await space.count())) return "skipped: no workspace in the brief of " + looked.join(", ");

    const commits = space.locator("details[data-commits]");
    const head = commits.locator("> summary");
    await head.scrollIntoViewIfNeeded();
    // open already (a tab that left it open): not shut by the click meant to open it
    if ((await commits.getAttribute("open")) === null) await head.click();
    await commits.locator("ul, p").first().waitFor({ state: "visible", timeout: 10000 });
    await readIn(commits, "Commits");

    const row = commits.locator("li[data-commit]").first();
    const count = await commits.locator("li[data-commit]").count();
    let opened = "";
    if (count) {
      const line = row.locator("> button");
      await line.click();

      const sha = await row.getAttribute("data-commit");
      opened = "; commit " + sha + ": " + (await commitDiff(row));
      await line.click();
    }

    await head.click();
    return looked.at(-1) + ": " + count + " commits" + opened + "; all shut";
  });

  await step("files-local", async () => {
    const link = page
      .locator("[data-mission-space] a[aria-label^='Files of ']")
      .filter({ visible: true })
      .first();
    if (!(await link.count())) return "skipped: no workspace in sight to open";
    return browse(() => link.click());
  });

  let host = "";

  /**
   * Waits for a host's page to be read, 15 s at most: why it was not (its alert, said back), or its spinner (in the top
   * bar) gone or a head over 0, with both heads the same over 3 looks 300 ms apart. The spinner goes when the agents'
   * watch first answers, maybe before the read brings the workspaces: a steady pair of heads is the read.
   */
  const hostRead = async (shownHost: ReturnType<Page["locator"]>) => {
    let last = "";
    let same = 0;
    for (let at = 0; at < 50; at++) {
      const refused = shownHost.locator("[role='alert']");
      if (await refused.count()) return await refused.innerText();

      const heads = (await shownHost.locator("h2").allInnerTexts()).join(" ");
      const spinning = await page
        .locator("[data-slot='spinner']")
        .filter({ visible: true })
        .count();
      same = heads === last ? same + 1 : 0;
      last = heads;
      if ((!spinning || /· [1-9]/.test(heads)) && same >= 2) return "";
      await page.waitForTimeout(300);
    }

    throw new Error("the host still loading after 15 s");
  };

  /** The counts on a host's page once it is read: its heads ("Workspaces · 2"), and whether it lists any. */
  const readHostPage = async () => {
    const shownHost = page.locator("[data-host-page]");
    await shownHost.waitFor({ state: "visible", timeout: 10000 });
    const refused = await hostRead(shownHost);

    const heads = refused
      ? ["not read: " + refused]
      : // the heads, and what an empty list says ("No agents on this host.")
        await shownHost.locator("h2, p").allInnerTexts();
    const some = !refused && (await shownHost.locator("li").count()) > 0;
    return { server: (await shownHost.getAttribute("data-host-page")) ?? "", heads, some };
  };

  /** Every host Settings lists, by its status ("3 hosts: 2 online, 1 offline"); "" for none. An offline one has no Open. */
  const listHosts = async () => {
    const rows = page.locator("[data-host]");
    await rows
      .first()
      .waitFor({ state: "attached", timeout: 10000 })
      .catch(() => undefined);
    const states = await rows.evaluateAll((all) =>
      all.map(
        (one) => one.querySelector("[data-host-status]")?.getAttribute("data-host-status") ?? "?",
      ),
    );
    const tally = [...new Set(states)]
      .map((state) => states.filter((one) => one === state).length + " " + state)
      .join(", ");
    return states.length ? states.length + " hosts: " + tally : "";
  };

  /** To Settings as the human goes: its link when one shows, else its address. */
  const toSettings = async () => {
    const settings = await shown(page, "a[href='/settings']");
    if (settings) await settings.click();
    else await page.goto(app + "/settings", { waitUntil: "load", timeout: 30000 });
    await page.waitForURL((url) => url.pathname === "/settings", { timeout: 10000 });
  };

  await step("host-page", async () => {
    await toSettings();

    const listed = await listHosts();
    if (!listed) return "skipped: Settings lists no host";

    const open = page.locator("a[aria-label^='Open '][href^='/hosts/']");
    const hosts = await open.count();
    if (!hosts) return listed + "; none to open";

    // each host that opens in turn, until one lists a workspace or an agent; Settings again between them
    const seen: string[] = [];
    for (let at = 0; at < hosts && !host; at++) {
      // the host's status, from its own row in Settings
      const state = await open
        .nth(at)
        .locator("xpath=ancestor::*[@data-host][1]")
        .locator("[data-host-status]")
        .getAttribute("data-host-status");

      await open.nth(at).scrollIntoViewIfNeeded();
      await open.nth(at).click();
      const read = await readHostPage();
      seen.push("host " + (at + 1) + " (" + (state ?? "?") + "): " + read.heads.join(", "));
      if (read.some) host = read.server;
      else if (at < hosts - 1) await page.goBack();
    }

    return listed + "; " + seen.join("; ");
  });

  await step("host-chat", async () => {
    if (!host) return "skipped: no host page";
    const agent = page.locator("[data-host-agents] a").first();
    if (!(await agent.count())) return "skipped: the host lists no agent";

    await agent.click();
    await page.waitForURL((url) => url.pathname.includes("/a/"), { timeout: 10000 });
    const chat = "[data-scroller]";
    await page.locator(chat).first().waitFor({ state: "visible", timeout: 15000 });
    await page
      .locator(chat + " [data-at], " + chat + " [data-steps]")
      .first()
      .waitFor({ state: "attached", timeout: 15000 });

    const first = await readScroll(page, chat);
    await scrollBy(chat, -1200, 8);
    const up = await readScroll(page, chat);

    // a run of steps, as the mission chat's step: never a bare details (a menu's Fork is one)
    const folds = await foldOnce(chat);
    if (folds) await page.waitForTimeout(300);

    await scrollBy(chat, 1200, 8);
    await page.goBack();
    await page.locator("[data-host-page]").waitFor({ state: "visible", timeout: 10000 });
    const folded = folds ? "a fold opened and shut" : "no fold in sight";
    return "height " + first.height + " -> " + up.height + " up; " + folded + "; back to the host";
  });

  await step("files-host", async () => {
    if (!host) return "skipped: no host page";
    if (!(await page.locator("[data-host-page]").isVisible())) {
      await page.goto(app + "/hosts/" + encodeURIComponent(host), {
        waitUntil: "load",
        timeout: 30000,
      });
      await readHostPage();
    }

    const link = page.locator("[data-host-workspaces] a[aria-label^='Files of ']").first();
    // the workspaces come with the host's read, maybe after its agents
    await link.waitFor({ state: "attached", timeout: 10000 }).catch(() => undefined);
    if (!(await link.count())) return "skipped: the host lists no workspace";
    return browse(() => link.click());
  });

  // Round 4: the lists 1644cf4 touches (the daemon link can merge two daemons): the agents, the archived agents, an
  // agent's chat and the workspaces. Read only: Resume and the label menu are never pressed.

  /** Scrolls the list that holds `selector` (its nearest scrolling box) down by `dy`; its scrollTop after, or -1. */
  const scrollList = (selector: string, dy: number) =>
    page.evaluate(
      "(() => { let s = document.querySelector(" +
        JSON.stringify(selector) +
        "); while (s && !(s.scrollHeight > s.clientHeight && getComputedStyle(s).overflowY !== 'visible')) " +
        "s = s.parentElement; if (!s) return -1; s.scrollBy(0, " +
        dy +
        "); return s.scrollTop; })()",
    );

  /** Down a list and back to its top. */
  const scrollDownUp = async (selector: string) => {
    let far = -1;
    for (let at = 0; at < 4; at++) {
      far = Number(await scrollList(selector, 1500));
      await page.waitForTimeout(200);
    }

    await scrollList(selector, -100000);
    await page.waitForTimeout(200);
    return far;
  };

  await step("agents-list", async () => {
    await page.goto(app + "/agents", { waitUntil: "load", timeout: 30000 });
    const rows = page.locator("li > a[href^='/agents/']");
    await rows.first().waitFor({ state: "visible", timeout: 15000 });
    const count = await rows.count();
    const far = await scrollDownUp("li > a[href^='/agents/']");

    // one agent's chat: its lines, a run of steps opened and shut, then back; --agent <id>: that agent's, not the first
    const chosenAgent = flag("agent", "");
    const chosen = page.locator("li > a[href=" + JSON.stringify("/agents/" + chosenAgent) + "]");
    await (chosenAgent ? chosen : rows).first().click();
    await page.waitForURL((url) => /^\/agents\/[^/]+$/.test(url.pathname), { timeout: 10000 });
    const chat = "[data-scroller]";
    await page.locator(chat).first().waitFor({ state: "visible", timeout: 15000 });
    await page
      .locator(chat + " [data-at], " + chat + " [data-steps]")
      .first()
      .waitFor({ state: "attached", timeout: 15000 });

    const folds = await foldOnce(chat);

    await page.goBack();
    await rows.first().waitFor({ state: "visible", timeout: 10000 });
    const folded = folds ? "a run of steps opened and shut" : "no run of steps in sight";
    return count + " agents (scrolled to " + far + "); a chat opened, " + folded + "; back";
  });

  /** A waitFor that names what it waited for: a timeout says which element never came, and after how long. */
  const waitOn = async (
    what: string,
    where: Locator,
    state: "visible" | "attached",
    timeout = 15000,
  ) => {
    const began = Date.now();
    await where.waitFor({ state, timeout }).catch((error: unknown) => {
      const why = String(error).split("\n")[0] ?? "";
      throw new Error(what + " not " + state + " after " + (Date.now() - began) + " ms: " + why);
    });
  };

  /** To /chats as the human goes: a phone from the missions menu's foot, wide from the Rail. */
  const toChats = async () => {
    // a phone reaches the chats from the missions menu's foot, so from a mission's chat ("/" may open the last chat
    // read, an agent's, which has no menu); wide, from the Rail
    const start = missions[0]?.href ?? "/";
    await page.goto(app + start, { waitUntil: "load", timeout: 30000 });
    // a folded menu is not in the page: wait for the app, not for the menu
    await page.waitForFunction("document.getElementById('app')?.childElementCount > 0", undefined, {
      timeout: 30000,
    });
    if (view === "phone") {
      // as the first step: the menu drawn with the agents (a lead's mark, data-lead), then opened
      await page
        .locator("nav[aria-label='Missions menu'] [data-lead]")
        .first()
        .waitFor({ state: "attached", timeout: 20000 });
      await page.waitForTimeout(1000);
      await openMenu();
    }

    const where =
      view === "phone"
        ? "footer[aria-label='Places'] a[href='/chats']"
        : "a[aria-label='Chats'][href='/chats']";
    const link = page.locator(where).filter({ visible: true }).first();
    await link.click({ timeout: 15000 });
  };

  await step("chats", async () => {
    await toChats();
    await page.waitForURL((url) => url.pathname === "/chats", { timeout: 10000 });

    const menu = "nav[aria-label='Chats menu']";
    // the Scratch group comes first, and its + holds a closed form with a <p> that never shows: wait for a row or the
    // projects' empty word, in sight; open a project's chat, not a scratch one
    const empty = "No chats in a project yet.";
    const rows = page.locator(menu + " section:not([data-scratch]) a[data-chat]");
    const shown = page
      .locator(menu + " a[data-chat]")
      .or(page.locator(menu).getByText(empty, { exact: true }))
      .filter({ visible: true });
    await waitOn('a chat row or "' + empty + '" in the Chats menu', shown.first(), "visible");
    const count = await rows.count();
    if (!count) {
      const none = await page.locator(menu).getByText(empty, { exact: true }).count();
      if (!none) throw new Error('no chat rows in a project, and no "' + empty + '"');
      return "no chats in a project";
    }

    const far = await scrollDownUp(menu + " a[data-chat]");
    await rows.first().click();
    await page.waitForURL((url) => /^\/chats\/[^/]+$/.test(url.pathname), { timeout: 10000 });
    const chat = "[data-scroller]";
    await waitOn("the chat's scroller " + chat, page.locator(chat).first(), "visible");
    await waitOn(
      "a line or a run of steps in the chat",
      page.locator(chat + " [data-at], " + chat + " [data-steps]").first(),
      "attached",
    );
    // wide, the menu stays beside the chat; a phone shows the chat alone
    const beside = await page.locator(menu).isVisible();

    const folds = await foldOnce(chat);

    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/chats", { timeout: 10000 });
    const folded = folds ? "a run of steps opened and shut" : "no run of steps in sight";
    const side = beside ? "menu beside it" : "the chat alone";
    // the + starts a real chat, the Purpose box (in a chat's Agent menu) writes: neither is pressed or typed in
    const plus = await page.locator(menu + " [aria-label='New chat']").count();
    const unpressed = plus ? "; the + seen, not pressed" : "; no + in the menu";
    return (
      count +
      " chats (scrolled to " +
      far +
      "); a chat opened (" +
      side +
      "), " +
      folded +
      "; back" +
      unpressed
    );
  });

  await step("agents-archived", async () => {
    await page.goto(app + "/agents/archived", { waitUntil: "load", timeout: 30000 });
    const list = page.locator("form[role='search']").locator("..");
    await list.locator("ul, p").first().waitFor({ state: "visible", timeout: 15000 });
    await readIn(list, "the archived agents");

    const count = await list.locator("li").count();
    const far = count ? await scrollDownUp("form[role='search'] ~ ul li") : -1;
    const said = count ? "" : " (" + (await list.locator("p").first().innerText()) + ")";
    // each row's one button is Resume, a write: none is opened
    return count + " archived" + said + " (scrolled to " + far + "); none opened";
  });

  await step("workspaces-list", async () => {
    await page.goto(app + "/workspaces", { waitUntil: "load", timeout: 30000 });
    const rows = page.locator("li[data-space]");
    // none: the page says "No workspaces yet."
    await rows
      .first()
      .waitFor({ state: "visible", timeout: 15000 })
      .catch(() => undefined);
    const count = await rows.count();
    if (!count) {
      // a pass only when the page says so, with no alert
      const none = await page.getByText("No workspaces yet.", { exact: true }).count();
      const alerts = await page.locator("[role='alert']").count();
      if (!none || alerts) throw new Error('no workspace rows, and no "No workspaces yet."');
      return "no workspaces yet";
    }

    const far = await scrollDownUp("li[data-space]");
    const files = rows.first().locator("a[aria-label^='Files of ']");
    await files.click();
    const top = folderAt("");
    await top
      .locator("ul, p, [role='alert']")
      .first()
      .waitFor({ state: "visible", timeout: 15000 });
    await readIn(top, "the folder");

    const entries = await top.locator("li[data-entry]").count();
    await page.goBack();
    await rows.first().waitFor({ state: "visible", timeout: 10000 });
    const opened = "the first's files: " + entries + " entries";
    return count + " workspaces (scrolled to " + far + "); " + opened + "; back";
  });

  // The terminals (mission/terminal), read only: the list, one terminal opened whole and a mission's strip. Never typed
  // in (no key, no Keys bar button), no New terminal, no row's menu, never ended. A terminal opened sends its size to the
  // daemon on its own (terminals.ts, on "ready"): the relay holds it back (see "Read only").

  /** The missions that own a live terminal, as /terminals tags them: the mission-terms step opens their chats first. */
  let termOwners: string[] = [];
  /** How many terminals /terminals listed; -1 until the terminals step reads it. */
  let termCount = -1;

  /** A terminal opened whole, read only: its screen drawn and its state past "opening"; its state, or the step fails. */
  const readTerminal = async () => {
    await page.waitForURL((url) => /^\/terminals\/[^/]+$/.test(url.pathname), { timeout: 10000 });
    await waitOn(
      "the terminal's screen",
      page.locator("[data-terminal-screen] .xterm-screen").first(),
      "visible",
    );
    const state = page.locator("[data-terminal-state]").first();
    let now = "opening";
    for (let at = 0; at < 50 && now === "opening"; at++) {
      now = (await state.getAttribute("data-terminal-state")) ?? "opening";
      if (now === "opening") await page.waitForTimeout(200);
    }

    if (now === "opening") throw new Error("the terminal still opening after 10 s");
    // live or exited; else the page says why it ended, in an alert
    const alert = page.locator("[role='alert']");
    if (await alert.count()) throw new Error("the terminal: " + (await alert.first().innerText()));
    return now;
  };

  /**
   * Under --direct no relay holds back the size a terminal sends to the daemon as it opens (terminals.ts, on "ready"):
   * the human's terminal would take this view's size. So none is opened there.
   */
  const noOpen =
    "none opened: under --direct no relay holds back the size a terminal sends as it opens";

  /** A terminal opened from `link`, read only, then back to where `back` shows; a write it sent fails the step. */
  const openOnly = async (link: Locator, back: Locator) => {
    const before = dropped.length;
    await link.click();
    const state = await readTerminal();

    await page.goBack();
    await back.waitFor({ state: "visible", timeout: 10000 });

    const drops = dropped.slice(before);
    if (drops.length) throw new Error("the terminal sent a write: " + drops.join("; "));
    return state;
  };

  await step("terminals", async () => {
    await page.goto(app + "/terminals", { waitUntil: "load", timeout: 30000 });
    const list = "ul[aria-label='Terminals']";
    const rows = page.locator(list + " > li[data-terminal]");
    const empty = page.getByText("No terminals.", { exact: true });
    await waitOn('a terminal row or "No terminals."', rows.first().or(empty), "visible");
    const alerts = page.locator("[role='alert']");
    if (await alerts.count()) throw new Error("the list: " + (await alerts.first().innerText()));

    const count = await rows.count();
    termCount = count;
    if (!count) return "no terminals";

    const keys = new Set(missions.map((one) => one.key));
    const tags = await page.locator(list + " [data-term-owner]").allInnerTexts();
    termOwners = [...new Set(tags.map((one) => one.trim()))].filter((one) => keys.has(one));
    const owned = tags.filter((one) => one.trim() !== "unmanaged").length;
    const seen =
      count +
      " terminals (" +
      owned +
      " with an owner, missions " +
      (termOwners.join(", ") || "none") +
      ")";
    if (direct) return seen + "; " + noOpen;

    // the first row's name: a tap on it opens the terminal (the row's menu, a sibling, is never opened)
    const state = await openOnly(rows.first().locator("a").first(), rows.first());

    return seen + "; the first opened (" + state + "), nothing typed; back";
  });

  /** A mission's chat opened, as the strip's step reads it: false when its lead runs on a linked host (no chat here). */
  const chatOf = async (key: string) => {
    const href = missions.find((one) => one.key === key)?.href ?? "/m/" + key;
    await page.goto(app + href, { waitUntil: "load", timeout: 30000 });
    // such a mission shows its page, not a chat (as in chat-scroll; its lead's line has data-far-lead)
    return page
      .locator(scroller)
      .or(page.locator("[data-far-lead]"))
      .first()
      .waitFor({ state: "visible", timeout: 10000 })
      .then(
        () => page.locator(scroller).first().isVisible(),
        () => false,
      );
  };

  const strip = "[data-chat-pane] [data-owned-terms] a[data-owned-term]";

  /**
   * The first chat with a terminals strip in sight, of up to 3 shown (1 when /terminals listed none); what it passed, and
   * the owners /terminals tagged whose chat showed no strip.
   */
  const findStrip = async () => {
    // the owners' chats first, else the leads': a chat with no terminal of its own shows no strip
    const leads = missions.filter((one) => one.lead).map((one) => one.key);
    const keys = [...new Set([...termOwners, ...leads])].slice(0, 12);
    const enough = termCount === 0 ? 1 : 3;
    const looked: string[] = [];
    const missed: string[] = [];
    let chats = 0;
    for (const key of keys) {
      if (chats >= enough) break;
      if (!(await chatOf(key))) {
        looked.push(key + " (no chat here)");
        continue;
      }

      chats++;
      // the strip draws once the live link gives the owners (termOwners) and the daemon's terminals
      const wait = termOwners.includes(key) ? 10000 : 4000;
      const seen = await page
        .locator(strip)
        .first()
        .waitFor({ state: "visible", timeout: wait })
        .then(
          () => true,
          () => false,
        );
      if (seen) return { found: key, looked, missed };
      looked.push(key);
      if (termOwners.includes(key)) missed.push(key);
    }

    return { found: "", looked, missed };
  };

  await step("mission-terms", async () => {
    const { found, looked, missed } = await findStrip();
    // an owner /terminals tagged, its chat here, and no strip after 10 s: the strip lost its terminal
    if (missed.length) {
      throw new Error(
        "no terminals strip in the chat of " + missed.join(", ") + ", which own a live terminal",
      );
    }

    if (!found) {
      return (
        "no terminals strip in this chat" + (looked.length ? " (" + looked.join(", ") + ")" : "")
      );
    }

    const count = await page.locator(strip).count();
    if (direct) return found + ": a strip of " + count + "; " + noOpen;

    const state = await openOnly(page.locator(strip).first(), page.locator(strip).first());
    return (
      found +
      ": a strip of " +
      count +
      "; the first opened (" +
      state +
      "), nothing typed; back to the chat"
    );
  });

  // Round 4: eb4db5c hides each provider's env in the daemon's config. Settings and each plugin's settings screen, read
  // only: no switch, select or button is touched. The page's text must show no secret in clear.

  /**
   * A secret's shapes, by kind: a value as a provider or a host issues it, or a secret's name with a value after it (an
   * env line). The server's marker ("(hidden by Mission)") has spaces and brackets, so it is never a value here.
   */
  const secretKinds: readonly (readonly [string, RegExp])[] = [
    ["an Anthropic key", /sk-ant-[\w-]{8,}/],
    ["an OpenAI project key", /sk-proj-[\w-]{8,}/],
    ["a GitHub token", /\bghp_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}/],
    ["an AWS key id", /\bAKIA[0-9A-Z]{16}\b/],
    ["a JWT", /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}/],
    ["a Bearer token", /\bBearer\s+[\w.~+/=-]{16,}/],
    ["a password in a URL", /\b[a-z][\w+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i],
    [
      "a secret's name with its value",
      /\b[A-Z0-9_]*(?:_KEY|SECRET|_PAT|AUTH|CREDENTIAL|PASSWORD|TOKEN)[A-Z0-9_]*["']?\s*[=:]\s*["']?[^\s"'()]{12,}/,
    ],
    [
      "a secret's name with its value",
      /\b(?:api[_-]?key|secret|token|password|credential)["']?\s*[=:]\s*["']?[^\s"'()]{12,}/i,
    ],
  ];

  /** The kind of the first secret the page shows in clear (its text, its fields' values); "" for none. Never a part of it. */
  const secretShown = async () => {
    const text = await page.locator("body").innerText();
    const fields = await page
      .locator("input:not([type='password']), textarea")
      .evaluateAll((all) => all.map((one) => ("value" in one ? String(one.value) : "")));
    const seen = [text, ...fields].join("\n");
    return secretKinds.find(([, shape]) => shape.test(seen))?.[0] ?? "";
  };

  /** The plugin settings screens Settings links to (only those of a plugin that runs in this tab). */
  let pluginScreens: string[] = [];

  await step("settings", async () => {
    await page.goto(app + "/settings", { waitUntil: "load", timeout: 30000 });
    await page.locator("[data-version]").waitFor({ state: "visible", timeout: 15000 });
    // the plugins' rows come with the daemon's list
    await page.waitForTimeout(2000);
    await scrollDownUp("[data-version]");

    const plugins = await page.locator("[aria-label^='Run '][aria-label$=' in Mission']").count();
    pluginScreens = await page
      .locator("a[href^='/settings/plugins/']")
      .evaluateAll((all) => all.map((one) => one.getAttribute("href") ?? ""));
    const secret = await secretShown();
    if (secret) throw new Error("a secret shows in clear: " + secret);

    const screens = pluginScreens.length + " settings screens";
    return plugins + " plugins that may run here; " + screens + "; no secret in clear";
  });

  /**
   * The Long-term token folds, read shut (their fields are in the page): each field must be a password field and
   * empty. Never opened, typed in, saved or made.
   */
  const tokenFields = async () => {
    const fields = await page
      .locator("[data-token] input[name='token']")
      .evaluateAll((all) =>
        all.map((one) =>
          one instanceof HTMLInputElement ? one.type + ":" + one.value.length : "?",
        ),
      );
    const clear = fields.filter((one) => one !== "password:0");
    if (clear.length) {
      throw new Error("a token field is not an empty password field: " + clear.length);
    }
    return fields.length + " token folds seen shut, each field an empty password field";
  };

  /** A Profiles or Accounts write tried on the live link (sent, or dropped by the relay): its call's name, or "". */
  const profileWrite = () => {
    const one = [...sent.keys(), ...dropped]
      .join("\n")
      .match(new RegExp([...writes].join("|").replaceAll(".", "\\.")));
    return one ? one[0] : "";
  };

  // counts only: which logins there are is the machine's, not the report's
  const loginStates = () =>
    page
      .locator("[data-accounts] [data-login] [data-status]")
      .evaluateAll((all) => all.map((one) => one.getAttribute("data-status") ?? "-"));

  const tally = (states: string[]) => {
    const by = new Map<string, number>();
    for (const one of states) by.set(one, (by.get(one) ?? 0) + 1);
    return (
      states.length + " logins (" + [...by].map(([state, n]) => n + " " + state).join(", ") + ")"
    );
  };

  /** Read the accounts again with its button, and wait until the button is back (the read ended). */
  const readAccountsAgain = async () => {
    const again = page
      .getByRole("button", { name: "Read the accounts again" })
      .filter({ visible: true })
      .first();
    await again.click();
    await page.waitForTimeout(500);
    await page.waitForFunction(
      "(() => { const b = [...document.querySelectorAll(\"[aria-label='Read the accounts again']\")].find((one) => one.offsetParent); return Boolean(b) && !b.disabled; })()",
      undefined,
      { timeout: 30000 },
    );
    return loginStates();
  };

  /** The accounts read again: its login states, the alert it shows (or ""), and how many servers say no login shows. */
  const accountsAgain = async () => {
    const second = await readAccountsAgain();
    const alert = page.locator("[data-accounts-tab] [role='alert']").filter({ visible: true });
    const failed = (await alert.count()) ? await alert.first().innerText() : "";
    if (!second.length) {
      throw new Error("no login row after a read again" + (failed ? ": " + failed : ""));
    }

    const notes = await page.locator("[data-server-note]").count();
    return { second, failed, notes };
  };

  /** No secret in clear, each token field an empty password field, and no write tried: what the token fields say. */
  const nothingLeaked = async () => {
    const secret = await secretShown();
    if (secret) throw new Error("a secret shows in clear: " + secret);

    const tokens = await tokenFields();
    const wrote = profileWrite();
    if (wrote) throw new Error("a write was tried: " + wrote);
    return tokens;
  };

  /** One login's page: on a phone it opens as its own page, wide beside the list; nothing in it pressed. */
  const openLogin = async () => {
    const login = page.locator("[data-accounts] a[data-login]").filter({ visible: true }).first();
    if (!(await login.count())) return "no login to open";
    await login.scrollIntoViewIfNeeded({ timeout: 10000 });
    await login.click();

    const detail = page.locator("[data-login-detail]").filter({ visible: true }).first();
    await detail.waitFor({ state: "visible", timeout: 15000 });
    await readIn(detail, "a login's page");
    return (
      "a login's page opened (" +
      (await detail.locator("button").count()) +
      " buttons seen, none tapped)"
    );
  };

  // Accounts as a list of logins and the one opened beside it (mission/horrible-account, live 0543): the list read, read
  // again, and one login's page opened; nothing pressed that signs in, adds, moves or probes
  await step("profiles", async () => {
    await page.goto(app + "/accounts", { waitUntil: "load", timeout: 30000 });
    const ready = "[data-accounts] [data-login], [data-accounts-tab] [role='alert']";
    await page.waitForSelector(ready, { state: "attached", timeout: 20000 });
    const first = await loginStates();
    const needs = await page
      .locator("[data-needs-you] [data-needs], [data-needs-you] [data-needs-server]")
      .count();

    const { second, failed, notes } = await accountsAgain();

    const opened = await openLogin();
    const said = await page.evaluate(
      "document.querySelector('[data-accounts-tab]')?.parentElement?.textContent ?? ''",
    );
    const tokens = await nothingLeaked();

    // an account's email is a personal fact: named, never kept
    const email = /[\w.+-]+@[\w-]+\.[\w.-]+/.test(String(said))
      ? "; an email shows in clear (not kept)"
      : "";
    if (page.url().includes("/accounts/")) {
      await page.goto(app + "/accounts", { waitUntil: "load", timeout: 30000 });
    }
    return [
      tally(first) + "; needs you " + needs,
      "read again: " +
        tally(second) +
        (first.length === second.length ? "" : " (the count changed)"),
      ...(failed ? ["an alert: " + failed.slice(0, 120)] : []),
      ...(notes ? [notes + " servers say their logins do not show"] : []),
      opened + email,
      tokens,
    ].join("; ");
  });

  await step("plugin-settings", async () => {
    if (!pluginScreens.length) {
      return "Skipped because Settings linked no plugin screens. Plugin settings remain unverified.";
    }

    const seen: string[] = [];
    // the steps between (profiles) leave Settings: the plugin links are only there
    await page.goto(app + "/settings", { waitUntil: "load", timeout: 30000 });
    await page.locator("[data-version]").waitFor({ state: "visible", timeout: 15000 });
    for (const href of pluginScreens) {
      const link = page.locator("a[href=" + JSON.stringify(href) + "]");
      await link.first().click();
      await page.waitForURL((url) => url.pathname === href, { timeout: 10000 });
      await page.waitForTimeout(2000);

      const secret = await secretShown();
      if (secret) throw new Error(href + ": a secret shows in clear: " + secret);
      const alerts = await page.locator("[role='alert']").count();
      seen.push(href + (alerts ? " (an alert)" : ""));
      await page.goBack();
      await page.locator("[data-version]").waitFor({ state: "visible", timeout: 10000 });
    }

    return seen.length + " screens read: " + seen.join(", ") + "; no secret in clear";
  });

  // b-cold-links: each direct link opened cold, as a link from outside opens it: a fresh context, no service worker,
  // nothing cached. The frame (the rail) draws from the page's first data before the socket opens, and the content
  // comes; each time is from the page's start (performance.now()). Only reads: no button is pressed.
  const coldProbe = (content: string, empty: string) =>
    "(() => { const w = window; const c = (w.__cold = { first: false, splash: 0, rail: 0, socket: 0, data: 0, content: 0 }); " +
    "const W = w.WebSocket; w.WebSocket = class extends W { constructor(...a) { super(...a); " +
    "this.addEventListener('open', () => { c.socket ||= performance.now(); }); " +
    "this.addEventListener('message', () => { if (c.data) return; const t = performance.now(); " +
    "if (!c.rail && seen(\"[aria-label='Places']\")) c.rail = t; c.data = t; }); } }; " +
    "const seen = (s) => [...document.querySelectorAll(s)].some((e) => e.getClientRects().length > 0); " +
    "const tick = () => { const t = performance.now(); if (document.getElementById('first')) c.first = true; " +
    "if (!c.splash && seen('[data-splash]')) c.splash = t; " +
    "if (!c.rail && seen(\"[aria-label='Places']\")) c.rail = t; " +
    "const none = " +
    JSON.stringify(empty) +
    "; " +
    "if (!c.content && (seen(" +
    JSON.stringify(content) +
    ") || (none && document.body?.innerText.includes(none)))) c.content = t; " +
    "if (t < 30000) requestAnimationFrame(tick); }; requestAnimationFrame(tick); })()";

  const Cold = z.object({
    first: z.boolean(),
    splash: z.number(),
    rail: z.number(),
    socket: z.number(),
    data: z.number(),
    content: z.number(),
  });

  /**
   * What a cold open showed: it passes when the page carried its first data, the rail drew before the socket brought
   * any (on this box the socket opens within a few ms of the app's start, so its open alone says little), and the
   * content came.
   */
  const coldSaid = (name: string, seen: z.infer<typeof Cold>) => {
    const framed = seen.rail > 0 && (seen.data === 0 || seen.rail <= seen.data);
    const ok = seen.first && framed && seen.content > 0;
    const ms = (at: number) => (at > 0 ? Math.round(at) + " ms" : "none");
    const parts = [
      "first data " + (seen.first ? "yes" : "no"),
      "rail " + ms(seen.rail),
      "socket open " + ms(seen.socket),
      "first socket data " + ms(seen.data),
      "content " + ms(seen.content),
      ...(seen.splash > 0 ? ["splash seen"] : []),
    ];
    return { ok, line: name + (ok ? " ok: " : " FAILED: ") + parts.join(", ") };
  };

  /** One link opened cold: what came and when, and an attribute of the first match of a selector (the next link's id). */
  const cold = async (
    name: string,
    path: string,
    content: string,
    empty: string,
    take: [string, string],
  ) => {
    const fresh = await browser.newContext({ ...viewports[view], serviceWorkers: "block" });
    if (proxy) {
      await fresh.addCookies([
        { name: tokenName, value: token, url: app, httpOnly: true, sameSite: "Strict" },
      ]);
    }

    try {
      const tab = await fresh.newPage();
      // Challenge the first paint with a slow link. Release data once the rail draws, or after
      // five seconds so a page waiting on the link still fails the original ordering check.
      await tab.routeWebSocket("**", (socket) => {
        const upstream = socket.connectToServer();
        const rail = tab
          .locator("[aria-label='Places']")
          .filter({ visible: true })
          .first()
          .waitFor({ timeout: 5000 })
          .catch(() => undefined);
        upstream.onMessage((frame) => void rail.then(() => socket.send(frame)));
      });
      await tab.addInitScript({ content: coldProbe(content, empty) });
      const went = await tab
        .goto(app + path, { waitUntil: "load", timeout: 30000 })
        .then(() => "")
        .catch((error: unknown) => String(error).split("\n")[0] ?? "the page did not load");
      if (went) return { ok: false, line: name + " FAILED: " + went.replace(app, ""), taken: "" };

      await tab
        .waitForFunction(
          "(() => { const c = window.__cold; return !!c && c.content > 0; })()",
          undefined,
          {
            timeout: 15000,
          },
        )
        .catch(() => undefined);

      const seen = Cold.parse(await tab.evaluate("window.__cold"));
      const taken = take[0]
        ? await tab
            .locator(take[0])
            .first()
            .getAttribute(take[1], { timeout: 3000 })
            .catch(() => null)
        : null;
      return { ...coldSaid(name, seen), taken: taken ?? "" };
    } finally {
      await fresh.close().catch(() => undefined);
    }
  };

  /** No id to open the next link with: the link is skipped, and says why. */
  const coldSkip = (name: string, why: string) => ({
    ok: true,
    line: name + " skipped: " + why,
    taken: "",
  });

  await step("cold-links", async () => {
    const none: [string, string] = ["", ""];
    const spaces = await cold(
      "/workspaces",
      "/workspaces",
      "[data-spaces='ready'] [data-space]",
      "",
      ["[data-space]", "data-space"],
    );
    const space = encodeURIComponent(spaces.taken);
    const filesName = "/workspaces/{space}/files";
    const files = space
      ? await cold(
          filesName,
          "/workspaces/" + space + "/files",
          "[data-files] [data-entry], [data-files] [role='alert']",
          "This folder is empty.",
          ["[data-entry] a[href*='/file?']", "href"],
        )
      : coldSkip(filesName, "no workspace listed");
    const fileName = "/workspaces/{space}/file";
    const file = files.taken
      ? await cold(
          fileName,
          files.taken,
          "[data-file-bar], [data-file] [role='alert'], [data-file] p",
          "",
          none,
        )
      : coldSkip(fileName, "no file in the workspace's top folder");

    // a project's chat, not a scratch one: an empty scratch chat has no line to wait for
    const chatsMenu = "nav[aria-label='Chats menu']";
    const chats = await cold(
      "/chats",
      "/chats",
      chatsMenu + " a[data-chat]",
      "No chats in a project yet.",
      [chatsMenu + " section:not([data-scratch]) a[data-chat]", "href"],
    );
    const chat = chats.taken
      ? await cold(
          "/chats/{agent}",
          chats.taken,
          "[data-scroller] [data-at], [data-scroller] [data-steps]",
          "",
          none,
        )
      : coldSkip("/chats/{agent}", "no chat listed");

    // a host's id from Settings, read on the sweep's own page
    await toSettings();
    const hostLink = await page
      .locator("a[href^='/hosts/']")
      .first()
      .getAttribute("href", { timeout: 10000 })
      .catch(() => null);
    const host = hostLink
      ? await cold(
          "/hosts/{server}",
          hostLink,
          "[data-host-page] li, [data-host-page] [role='alert']",
          "No workspaces on this host.",
          none,
        )
      : coldSkip("/hosts/{server}", "Settings lists no host to open");
    const terminals = await cold(
      "/terminals",
      "/terminals",
      "[data-terminal]",
      "No terminals",
      none,
    );

    const said = [spaces, files, file, chats, chat, host, terminals];
    const failed = said.filter((one) => !one.ok);
    const report = said.map((one) => one.line).join("; ");
    if (failed.length) {
      throw new Error(failed.length + " of " + said.length + " cold links failed: " + report);
    }
    return report;
  });

  await page.close();

  return { build, steps, sent: Object.fromEntries(sent) };
};

/**
 * The soak's tour: up to ten chats, mission chats first and the agents' chats after, with `end` (--tour-end, a chat's
 * path) last when the page links it; each opened in the app (its router, as a click would, not a new load) and read for
 * 30 s. Read only.
 */
const tour = async (
  page: Page,
  end: string,
  visits: { path: string; s: number; shown: string; rows: number }[],
  began: number,
  sample: () => Promise<void>,
) => {
  await page.waitForSelector("li > a[href^='/agents/']", { timeout: 30000 }).catch(() => undefined);
  const found = z
    .array(z.string())
    .parse(
      await page.evaluate(
        "[...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href') || '').filter((h) => /^\\/(m\\/[^/]+\\/[^/]+|agents\\/(?!archived)[^/]+)$/.test(h))",
      ),
    );
  const unique = [...new Set(found)].filter((one) => one !== end);
  const chosen = [
    ...unique.filter((one) => one.startsWith("/m/")).slice(0, 4),
    ...unique.filter((one) => one.startsWith("/agents/")),
  ].slice(0, 9);
  const paths = found.includes(end) ? [...chosen, end] : chosen;

  for (const path of paths) {
    await page.evaluate(
      "((to) => { history.pushState({ __TSR_index: ((history.state && history.state.__TSR_index) || 0) + 1 }, '', to); dispatchEvent(new PopStateEvent('popstate', { state: history.state })); })(" +
        JSON.stringify(path) +
        ")",
    );
    await page.waitForTimeout(30000);
    await sample();
    const seen = z
      .object({ shown: z.string(), rows: z.number() })
      .parse(
        await page.evaluate(
          "({ shown: location.pathname, rows: document.querySelectorAll('[data-scroller] [data-at]').length })",
        ),
      );
    visits.push({ path, s: Math.round((Date.now() - began) / 1000), ...seen });
  }
};

/**
 * The live link's frames, as the soak hears them: how many since the last `taken()`, and each agent named in them with
 * the seconds it was heard at.
 */
const heard = (cdp: CDPSession, began: number) => {
  let frames = 0;
  const agentsHeard: Record<string, number[]> = {};
  cdp.on("Network.webSocketFrameReceived", (said: { response: { payloadData: string } }) => {
    frames++;
    const s = Math.round((Date.now() - began) / 1000);
    for (const one of said.response.payloadData.matchAll(/"agentId":"([^"]+)"/g)) {
      const id = one[1] ?? "";
      const times = (agentsHeard[id] ??= []);
      if (times.at(-1) !== s) times.push(s);
    }
  });

  const taken = () => {
    const count = frames;
    frames = 0;
    return count;
  };
  return { taken, agentsHeard };
};

/**
 * A soak (--soak "/m/<project>/<slug>=20,/settings=10,tour=10"): each path opened at --soak-size (WxH, else the
 * desktop view's size) and left alone for its
 * minutes, every 30 s the page's metrics (CDP Performance) and the chat's rows and elements; a heap snapshot (after a
 * collection) at minute 2, half way and at the end, for the three-snapshot technique. Read only, as the sweep.
 */
const soak = async (context: BrowserContext, path: string, minutes: number, name: string) => {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Network.enable");
  const began = Date.now();
  const series: Record<string, number>[] = [];
  const snaps: string[] = [];
  // a tour ("tour=10"): ten chats one after another, 30 s each, then the minutes on the last
  const touring = path === "tour";
  const { total, start } = touring
    ? { total: minutes + 5, start: "/agents" }
    : { total: minutes, start: path };
  const at = [2, total / 2, total].map((one) => one * 60000);
  const visits: { path: string; s: number; shown: string; rows: number }[] = [];
  const { taken, agentsHeard } = heard(cdp, began);

  const sample = async () => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const kept = new Set([
      "JSHeapUsedSize",
      "JSHeapTotalSize",
      "Nodes",
      "JSEventListeners",
      "Documents",
      "Frames",
      "LayoutObjects",
    ]);
    const counts = z
      .object({ rows: z.number(), elements: z.number() })
      .parse(
        await page.evaluate(
          "(() => { const s = document.querySelector('[data-scroller]'); return { rows: s ? s.querySelectorAll('[data-at]').length : 0, elements: s ? s.getElementsByTagName('*').length : 0 }; })()",
        ),
      );
    series.push({
      s: Math.round((Date.now() - began) / 1000),
      frames: taken(),
      ...Object.fromEntries(
        metrics.filter((one) => kept.has(one.name)).map((one) => [one.name, one.value]),
      ),
      ...counts,
    });
  };

  const snapshot = async () => {
    const file = heapDir + "/" + name + "-" + (snaps.length + 1) + ".heapsnapshot";
    const writer = Bun.file(file).writer();
    const chunk = (said: { chunk: string }) => void writer.write(said.chunk);
    cdp.on("HeapProfiler.addHeapSnapshotChunk", chunk);

    await cdp.send("HeapProfiler.enable");
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });

    cdp.off("HeapProfiler.addHeapSnapshotChunk", chunk);
    await writer.end();
    snaps.push(file);
    console.error(name, "snapshot", snaps.length, "at", Math.round((Date.now() - began) / 1000));
  };

  // whatever throws: what was sampled is written
  try {
    await page.goto(app + start, { waitUntil: "load", timeout: 30000 });
    if (touring) await tour(page, tourEnd, visits, began, sample);

    while (Date.now() - began < total * 60000) {
      await sample();
      const due = snaps.length < at.length && Date.now() - began >= (at[snaps.length] ?? 0) - 15000;
      if (due) await snapshot();
      await page.waitForTimeout(30000);
    }

    await sample();
    if (snaps.length < at.length) await snapshot();
  } finally {
    await Bun.write(
      out + "/" + name + "-series.json",
      JSON.stringify({ series, visits, agentsHeard }, null, 1),
    );
    await page.close();
  }
  return { path, minutes, samples: series.length, snaps, visits };
};

const report: {
  /** A soak's paths, each sampled; none in a sweep. */
  soaks?: Awaited<ReturnType<typeof soak>>[];
  at: string;
  base: string;
  /** The live build, from the page's mission-build stamp. */
  build: string;
  relay: Record<string, number>;
  telemetry: { records: number; seconds: number; top: ReturnType<typeof topOf> };
  dropped: string[];
  failed: string[];
  views: Record<string, Awaited<ReturnType<typeof sweep>>>;
} = {
  at: new Date().toISOString(),
  base: direct ? "(direct, no relay)" : "(through the relay, from SWEEP_URL or the bench config)",
  build: "",
  relay: {},
  telemetry: { records: 0, seconds: 0, top: [] },
  dropped: [],
  failed: [],
  views: {},
};

/** When the view's video began (SWEEP_VIDEO): pick says each switch's second in it. */
let videoStart = Date.now();
const browser = await chromium.launch();

/** The soak's paths and minutes, from --soak "/path=minutes,…"; none: the sweep runs. */
const soaks = flag("soak", "")
  .split(",")
  .filter(Boolean)
  .map((one) => {
    const [path = "/", minutes = "10"] = one.split("=");
    return { path, minutes: Number(minutes) };
  });

/** The tour's last chat (--tour-end, a chat's path); none by default. */
const tourEnd = flag("tour-end", "");

/** The soak's window, --soak-size WxH; else the desktop view's. */
const [soakWidth = 0, soakHeight = 0] = flag("soak-size", "").split("x").map(Number);

const soakSize =
  soakWidth > 0 && soakHeight > 0
    ? { width: soakWidth, height: soakHeight }
    : viewports.desktop.viewport;

/** Where the heap snapshots go: they hold what the page held, so only this user reads them. */
const heapDir = out + "/heap";

// three snapshots, the first at minute 2: a soak needs 3 minutes at least
const short = soaks.find((one) => !Number.isFinite(one.minutes) || one.minutes < 3);
if (short) throw new Error("--soak: " + short.path + " needs 3 or more minutes");

// whatever throws: the browser shuts, the relay stops and the report is written
try {
  // a soak: each path in its own context at once, at --soak-size; the heap snapshots in a folder only this user reads
  if (soaks.length) await mkdir(heapDir, { recursive: true, mode: 0o700 });
  report.soaks = await Promise.all(
    soaks.map(async (one, at) => {
      const context = await browser.newContext({ viewport: soakSize });
      if (proxy) {
        await context.addCookies([
          { name: tokenName, value: token, url: app, httpOnly: true, sameSite: "Strict" },
        ]);
      }

      try {
        return await soak(context, one.path, one.minutes, "soak" + (at + 1));
      } finally {
        await context.close().catch(() => undefined);
      }
    }),
  );

  for (const view of ["phone", "desktop"] as const) {
    if (soaks.length) break;
    if (only && only !== view) continue;

    const context = await browser.newContext({
      ...viewports[view],
      // SWEEP_VIDEO=<dir>: a video of each view, to see a switch frame by frame (pick logs its second in the video)
      ...(process.env.SWEEP_VIDEO
        ? {
            recordVideo: {
              dir: process.env.SWEEP_VIDEO + "/" + view,
              size: viewports[view].viewport,
            },
          }
        : {}),
    });
    videoStart = Date.now();
    if (proxy) {
      await context.addCookies([
        { name: tokenName, value: token, url: app, httpOnly: true, sameSite: "Strict" },
      ]);
    }

    // whatever throws: the network is given back and the context shuts
    try {
      report.views[view] = await sweep(context, view);
    } finally {
      await context.setOffline(false).catch(() => undefined);
      await context.close().catch(() => undefined);
    }
  }
} finally {
  await browser.close().catch(() => undefined);

  report.build = Object.values(report.views).find((one) => one.build)?.build ?? "";
  report.relay = Object.fromEntries(relayed);
  const seconds = (Date.now() - Date.parse(report.at)) / 1000;
  report.telemetry = { records: recordsOf(tallies.run), seconds, top: topOf(tallies.run, seconds) };
  report.dropped = dropped;
  report.failed = Object.values(report.views).flatMap((one) =>
    one.steps
      .filter((each) => !each.ok)
      .map((each) => each.view + " " + each.step + ": " + each.note),
  );

  await Bun.write(out + "/report.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.error("report: " + out + "/report.json");
  // after the report: a relay that fails to stop loses nothing
  await proxy
    ?.stop(true)
    .catch((error: unknown) => console.error("the relay did not stop: " + String(error)));
}

if (report.dropped.length) console.error("dropped on the live link: " + report.dropped.join("; "));

process.exit(report.failed.length || report.dropped.length ? 1 : 0);
