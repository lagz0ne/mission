import { watch } from "node:fs";

import { host } from "@repo/src/mission/deps.ts";
import { append } from "@repo/src/mission/ledger-cmds.ts";
import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { ownerWord, termOwners, termsApi, type TermOwner } from "./contract";

// The owners of the terminals on the server: read from `<ledgers>/terminals.jsonl` (the file the command line writes,
// src/mission/terms.ts of the repo) into the live cell, again each time the file changes; and the human's lines, by
// "human". Per id the last "own" sets the owner and the name, "hand" the mission it is handed to, "end" removes it.

/** The folder of the ledgers: the file of the owners sits at its root. */
const termsDir = tag<string>({ label: "terms.dir" });

/** The file of the owners. */
export const ownersFile = operation({
  label: "terms.file",
  depends: { dir: termsDir },
  run: ({ dir }) => `${dir}/terminals.jsonl`,
});

/** One line of the file, in the fields the read takes; a field that is no text reads as "". */
const line = z.object({
  t: z.catch(z.string(), ""),
  kind: z.catch(z.string(), ""),
  id: z.catch(z.string(), ""),
  owner: z.catch(z.string(), ""),
  name: z.catch(z.string(), ""),
  to: z.catch(z.string(), ""),
  made: z.catch(z.boolean(), false),
});

/** A line's fields; null for an empty line, or one that is no JSON object (a crash cut it off). */
export const lineOf = operation({
  label: "terms.line",
  input: z.string(),
  run: (_, { input }) => {
    if (input.trim() === "") return null;

    try {
      const read = line.safeParse(JSON.parse(input));
      return read.success ? read.data : null;
    } catch {
      return null;
    }
  },
});

/**
 * A terminal's record after a "hand" line: handed to its mission; one with no record yet gets one with owner "". One
 * with no owner taken back has no record left (null).
 */
export const handedOn = operation({
  label: "terms.handedOn",
  run: (
    _,
    { input: { was, one } }: { input: { was: TermOwner | undefined; one: z.infer<typeof line> } },
  ) => {
    const base = was ?? { id: one.id, owner: "", name: "", t: one.t, made: false };
    return base.owner === "" && one.to === "" ? null : { ...base, handedTo: one.to };
  },
});

/**
 * A terminal's record after one line of it: "end" leaves none (null); "own" with a mission or a project sets the owner,
 * the name and made, and clears a hand-over; "hand" sets the mission it is handed to, also on one with no owner (owner
 * ""); any other line, or an owner that is neither, leaves it as it was.
 */
export const nextOwner = operation({
  label: "terms.next",
  depends: { handedOn },
  run: (
    { handedOn },
    { input }: { input: { was: TermOwner | undefined; one: z.infer<typeof line> } },
  ) => {
    const { was, one } = input;
    if (one.kind === "end") return null;
    if (one.kind === "own" && ownerWord.test(one.owner)) {
      return {
        id: one.id,
        owner: one.owner,
        name: one.name,
        t: one.t,
        made: one.made,
        handedTo: "",
      };
    }

    return one.kind === "hand" ? handedOn.run({ input: { was, one } }) : was;
  },
});

/** The owner of each terminal that has one now, as the file says; a line that does not read is passed over. */
export const readOwners = operation({
  label: "terms.read",
  depends: { host: host.required, ownersFile, lineOf, nextOwner },
  run: ({ host, ownersFile, lineOf, nextOwner }) => {
    const held = new Map<string, TermOwner>();
    for (const raw of (host.get().read(ownersFile.run()) ?? "").split("\n")) {
      const one = lineOf.run({ input: raw });
      if (!one || one.id === "") continue;

      const next = nextOwner.run({ input: { was: held.get(one.id), one } });
      if (next) held.set(one.id, next);
      else held.delete(one.id);
    }

    return [...held.values()];
  },
});

/** The live cell as the file is: each owner set, one gone removed. Gives how many there are. */
export const syncOwners = operation({
  label: "terms.sync",
  depends: { readOwners, owners: termOwners.controller },
  run: ({ readOwners, owners }) => {
    const found = readOwners.run();
    const kept = new Set(found.map((one) => one.id));
    for (const gone of owners.get()) {
      if (!kept.has(gone.id)) owners.delete({ id: gone.id });
    }
    for (const one of found) owners.set(one);
    return found.length;
  },
});

