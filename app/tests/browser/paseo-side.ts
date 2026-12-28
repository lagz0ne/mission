import {
  type Capsule,
  channel,
  type Clock,
  createScope,
  operation,
  type Scope,
} from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { z } from "zod/mini";

import { menuOrder, menus, order } from "@/board/order";
import { inspect } from "@/inspect";
import type { Drawn } from "@/inspect/contract";
import type { CopyLine } from "@/inspect/copy-contract";
import { inspectErrors } from "@/inspect/errors";
import { accountArchive } from "@/paseo/account-archive.server";
import type {
  AccountAdd,
  AccountAdded,
  EnginesChange,
  StrategyBook,
  StrategyChange,
  EnginesRead,
  EnginesSaved,
  LoginBook,
  LoginsFrame,
  Pairing,
  pairing,
  ProbeAnswer,
} from "@/paseo/account-contract";
import { accountMove, accountWork } from "@/paseo/account-move.server";
import type { OldRead, Reloaded, ReloadAsk } from "@/paseo/account-reload-contract";
import { accountRetire } from "@/paseo/account-retire.server";
import { accountCall, accountChange } from "@/paseo/accounts.server";
import { bridge } from "@/paseo/bridge";
import { link, paseoServer, type Link, type SpaceTold, type Told } from "@/paseo/bridge.server";
import type { CloudAsk, CloudBook } from "@/paseo/cloudflare-contract";
import { paseoApi, type ProfileTokenSaved } from "@/paseo/contract";
import type { GithubFrame, GithubLogin } from "@/paseo/github-contract";
import { harnessRead, harnessSet } from "@/paseo/harness.server";
import type { MoveReply, MoveRequest } from "@/paseo/move-contract";
import type { RolePromptsRead } from "@/paseo/role-prompts-contract";
import { pairAccount } from "@/paseo/pairing.server";
import { profileSignIn, profilesRead, profileToken, usageRead } from "@/paseo/profiles.server";
import type { RoleBook, RoleChange } from "@/paseo/roles-contract";
import { termOwners, terms, termsApi } from "@/terms/contract";

import { githubSide } from "./github-side";

// Paseo's side of a test: Mission's server with its bridge on a fake daemon link, and what a tab
// installs to reach it. Only the daemon is fake; the mirror, the calls and the wire are the app's.

type Capsules = readonly Capsule.Installable[];

type Presets = NonNullable<Scope.RootOptions["presets"]>;

type Entries = Extract<Told, { kind: "all" }>["entries"];

type Spaces = Extract<SpaceTold, { kind: "spaces" }>["entries"];

/**
 * A daemon link with these agents (as the daemon lists them), told at each watch; `down`: out of
 * reach; `more`: its timelines, calls and watches. `tell` sends a change; `sent` keeps each message as `<agent>: <text>`. "boom" is refused,
 * as by a closed agent, and a text that ends in "unsent" fails, as when Paseo is down. `permits` keeps each answer to a
 * permission as `<agent> <request> <answer>`; the request "gone" is refused, as one already answered.
 */
