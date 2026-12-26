import { data, operation, type Operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { githubNow, readGithub, type GithubRow } from "./github";
import {
  newestGithubCheck,
  type GithubJob,
  type GithubMachine,
  type GithubPlace,
  type GithubRemove,
  type GithubSignIn,
  type GithubUses,
} from "./github-contract";

// What a tap on a GitHub login does, as a tab asks for it (github-acts.server.ts): who pushes with it, sign in, sign in
// again and remove. The server runs each; it goes on when this tab goes, and a link that was lost is taken up again.

/** The machines as gh and Git use them, as last told; null until the first word. */
export const githubUses = data<GithubUses | null>({ label: "accounts.github.uses", initial: null });

/** The reads of them this tab started: only the newest one's answers are kept. */
const usesTurns = resource({ label: "accounts.github.uses.turns", factory: () => ({ last: 0 }) });

/** Asks each machine now. One keeps what it said before until it answers, marked as reading; a lost read: silent. */
export const readUses = operation({
  label: "accounts.github.uses.read",
  depends: {
    follow: bridge.api["accounts.github.uses"],
    now: githubUses.controller,
    turns: usesTurns,
  },
  run: async ({ follow, now, turns }) => {
    const mine = ++turns.last;
    const before = now.get()?.machines ?? [];
    const set = ({ machines, ...frame }: GithubUses) => {
      if (mine !== turns.last) return;

      const known = machines.map((one) => {
        const was = before.find(({ server }) => server === one.server);
        return one.state === "reading" ? { ...one, ...was, state: one.state } : one;
      });
      now.set({ machines: known, ...frame });
    };

    const end = (state: GithubMachine["state"]) =>
      (now.get()?.machines ?? []).map((one) => (one.state === "read" ? one : { ...one, state }));
    // asked again: each reads, until its answer
    if (before.length) {
      set({
        ...now.get(),
        machines: before.map((one) => ({ ...one, state: "reading" })),
        done: false,
      });
    }
    try {
      for await (const frame of await follow.run({ input: {} })) set(frame);
    } catch {
      set({ ...now.get(), machines: end("silent"), done: true, incomplete: true });
    }
  },
});

/** The job this tab follows; lost: the link is; gone: the server knows it no more, so it started again. */
export type GithubFollowed = {
  id: string;
  job: GithubJob | null;
  state: "follows" | "lost" | "gone";
};

export const githubFollowed = data<GithubFollowed | null>({
  label: "accounts.github.job",
  initial: null,
});

const jobOver = operation({
  label: "accounts.github.job.over",
  run: (_, { input }: { input: GithubJob }) =>
    input.kind === "remove" ? input.over : input.state === "done" || input.state === "failed",
});

/** How long after a lost link the job is asked for again. */
const AGAIN_MS = 2000;

/** Follows a job to its end, through a lost link too; then the rows and the machines are read again. */
const followJob = operation({
  label: "accounts.github.job.follow",
  depends: {
    follow: bridge.api["accounts.github.job"],
    now: githubFollowed.controller,
    jobOver,
    readGithub,
    readUses,
  },
  run: async (
    { follow, now, jobOver, readGithub, readUses },
    { input: id, clock, signal }: Operation.Ctx<string>,
  ) => {
    now.set({ id, job: null, state: "follows" });
    const set = (next: Partial<GithubFollowed>) => {
      const was = now.get();
      if (was?.id === id) now.set({ ...was, ...next });
    };

    /** true when the job is over */
    const ended = async () => {
      for await (const { job } of await follow.run({ input: { id }, signal })) {
        set(job ? { job, state: "follows" } : { state: "gone" });
        if (!job || jobOver.run({ input: job })) return true;
      }
      return false;
    };
    while (!(await ended().catch(() => false))) {
      set({ state: "lost" });
      await clock.sleep(AGAIN_MS, signal);
    }
    await Promise.all([readGithub.run({ input: {} }), readUses.run()]);
  },
});

/** The sign-in sheet. login: the one to sign in again, "" for a new one; server: null while the human picks one. */
export type SignDraft = {
  open: boolean;
  login: string;
  server: string | null;
  asking: boolean;
  why: string;
  /** another sign-in on that machine, which can be stopped for this one */
  busy: string;
};

const noSign: SignDraft = {
  open: false,
  login: "",
  server: null,
  asking: false,
  why: "",
  busy: "",
};

export const signDraft = data<SignDraft>({ label: "accounts.github.sign.draft", initial: noSign });

/** Asks a machine to sign a login in; stop: another sign-in there, which ends first. */
const askSign = operation({
  label: "accounts.github.sign.ask",
  depends: {
    sign: bridge.api["accounts.github.signin"],
    end: bridge.api["accounts.github.stop"],
  },
  run: async (
    { sign, end },
    { input }: { input: { login: string; server: string; stop?: string | undefined } },
  ) => {
    const { login, server, stop } = input;
    if (stop) await end.run({ input: { id: stop } }).catch(() => undefined);
    return sign
      .run({ input: { server, ...(login ? { login: login.slice(1) } : {}) } })
      .catch(() => ({ kind: "refused", why: "No answer. Try again.", busy: "" }) as const);
  },
});

/** Starts the sign-in on a machine, or takes up the one that runs there for this login; stop: ends another one first. */
export const startSign = operation({
  label: "accounts.github.sign.start",
  input: z.object({ server: z.string(), stop: z.optional(z.string()) }),
  depends: {
    draft: signDraft.controller,
    end: bridge.api["accounts.github.stop"],
    followed: githubFollowed.controller,
    askSign,
    followJob,
  },
  run: async ({ draft, end, followed, askSign, followJob }, { input: { server, stop } }) => {
    followed.set(null);
    const asked = { ...draft.get(), server, asking: true, why: "", busy: "" };
    draft.set(asked);

    const said = await askSign.run({ input: { login: asked.login, server, stop } });
    // the sheet was shut meanwhile, or asks for something else
    if (draft.get() !== asked) {
      if (said.kind === "started") await end.run({ input: { id: said.id } }).catch(() => undefined);
      return;
    }

    if (said.kind === "refused") {
      draft.set({ ...asked, asking: false, why: said.why, busy: said.busy ?? "" });
      return;
    }

    draft.set({ ...asked, asking: false });
    await followJob.run({ input: said.id });
  },
});

/** The machine a "Sign in again" is clearly for: the only one that refuses the login, else the only one it is on. */
const signPlace = operation({
  label: "accounts.github.sign.place",
  depends: { check: newestGithubCheck },
  run: ({ check }, { input: places }: { input: readonly GithubPlace[] }) =>
    [places.filter((one) => check.works(one) === false), places].find(
      (some) => some.length === 1,
    )?.[0]?.server,
});

/** For a new login: each machine there is; the only one is no choice. */
const signOnly = operation({
  label: "accounts.github.sign.only",
  depends: { draft: signDraft.controller, uses: githubUses.controller, readUses, startSign },
  run: async ({ draft, uses, readUses, startSign }) => {
    const asked = draft.get();
    await readUses.run();
    const [only, ...more] = uses.get()?.machines ?? [];
    if (!only || more.length || draft.get() !== asked) return;

    await startSign.run({ input: { server: only.server } });
  },
});

/** Opens the sign-in sheet for a login, or for a new one (""): on the machine that is clear, else the human picks. */
export const openSign = operation({
  label: "accounts.github.sign.open",
  input: z.object({ login: z.string(), server: z.optional(z.string()) }),
  depends: {
    draft: signDraft.controller,
    followed: githubFollowed.controller,
    rows: githubNow.controller,
    signPlace,
    signOnly,
    startSign,
  },
  run: async (
    { draft, followed, rows, signPlace, signOnly, startSign },
    { input: { login, server } },
  ) => {
    // what an earlier sign-in ended with is no word on this one
    followed.update((was) => (was?.job?.kind === "remove" ? was : null));
    draft.set({ ...noSign, open: true, login });
    if (!login) return signOnly.run();

    const places = rows.get()?.find((one) => one.name === login)?.places ?? [];
    const first = server ?? signPlace.run({ input: places });
    if (first !== undefined) await startSign.run({ input: { server: first } });
  },
});

/** Shuts the sheet, which ends a sign-in that waits. */
export const shutSign = operation({
  label: "accounts.github.sign.shut",
  depends: {
    draft: signDraft.controller,
    followed: githubFollowed.controller,
    end: bridge.api["accounts.github.stop"],
    jobOver,
  },
  run: async ({ draft, followed, end, jobOver }) => {
    draft.update((was) => ({ ...was, open: false }));
    const { job } = followed.get() ?? {};
    if (job?.kind !== "signin" || jobOver.run({ input: job })) return;

    await end.run({ input: { id: job.id } }).catch(() => undefined);
  },
});

/** The remove dialog. ticks: the machines to sign out on, null for all; next: who pushes after it, by machine. */
export type RemoveDraft = {
  open: boolean;
  login: string;
  ticks: readonly string[] | null;
  next: Readonly<Record<string, string>>;
  /** it was asked for: what is shown now is what is done */
  began: boolean;
  why: string;
};

export const removeDraft = data<RemoveDraft>({
  label: "accounts.github.remove.draft",
  initial: { open: false, login: "", ticks: null, next: {}, began: false, why: "" },
});

/** One machine of the remove dialog, as it is now. */
export type RemoveRow = {
  server: string;
  serverName: string;
  /** its other server ids */
  also: readonly string[];
  state: GithubMachine["state"];
  ticked: boolean;
  /** the login Git pushes as there; "" for none */
  active: string;
  /** Git pushes as the login that goes */
  uses: boolean;
  /** the projects that do */
  pushes: readonly string[];
  /** who can take over, and whether GitHub takes that login there */
  others: readonly { login: string; works: boolean | null }[];
  next: string;
};

/** Whether a machine is the one a place names, by any of its servers. */
const machineOf = operation({
  label: "accounts.github.machine",
  run: (
    _,
    {
      input: { machines, server },
    }: { input: { machines: readonly GithubMachine[]; server: string } },
  ) => machines.find((one) => one.server === server || one.also.includes(server)),
});

type PlanAsk = {
  draft: RemoveDraft;
  uses: GithubUses | null;
  rows: readonly GithubRow[];
};

/** The machines a login is on, each once: what gh there says now, else what the list knows of it. */
const machinesWith = operation({
  label: "accounts.github.machines",
  depends: { machineOf },
  run: ({ machineOf }, { input: { draft, uses, rows } }: { input: PlanAsk }): GithubMachine[] => {
    const name = draft.login.slice(1).toLowerCase();
    const machines = uses?.machines ?? [];
    const places = rows.find((row) => row.name === draft.login)?.places ?? [];

    const on = (one: GithubMachine) => {
      const said = one.logins.some((other) => other.toLowerCase() === name);
      if (said || one.state === "read") return said;
      return places.some(({ server }) => machineOf.run({ input: { machines: [one], server } }));
    };
    const state = uses?.done ? "silent" : "reading";
    const listed = places
      .filter(({ server }) => !machineOf.run({ input: { machines, server } }))
      .map(({ server, serverName }) => ({ server, serverName, also: [], state }) as const);
    return [
      ...machines.filter(on),
      ...listed.map((one) => ({ ...one, also: [], active: "", logins: [], pushes: [] })),
    ];
  },
});

/** Who can push on a machine after a login goes there, and whether GitHub takes each one; clear: the only one, when it does. */
const othersOf = operation({
  label: "accounts.github.others",
  depends: { newest: newestGithubCheck },
  run: (
    { newest },
    { input }: { input: { one: GithubMachine; name: string; rows: PlanAsk["rows"] } },
  ) => {
    const { one, name, rows } = input;
    const servers = new Set([one.server, ...one.also]);

    const checked = (login: string) => {
      const row = rows.find((r) => r.name.slice(1).toLowerCase() === login.toLowerCase());
      const places = row?.places.filter((place) => servers.has(place.server)) ?? [];
      const last = newest.latest(places);
      const works = newest.works(last);
      return works && last?.silent ? null : works;
    };

    const others = one.logins
      .filter((login) => login.toLowerCase() !== name)
      .map((login) => ({ login, works: checked(login) }));
    const [only, ...more] = others;
    return { others, clear: only?.works && !more.length ? only.login : "" };
  },
});

/**
 * The remove dialog's machines. One that did not answer has no tick. Who takes over is picked when only one can, and
 * GitHub takes that one there.
 */
export const removePlan = operation({
  label: "accounts.github.remove.plan",
  depends: { machinesWith, othersOf },
  run: ({ machinesWith, othersOf }, { input }: { input: PlanAsk }): RemoveRow[] => {
    const { login, ticks, next } = input.draft;
    const name = login.slice(1).toLowerCase();
    return machinesWith.run({ input }).map((one): RemoveRow => {
      const { server, serverName, also, state, active, pushes } = one;
      const uses = active.toLowerCase() === name;
      const { others, clear } = othersOf.run({ input: { one, name, rows: input.rows } });
      return {
        server,
        serverName,
        also,
        state,
        active,
        others,
        uses,
        pushes: uses ? pushes : [],
        ticked: state !== "silent" && (ticks?.includes(server) ?? true),
        next:
          next[server] === undefined
            ? clear
            : (others.find((other) => other.login === next[server] && other.works !== false)
                ?.login ?? ""),
      };
    });
  },
});

/** Whether the remove of a login that this tab follows still runs. */
const removeRuns = operation({
  label: "accounts.github.remove.runs",
  depends: { jobOver },
  run: (
    { jobOver },
    { input: { followed, login } }: { input: { followed: GithubFollowed | null; login: string } },
  ) => {
    const { job, state } = followed ?? {};
    if (job?.kind !== "remove" || state === "gone") return false;
    return job.login === login.slice(1) && !jobOver.run({ input: job });
  },
});

/** Opens the remove dialog for a login, on one machine or on all, and asks each machine now; null shuts it. */
export const openRemove = operation({
  label: "accounts.github.remove.open",
  input: z.object({ login: z.nullable(z.string()), server: z.optional(z.string()) }),
  depends: {
    draft: removeDraft.controller,
    followed: githubFollowed.controller,
    removeRuns,
    readUses,
  },
  run: async ({ draft, followed, removeRuns, readUses }, { input: { login, server } }) => {
    if (login === null) {
      draft.update((was) => ({ ...was, open: false }));
      return;
    }

    // one that still runs, though its dialog was shut, shows again
    const runs = removeRuns.run({ input: { followed: followed.get(), login } });
    const ticks = server === undefined ? null : [server];
    draft.set({ open: true, login, ticks, next: {}, began: runs, why: "" });
    if (!runs) await readUses.run();
  },
});

/** Ticks a machine or not, or names who pushes there after it. */
export const setRemove = operation({
  label: "accounts.github.remove.set",
  input: z.object({
    ticks: z.optional(z.array(z.string())),
    next: z.optional(z.object({ server: z.string(), login: z.string() })),
  }),
  depends: { draft: removeDraft.controller },
  run: ({ draft }, { input: { ticks, next } }) =>
    draft.update((was) => ({
      ...was,
      ...(ticks ? { ticks } : {}),
      ...(next ? { next: { ...was.next, [next.server]: next.login } } : {}),
    })),
});

/** Names in a sentence, each once: "Loft and Studio". */
const listOf = operation({
  label: "accounts.github.list",
  run: (_, { input }: { input: readonly string[] }) => {
    const all = [...new Set(input)];
    return all.length < 2 ? all.join("") : all.slice(0, -1).join(", ") + " and " + all.at(-1);
  },
});

/** The missions that work now, and as whom they push next; next null: that is not said. */
const worksNow = operation({
  label: "accounts.github.works",
  depends: { listOf },
  run: ({ listOf }, { input }: { input: { slugs: readonly string[]; next: string | null } }) => {
    const { slugs, next } = input;
    if (!slugs.length) return "";

    const many = slugs.length > 1;
    const work = listOf.run({ input: slugs }) + (many ? " work now." : " works now.");
    if (next === null) return work;
    return (
      work +
      (many ? " Their" : " Its") +
      " next push goes as " +
      (next ? "@" + next : "the login you pick") +
      "."
    );
  },
});

/** The missions that work on a machine now, by slug; known: every lead and doer there is told, so none is none. */
export type Working = { slugs: readonly string[]; known: boolean };

const hereRead = bridge.live.agents.where({});
const leadsRead = bridge.live.farLeads.where({});
const doersRead = bridge.live.farDoers.where({});

/** The servers whose leads and doers are all told now; "" is this one. */
const toldServers = resource({
  label: "accounts.github.told",
  config: {},
  depends: {
    reach: bridge.live.reach,
    hosts: bridge.live.farReach,
    here: bridge.live.status(hereRead),
    leads: bridge.live.status(leadsRead),
    doers: bridge.live.status(doersRead),
  },
  factory: ({ reach, hosts, here, leads, doers }) => {
    const far = leads.get()?.status === "ready" && doers.get()?.status === "ready";
    const on = Object.values(hosts.get()).filter((one) => far && one.listed && one.reach === "on");
    const home = reach.get() === "on" && here.get()?.status === "ready" ? [""] : [];
    return new Set([...home, ...on.map((one) => one.server)]);
  },
});

/**
 * Which missions work on a machine now, for who pushes with a login there. gh can answer on a machine whose leads are
 * not known: after the app's start until its first list, or after a lost route until the next read. That is said, and
 * never read as no mission.
 */
export const githubWorking = resource({
  label: "accounts.github.working",
  config: {},
  depends: { here: hereRead, leads: leadsRead, doers: doersRead, told: toldServers },
  factory: ({ here, leads, doers, told }) => {
    const all = [
      ...[...here.get()].map((agent) => ({ agent, server: "" })),
      ...leads.get(),
      ...doers.get(),
      // the last rows of a server out of reach stay in the lists: they say nothing of now
    ].filter((one) => told.get().has(one.server) && one.agent.status === "running");

    /** a project's missions on a machine, by all the servers it is reached through */
    return (project: string, servers: readonly string[]): Working => {
      const slugs = all.flatMap(({ agent, server }) =>
        servers.includes(server) && agent.labels.project === project && agent.labels.mission
          ? [agent.labels.mission]
          : [],
      );
      return { slugs: [...new Set(slugs)], known: servers.every((one) => told.get().has(one)) };
    };
  },
});

/** What the page and the two dialogs say. */
export const githubWords = resource({
  label: "accounts.github.words",
  depends: { machineOf, removePlan, listOf, worksNow },
  factory: ({ machineOf, removePlan, listOf, worksNow }) => {
    const words = {
      machine: (uses: GithubUses | null, server: string) =>
        machineOf.run({ input: { machines: uses?.machines ?? [], server } }),
      plan: (draft: RemoveDraft, uses: GithubUses | null, rows: readonly GithubRow[] | null) =>
        removePlan.run({ input: { draft, uses, rows: rows ?? [] } }),
      list: (names: readonly string[]) => listOf.run({ input: names }),
      /** no mission to name on a machine: none runs, or its leads are not known now */
      noneOf: (known: boolean) =>
        known ? "No mission runs" : "Not known if a mission works there now",
      /** a machine by any of its servers, as gh there or the list names it */
      nameOf: (
        server: string | null,
        uses: GithubUses | null,
        rows: readonly GithubRow[] | null,
      ) => {
        const machine = words.machine(uses, server ?? "");
        const places = (rows ?? []).flatMap((row) => row.places);
        const place = places.find((one) => one.server === server);
        return (machine ?? place)?.serverName ?? "this server";
      },
      /** Git pushes as the login there */
      pushesAs: (machine: GithubMachine, login: string) =>
        machine.state === "read" && machine.active.toLowerCase() === login.slice(1).toLowerCase(),
      usageNote: (uses: GithubUses | null, machines: readonly GithubMachine[]): string => {
        if (!uses) return "Reading…";
        const silent = machines
          .filter((one) => one.state === "silent")
          .map((one) => one.serverName);
        const missed = [...silent, ...(uses.unanswered ?? [])];

        if (missed.length) return "Couldn’t check " + words.list(missed);
        if (uses.incomplete) return "Couldn’t check all servers";
        return !uses.done || machines.some((one) => one.state === "reading") ? "Reading…" : "";
      },
      /** Usage is fresher than the login list. Keep missing places until accounted for. */
      on: (uses: GithubUses | null, places: readonly GithubPlace[]) => {
        const all = [...(uses?.machines ?? [])];
        const missing = places.filter(
          ({ server }) => !uses?.off?.includes(server) && !words.machine(uses, server),
        );
        for (const { server, serverName } of missing) {
          all.push({
            server,
            serverName,
            also: [],
            active: "",
            logins: [],
            pushes: [],
            state: uses?.done ? "silent" : "reading",
          });
        }
        return all;
      },
      /** where a sign-in can run: the login's own machines; for a new one, every machine */
      picks: (login: string, uses: GithubUses | null, rows: readonly GithubRow[] | null) => {
        const places = rows?.find((one) => one.name === login)?.places ?? [];
        return login
          ? places.map((one) => ({ server: one.server, name: one.serverName, silent: false }))
          : (uses?.machines ?? []).map((one) => ({
              server: one.server,
              name: one.serverName,
              silent: one.state === "silent",
            }));
      },
      /** why a sign-in did not come to its end; "" while it may */
      signFault: (followed: GithubFollowed | null) => {
        if (followed?.state === "gone") return "The app started again, so this sign-in ended.";
        const { job } = followed ?? {};
        return job?.kind === "signin" && job.state === "failed" ? job.why : "";
      },
      /** what the human must know of a machine where Git pushes as the login that goes */
      warning: ({ serverName, others, next }: RemoveRow, { slugs, known }: Working) => {
        const alone = others.length
          ? ""
          : "To keep pushing on " + serverName + ", sign in with another login first.";
        const rest = known
          ? ""
          : "Not known if " + (slugs.length ? "another" : "a") + " mission works there now.";
        return [alone, worksNow.run({ input: { slugs, next: alone ? null : next } }), rest]
          .filter(Boolean)
          .join(" ");
      },
      /** a remove that is over with a machine not signed out, or not known */
      unfinished: (followed: GithubFollowed | null) => {
        if (followed?.state === "gone") return true;
        const { job } = followed ?? {};
        return (
          job?.kind === "remove" && job.over && job.machines.some((one) => one.state !== "done")
        );
      },
      /** why the button cannot go on: a machine that has not answered, nothing ticked, nobody named to take over */
      held: (plan: readonly RemoveRow[]) => {
        const ticked = plan.filter((one) => one.ticked);
        if (ticked.some((one) => one.state === "reading")) return "reading";
        if (!ticked.length) return "none";
        return ticked.some((one) => one.uses && one.others.length && !one.next) ? "next" : "";
      },
      /** the sign-in this sheet shows, when it is the one the tab follows */
      signOf: (followed: GithubFollowed | null): GithubSignIn | undefined =>
        followed?.job?.kind === "signin" ? followed.job : undefined,
      removeOf: (followed: GithubFollowed | null): GithubRemove | undefined =>
        followed?.job?.kind === "remove" ? followed.job : undefined,
      /** one place's word, as its row in the list has it */
      state: (place: Pick<GithubPlace, "works">) =>
        place.works === null ? "Not checked" : place.works ? "Works" : "Sign in again",
    };
    return words;
  },
});

/** Asks for the sign-out on the ticked machines, each with who takes over there, and follows it. */
export const runRemove = operation({
  label: "accounts.github.remove.run",
  depends: {
    draft: removeDraft.controller,
    uses: githubUses.controller,
    rows: githubNow.controller,
    followed: githubFollowed.controller,
    ask: bridge.api["accounts.github.remove"],
    words: githubWords,
    followJob,
    readUses,
  },
  run: async ({ draft, uses, rows, followed, ask, words, followJob, readUses }) => {
    const was = draft.get();
    const plan = words.plan(was, uses.get(), rows.get());
    if (words.held(plan)) return;
    const machines = plan
      .filter((one) => one.ticked)
      .map(({ server, uses, next, others }) => ({
        server,
        ...(uses && next ? { next } : {}),
        ...(uses && !others.length ? { alone: true } : {}),
      }));
    followed.set(null);
    draft.set({ ...was, began: true, why: "" });

    const said = await ask
      .run({ input: { login: was.login.slice(1), machines } })
      .catch(() => ({ kind: "refused", why: "No answer. Look again." }) as const);
    if (said.kind === "started") return followJob.run({ input: said.id });

    draft.update((now) => ({ ...now, began: false, why: said.why }));
    await readUses.run();
  },
});