/** A line by the human, at the end of the file; the live cell follows at once. */
export const writeLine = operation({
  label: "terms.write",
  input: z.record(z.string(), z.union([z.string(), z.boolean()])),
  depends: { ownersFile, append, syncOwners },
  run: (d, { input, clock }) => {
    const t = new Date(clock.currentTimeMillis()).toISOString();
    d.append.run({ input: { file: d.ownersFile.run(), line: { t, by: "human", ...input } } });
    d.syncOwners.run();
  },
});

/**
 * terms.own: a terminal's owner, a mission or a project, and whether it was opened for it (made) or adopted; refused for
 * an owner that is neither. It clears a hand-over.
 */
export const ownOf = operation({
  label: "terms.own.do",
  input: termsApi["terms.own"].input,
  depends: { writeLine },
  run: ({ writeLine }, { input }) => {
    if (!ownerWord.test(input.owner)) {
      return {
        kind: "refused",
        why: `an owner is a mission <project>/<slug> or a project, not "${input.owner}"`,
      } as const;
    }

    writeLine.run({ input: { kind: "own", ...input } });
    return { kind: "written" } as const;
  },
});

/** terms.end: the terminal is gone, it has no owner from now on. */
export const endOf = operation({
  label: "terms.end.do",
  input: termsApi["terms.end"].input,
  depends: { writeLine },
  run: ({ writeLine }, { input }) => {
    writeLine.run({ input: { kind: "end", id: input.id } });
    return { kind: "written" } as const;
  },
});

/** May a terminal of `owner` ("" for none) go to `to`: back (""), its owner mission, or any mission when it has none. */
export const handable = operation({
  label: "terms.handable",
  input: z.object({ owner: z.string(), to: z.string() }),
  run: (_, { input: { owner, to } }) => {
    if (to === "") return true;

    return to.includes("/") && ownerWord.test(to) && (owner === "" || owner === to);
  },
});

/**
 * terms.hand: a terminal handed to a mission, so its lead may type there, or taken back (to ""). One with an owner goes
 * only to its owner mission (a project has no lead); one with no owner to any mission. Refused otherwise.
 */
export const handOf = operation({
  label: "terms.hand.do",
  input: termsApi["terms.hand"].input,
  depends: { readOwners, handable, writeLine },
  run: ({ readOwners, handable, writeLine }, { input }) => {
    const owner = readOwners.run().find((each) => each.id === input.id)?.owner ?? "";
    if (!handable.run({ input: { owner, to: input.to } })) {
      return {
        kind: "refused",
        why: `terminal ${input.id} goes only to ${owner ? `its owner mission` : "a mission"}, not "${input.to}"`,
      } as const;
    }

    writeLine.run({ input: { kind: "hand", id: input.id, to: input.to } });
    return { kind: "written" } as const;
  },
});

/** The command line writes in bursts: the file is read again this long after its last change. */
const settle = 100;

/** Keeps the live cell as the file is: once at the start, then a moment after each change of the file. */
export const followOwners = resource({
  label: "terms.follow",
  depends: { dir: termsDir, host: host.required, syncOwners },
  factory: ({ dir, host, syncOwners }, { defer, closing }) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = (_event: string, name: string | null) => {
      if (name !== "terminals.jsonl") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!closing.aborted) syncOwners.run();
      }, settle);
    };

    // a folder that is not there yet has nothing to watch: the owners come with the human's own lines
    if (host.get().isDir(dir)) {
      const watcher = watch(dir, soon);
      defer(() => watcher.close());
    }
    defer(() => clearTimeout(timer));
    soon("start", "terminals.jsonl");
    return { soon };
  },
});

/**
 * The owners on the server. The cmd gives the ledgers' folder and the host of the mission tools, and fills the calls:
 * `terms.api({ implement: { "terms.own": owners.own, "terms.end": owners.end, "terms.hand": owners.hand } })`.
 */
export const termsServer = capsule({
  label: "terms.server",
  config: { dir: termsDir.required, host: host.required },
  exports: {
    own: ownOf,
    end: endOf,
    hand: handOf,
    read: readOwners,
    sync: syncOwners,
    follow: followOwners,
  },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(followOwners, {
        role: "worker",
        explain: "Keeps the terminals' owners as their file changes",
      });
      return done;
    },
  },
});