export function fakeLink(
  entries: Entries,
  down = false,
  more: Partial<
    Pick<
      Link,
      | "send"
      | "upload"
      | "timeline"
      | "follow"
      | "permit"
      | "call"
      | "observe"
      | "term"
      | "input"
      | "host"
      | "watchHost"
      | "hosts"
      | "besideId"
      | "file"
    >
  > = {},
  spaces: Spaces = [],
) {
  const listeners = new Set<(told: Told) => void>();
  const spaceListeners = new Set<(told: SpaceTold) => void>();
  const sent: string[] = [];
  const permits: string[] = [];

  const link: Link = {
    watch: (listener) => {
      listeners.add(listener);
      const first = setTimeout(() => {
        listener({ kind: "reach", reach: down ? "out" : "on" });
        if (!down) listener({ kind: "all", entries });
      }, 0);
      return () => {
        clearTimeout(first);
        listeners.delete(listener);
      };
    },
    watchSpaces: (listener) => {
      spaceListeners.add(listener);
      const first = setTimeout(() => {
        if (down) return;
        listener({ kind: "spaces", entries: spaces });
        listener({ kind: "labels", labels: [] });
      }, 0);
      return () => {
        clearTimeout(first);
        spaceListeners.delete(listener);
      };
    },
    send: async (agent, text) => {
      if (text === "boom") throw new Error("agent a1 is closed");
      if (text.endsWith("unsent")) throw new Error("Paseo is down");
      sent.push(`${agent}: ${text}`);
    },
    upload: () => Promise.reject(new Error("no uploads in this test")),
    timeline: () => Promise.reject(new Error("no timelines in this test")),
    follow: () => () => undefined,
    permit: async (agent, request, answer) => {
      if (request === "gone") throw new Error(`agent ${agent} has no permission ${request}`);
      permits.push(`${agent} ${request} ${JSON.stringify(answer)}`);
    },
    call: () => Promise.reject(new Error("no calls in this test")),
    observe: () => () => undefined,
    term: (terminal, listener) => {
      listener({ kind: "end", error: `no terminal ${terminal} in this test` });
      return () => undefined;
    },
    input: () => {
      throw new Error("no terminals in this test");
    },
    host: async (server) => {
      throw new Error(`no host ${server} in this test`);
    },
    watchHost: () => () => undefined,
    hosts: async () => ({ self: { label: "home" }, hosts: [] }),
    file: async (_dir, path) => {
      throw new Error(`no file ${path} in this test`);
    },
    ...more,
  };
  const tell = (told: Told) => listeners.forEach((listener) => listener(told));
  const tellSpaces = (told: SpaceTold) => spaceListeners.forEach((listener) => listener(told));
  return { link, sent, permits, tell, tellSpaces };
}

/** The server's half: Paseo's bridge on `fake`, the services it serves, the preset of its link. */
/** The server's menu order, in memory, as order.server.ts keeps it without a file (that one reads the disk). */
const keptOrder = operation({
  label: "test.side.order",
  input: menuOrder,
  depends: { kept: order.controller },
  run: ({ kept }, { input }) => {
    kept.set(input);
    return input;
  },
});

/** A scratch chat's folder, as scratch.server.ts makes one, with no disk (a tab has none). */
const madeScratch = operation({
  label: "test.side.scratch",
  input: z.object({}),
  depends: {},
  run: () => ({ kind: "made", cwd: "/scratch/2026-12-16-test" }) as const,
});

/** A terminal's owner, kept in memory as owners.server.ts keeps it from its file (that one reads the disk). */
const ownedTerm = operation({
  label: "test.side.own",
  input: termsApi["terms.own"].input,
  depends: { owners: termOwners.controller },
  run: ({ owners }, { input }) => {
    // an owner clears a hand-over, as owners.server.ts reads it
    owners.set({ ...input, t: "2026-12-16T08:00:00Z", handedTo: "" });
    return { kind: "written" } as const;
  },
});

/** A terminal's end, in memory: it has no owner from now on. */
const endedTerm = operation({
  label: "test.side.end",
  input: termsApi["terms.end"].input,
  depends: { owners: termOwners.controller },
  run: ({ owners }, { input }) => {
    owners.delete({ id: input.id });
    return { kind: "written" } as const;
  },
});

/** A terminal handed to a mission or taken back, in memory; one with no owner too (its owner ""), as the server reads it. */
const handedTerm = operation({
  label: "test.side.hand",
  input: termsApi["terms.hand"].input,
  depends: { owners: termOwners.controller },
  run: ({ owners }, { input }) => {
    const was = owners.get().find((one) => one.id === input.id) ?? {
      id: input.id,
      owner: "",
      name: "",
      t: "",
      made: false,
    };
    if (was.owner === "" && input.to === "") owners.delete({ id: input.id });
    else owners.set({ ...was, handedTo: input.to });

    return { kind: "written" } as const;
  },
});

export const roleSide: { wait?: Promise<void>; book: RoleBook | null; changes: RoleChange[] } = {
  book: null,
  changes: [],
};

const rolesSaid = operation({
  label: "test.roles.read",
  input: paseoApi["roles.read"].input,
  run: async () => {
    await roleSide.wait;
    return roleSide.book;
  },
});

export const rolePromptsNow: {
  wait?: Promise<void>;
  answer: RolePromptsRead;
  calls: number;
  next?: () => Promise<RolePromptsRead>;
} = {
  answer: { kind: "failed" },
  calls: 0,
};

const rolePromptsSaid = operation({
  label: "test.rolePrompts.read",
  input: paseoApi["rolePrompts.read"].input,
  run: async () => {
    rolePromptsNow.calls += 1;
    if (rolePromptsNow.next) return rolePromptsNow.next();
    await rolePromptsNow.wait;
    return rolePromptsNow.answer;
  },
});

const rolesWrote = operation({
  label: "test.roles.set",
  input: paseoApi["roles.set"].input,
  run: (_, { input }): EnginesSaved => {
    roleSide.changes.push(input);
    return { kind: "saved" };
  },
});

export const strategyNow: {
  wait?: Promise<void>;
  failRead?: boolean;
  current: StrategyBook["current"];
  changes: StrategyChange[];
} = {
  current: {},
  changes: [],
};

export const readyNow: {
  read: (input: {
    project: string;
    host: string;
  }) => Promise<string[] | "unsupported" | "unanswered">;
} = { read: async () => "unsupported" };

export const moveNow: { read: (input: MoveRequest) => Promise<MoveReply> } = {
  read: async () => null,
};

const readySaid = operation({
  label: "test.ready.read",
  input: paseoApi["ready.read"].input,
  run: (_, { input }) => readyNow.read(input),
});

const moveSaid = operation({
  label: "test.move.read",
  input: paseoApi["move.read"].input,
  run: (_, { input }) => moveNow.read(input),
});

const strategySaid = operation({
  label: "test.strategy.read",
  input: paseoApi["strategy.read"].input,
  run: async (): Promise<StrategyBook> => {
    await strategyNow.wait;
    if (strategyNow.failRead) throw Error("read lost");
    return {
      current: { ...strategyNow.current },
      offered: {
        fallback: ["configured", "same-family-first", "same-family-only"],
        running: ["after-turn", "interrupt"],
        recover: ["stay"],
      },
    };
  },
});

const strategyWrote = operation({
  label: "test.strategy.set",
  input: paseoApi["strategy.set"].input,
  run: (_, { input }): EnginesSaved => {
    strategyNow.changes.push(input);
    if ((strategyNow.current[input.key] ?? null) !== input.was) {
      return { kind: "refused", changed: true, why: "Choice changed." };
    }

    strategyNow.current[input.key] = input.value;
    return { kind: "saved" };
  },
});

/** Set it and the test server's Engines read fails, as a server whose config file does not read. */
export const testCap = { modes: ["auto", "acceptEdits", "auto-review"] };
export const enginesDown = { now: false, memory: false };
export const firstRolling = { id: "claude" };

/** Each Engines change a test server was asked to write, in order. */
export const enginesChanges: EnginesChange[] = [];

/** A change another program writes just before the next one a tab asks for: that one is refused, as made from an old read. */
export const enginesOther: { next: EnginesChange | null } = { next: null };

/** Engines > Defaults, changed: kept in memory; a lead on "nobody" is refused, as the daemon offers no such account. */
const enginesWrote = operation({
  label: "test.side.engines.set",
  input: paseoApi["engines.set"].input,
  run: (_, { input }): EnginesSaved => {
    if (input.lead.provider === "nobody") {
      return { kind: "refused", why: "nobody is no account that is on here" };
    }

    if (enginesOther.next) {
      enginesChanges.push(enginesOther.next);
      enginesOther.next = null;
      return { kind: "refused", why: "The defaults changed in the meantime.", changed: true };
    }

    enginesChanges.push(input);
    return { kind: "saved" };
  },
});

/** The mission config's defaults, as a test server answers them: one account to roll to; a saved change's lead and
 *  fallback show from then on, so a read after a save differs. */
export const enginesSaid = operation({
  label: "test.side.engines",
  input: paseoApi["engines.read"].input,
  run: async (): Promise<EnginesRead> =>
    enginesDown.now
      ? { kind: "failed", error: "config.json does not read" }
      : {
          kind: "read",
          lead: enginesChanges.at(-1)?.lead ?? { provider: "claude", model: "opus" },
          mode: "auto",
          thinking: "high",
          ctxMax: 400_000,
          doerModes: testCap.modes,
          rotation: {
            switchAt: 95,
            fallback: enginesChanges.at(-1)?.rotation?.fallback ?? [],
            rooms: [
              {
                id: firstRolling.id,
                out: true,
                room: 0,
                back: "2026-12-21T07:00:00Z",
                why: "weekly full",
              },
              { id: "work", out: false, room: 60, back: "", why: "" },
            ],
            next: enginesDown.memory
              ? { account: null, why: "Couldn’t read Mission’s account checks." }
              : { account: "work", why: "" },
          },
        },
});

/**
 * Accounts as logins, as a test server answers them: none, unless a test sets its own (account-book.server.ts reads
 * the config with node:fs).
 */
export const loginsNow: {
  book: LoginBook;
  /** the book a management read gets (accounts.book with management: true), when it differs: the real server's does */
  managed?: LoginBook;
  /** the list's read (the overview, not management) fails, as a server out of reach does */
  overviewFails?: boolean;
  /** a read that comes in frames, as each linked server answers */
  follow?: (send: (frame: LoginsFrame) => void, management: boolean) => Promise<void>;
  /** gh's logins, as the server tells them */
  github: GithubLogin[];
  /** they come in frames, as each machine answers */
  githubFollow?: (send: (frame: GithubFrame) => void) => Promise<void>;
  /** what each read of them asked for */
  githubAsked: { fresh?: boolean | undefined }[];
  /** each read asked of the test server */
  reads: number;
  /** what each read that comes in frames asked for */
  asked: { management?: boolean | undefined; fresh?: boolean | undefined }[];
  /** a read waits on this before it answers, with the book as it was when asked */
  wait: () => Promise<void>;
} = {
  book: { kind: "read", home: "home", logins: [], servers: [], note: "" },
  github: [],
  githubAsked: [],
  reads: 0,
  asked: [],
  wait: async () => undefined,
};

const loginsSaid = operation({
  label: "test.side.logins",
  input: paseoApi["accounts.book"].input,
  run: async (_, { input }): Promise<LoginBook> => {
    loginsNow.reads++;
    const book = (input.management && loginsNow.managed) || loginsNow.book;
    await loginsNow.wait();
    if (!input.management && loginsNow.overviewFails) throw Error("out of reach");
    return book;
  },
});

/** The same as it comes: a test's own frames, else its book in one. */
const loginsCome = operation({
  label: "test.side.logins.follow",
  input: paseoApi["accounts.follow"].input,
  depends: { loginsSaid, channel },
  run: async ({ loginsSaid, channel }, { input }) => {
    const { management } = input;
    loginsNow.asked.push(input);
    if (loginsNow.follow) {
      return loginsNow.follow((frame) => channel.send(frame), management === true);
    }

    const book = await loginsSaid.run({ input: management ? { management } : {} });
    channel.send({ book, done: true });
  },
});

/** gh's logins as they come: a test's own frames, else all in one. */
export const cloudSide: { answer?: (input: CloudAsk) => CloudBook } = {};

const cloudAnswer = operation({
  label: "test.side.cloudflare",
  input: paseoApi["accounts.cloudflare"].input,
  run: (_, { input }): CloudBook =>
    cloudSide.answer?.(input) ?? { keys: [], projects: {}, error: "" },
});

const githubCome = operation({
  label: "test.side.github",
  input: paseoApi["accounts.github"].input,
  depends: { channel },
  run: async ({ channel }, { input }) => {
    loginsNow.githubAsked.push(input);
    if (loginsNow.githubFollow) return loginsNow.githubFollow((frame) => channel.send(frame));
    channel.send({ logins: loginsNow.github });
  },
});

/**
 * A probe by hand, as a test server answers it: refused, unless a test sets its own answer (account-probe.server.ts
 * sends a real request).
 */
export const probeNow: { answer: (ask: { server: string; provider: string }) => ProbeAnswer } = {
  answer: () => ({ kind: "refused", why: "not a token" }),
};

export const pairNow: {
  answer?: (request: z.infer<typeof pairing>) => Pairing | Promise<Pairing>;
} = {};

const pairSaid = operation({
  label: "test.side.pair",
  input: paseoApi["profiles.pair"].input,
  run: async (_, { input }) => pairNow.answer!(input),
});

export const updateNow = { calls: 0 };

const updateSaid = operation({
  label: "test.side.updates",
  input: paseoApi["updates.check"].input,
  run: () => {
    updateNow.calls++;
    return true;
  },
});

const probeSaid = operation({
  label: "test.side.probe",
  input: paseoApi["accounts.probe"].input,
  run: (_, { input }): ProbeAnswer => probeNow.answer(input),
});

/**
 * Add an account, as a test server answers it: refused, unless a test sets its own answer (account-add.server.ts reads
 * the server's disk and hashes with node:crypto). Each ask is kept, its secret replaced by "secret".
 */
export const addNow: {
  answer: (ask: AccountAdd) => AccountAdded | Promise<AccountAdded>;
  asked: AccountAdd[];
} = {
  answer: () => ({ kind: "refused", why: "no add in this test" }),
  asked: [],
};

const addSaid = operation({
  label: "test.side.add",
  input: paseoApi["accounts.add"].input,
  run: async (_, { input }): Promise<AccountAdded> => {
    addNow.asked.push(input.secret === undefined ? input : { ...input, secret: "secret" });
    return addNow.answer(input);
  },
});

/**
 * The chats on an account's old login, as a test server answers them: none, unless a test sets its own
 * (account-reload.server.ts keeps them on the server's disk). Each reload asked is kept.
 */
export const oldNow: {
  read: OldRead;
  /** each read asked of the test server */
  reads: number;
  /** a read waits on this before it answers, with what it had when asked */
  wait: () => Promise<void>;
  reload: (ask: ReloadAsk) => Reloaded | Promise<Reloaded>;
  asked: ReloadAsk[];
} = {
  read: { kind: "read", places: [], signing: false, silent: [] },
  reads: 0,
  wait: async () => undefined,
  reload: () => ({ kind: "done", failed: [] }),
  asked: [],
};

const oldSaid = operation({
  label: "test.side.old",
  input: paseoApi["accounts.old"].input,
  run: async (): Promise<OldRead> => {
    oldNow.reads++;
    const read = structuredClone(oldNow.read);
    await oldNow.wait();
    return read;
  },
});

const reloadSaid = operation({
  label: "test.side.reload",
  input: paseoApi["accounts.reload"].input,
  run: (_, { input }) => {
    oldNow.asked.push(input);
    return oldNow.reload(input);
  },
});

/**
 * Replace token on a linked server, as a test server answers it: refused, unless a test sets its own answer
 * (account-token.server.ts hashes with node:crypto). Each ask is kept, its token replaced by its length.
 */
export const tokenNow: {
  answer: () => ProfileTokenSaved | Promise<ProfileTokenSaved>;
  asked: { server: string; id: string; length: number }[];
} = {
  answer: () => ({ kind: "refused", why: "no token in this test" }),
  asked: [],
};

const tokenSaid = operation({
  label: "test.side.token",
  input: paseoApi["profiles.token"].input,
  depends: { profileToken },
  run: async ({ profileToken }, { input }): Promise<ProfileTokenSaved> => {
    const { server, id, token } = input;
    if (server === undefined) return profileToken.run({ input });

    tokenNow.asked.push({ server, id, length: token.length });
    return tokenNow.answer();
  },
});

export const assignmentsNow: {
  answer: (input: { project: string; mission?: string }) => import("@/paseo/contract").MissionUses;
} = {
  answer: ({ project }) => ({ project, error: "Off", unreachable: [], missions: [], tools: [] }),
};

const noAssignments = operation({
  label: "test.side.assignments",
  input: paseoApi["missions.uses"].input,
  run: (_, { input }) => assignmentsNow.answer(input),
});

/**
 * The server's drawing of a tab's view, as a test server answers it: no Chrome, unless a test sets its own answer
 * (draw.server.ts runs a real one). `lines`: the copy the tab wrote.
 */
export const drawNow: { answer: () => Drawn | Promise<Drawn>; lines: CopyLine[] } = {
  answer: () => ({ kind: "none", why: "There is no Chrome on the server to draw it." }),
  lines: [],
};

const pieceTaken = operation({
  label: "test.side.piece",
  input: inspect.api["inspect.piece"].input,
  run: (_, { input }) => {
    drawNow.lines = [...(input.at ? drawNow.lines : []), ...input.lines];
    return { kind: "taken" } as const;
  },
});

const drawSaid = operation({
  label: "test.side.draw",
  input: inspect.api["inspect.draw"].input,
  run: () => drawNow.answer(),
});

const answerLate = operation({
  label: "test.side.answer",
  input: inspect.api["inspect.answer"].input,
  run: () => ({ kind: "late" }) as const,
});

export function serverSide(fake: Link, env: Record<string, string | undefined> = {}) {
  const side = paseoServer({ url: "ws://test/ws", env });
  return {
    capsules: [
      menus.live({ serve: true }),
      menus.api({ implement: { "order.set": keptOrder } }),
      side,
      bridge.api({
        implement: {
          "agent.send": side.send,
          "agent.timeline": side.timeline,
          "agent.follow": side.follow,
          "agent.permit": side.permit,
          "daemon.call": accountCall,
          "daemon.observe": side.observe,
          "terminal.follow": side.termFollow,
          "terminal.input": side.termInput,
          "host.read": side.hostRead,
          "host.agents": side.hostAgents,
          "file.read": side.fileRead,
          "file.send": side.fileSend,
          "profiles.usage": usageRead,
          "profiles.pair": pairNow.answer ? pairSaid : pairAccount,
          "profiles.change": accountChange,
          "profiles.read": profilesRead,
          "engines.read": enginesSaid,
          "roles.read": rolesSaid,
          "rolePrompts.read": rolePromptsSaid,
          "roles.set": rolesWrote,
          "strategy.read": strategySaid,
          "move.read": moveSaid,
          "ready.read": readySaid,
          "strategy.set": strategyWrote,
          "engines.set": enginesWrote,
          "accounts.book": loginsSaid,
          "accounts.follow": loginsCome,
          "accounts.cloudflare": cloudAnswer,
          "accounts.github": githubCome,
          ...githubSide,
          "accounts.probe": probeSaid,
          "accounts.add": addSaid,
          "accounts.work": accountWork,
          "accounts.move": accountMove,
          "accounts.archive": accountArchive,
          "missions.uses": noAssignments,
          "accounts.retire": accountRetire,
          "accounts.old": oldSaid,
          "accounts.reload": reloadSaid,
          "updates.check": updateSaid,
          "harness.read": harnessRead,
          "harness.set": harnessSet,
          "profiles.signin": profileSignIn,
          "profiles.token": tokenSaid,
          "scratch.make": madeScratch,
        },
      }),
      bridge.live({ serve: true }),
      inspect.api({
        implement: {
          "inspect.piece": pieceTaken,
          "inspect.draw": drawSaid,
          "inspect.answer": answerLate,
        },
      }),
      terms.live({ serve: true }),
      terms.api({
        implement: { "terms.own": ownedTerm, "terms.end": endedTerm, "terms.hand": handedTerm },
      }),
    ],
    services: [bridge.api, bridge.live, menus.live, menus.api, inspect.api, terms.live, terms.api],
    presets: [preset(link, async () => fake)],
  };
}

/** The tab's half: the live agents and the calls, over the memory wire. */
export const tabSide = () => [
  bridge.live({ read: memory.client }),
  bridge.api({ remote: memory.client }),
  menus.live({ read: memory.client }),
  menus.api({ remote: memory.client }),
  // the server tests use this side too, with no window to listen on
  ...(globalThis.window ? [inspectErrors] : []),
  inspect.api({ remote: memory.client }),
  terms.live({ read: memory.client }),
  terms.api({ remote: memory.client }),
];

type Joining = {
  first: () => Capsule.Installable;
  capsules: Capsules;
  presets?: Presets;
  clock?: Clock.Handle;
  /** What the tab's scope observes: a test counts its spans. */
  observe?: Scope.RootOptions["observe"];
  /** The server's own presets beside its link's: a CLI it runs, say. */
  server?: Extract<Presets, readonly unknown[]>;
};

/**
 * A server with Paseo's bridge on `fake`, and a tab joined to it: `first` makes the exits capsule each starts with; then the
 * wire, Paseo's half, then the tab's own capsules; the tab runs on `clock` when one is given. Closing the tab closes the server.
 * It gives the starting scope (a router's context) and the ready one.
 */
export async function joining(fake: Link, tab: Joining) {
  const side = serverSide(fake);
  const server = await createScope({
    capsules: [tab.first(), ...side.capsules, memory.server({ services: side.services })],
    presets: [...side.presets, ...(tab.server ?? [])],
  }).ready;

  const starting = createScope({
    clock: tab.clock,
    observe: tab.observe,
    capsules: [tab.first(), memory.client({ peer: server }), ...tabSide(), ...tab.capsules],
    presets: tab.presets ?? [],
  });
  const live = await starting.ready;

  live.onClose(async () => {
    await server.close();
  });
  return { starting, live, server };
}

/** As `joining`, the ready tab alone. */
export async function joined(fake: Link, tab: Joining) {
  const { live } = await joining(fake, tab);
  return live;
}
