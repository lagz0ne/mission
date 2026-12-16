import { capsule, data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

// Who owns a terminal (mission/terminal, the human 12-16: "those'll be added meta to make sure the project or mission on
// cleanup can also control those properly"). Paseo keeps no metadata on a terminal, so Mission keeps it in one
// append-only file beside the ledgers, `terminals.jsonl`, as the command line does (src/mission/terms.ts of the repo):
// "own" gives a terminal its owner and name (made: opened for it; false: adopted) and clears a hand-over, "hand" hands any
// terminal to a mission (to "" takes it back), "end" says it is gone.
// The server reads it into a live cell for each tab and writes the human's lines (src/terms/owners.server.ts).

/** An owner: a mission `<project>/<slug>` or a project `<project>`, in the words of a ledger's path. */
export const ownerWord = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

/**
 * A terminal's owner ("" for none: a terminal handed over with no owner), its name, when it got them, whether it was
 * opened for that owner (`made`: only such a terminal is ever ended by a retire or a sweep; an adopted one only loses its
 * record), and the mission it is handed to ("" for none).
 */
export const termOwner = z.object({
  id: z.string(),
  owner: z.string(),
  name: z.string(),
  t: z.string(),
  made: z.boolean(),
  handedTo: z.string(),
});

export type TermOwner = z.infer<typeof termOwner>;

/** Each terminal that has an owner, one member each, kept by the server as the file says. */
export const termOwners = data({
  label: "terms.owners",
  mode: "keyed",
  parse: termOwner,
  key: (one: TermOwner) => ({ id: one.id }),
});

/** The owners, live: the server serves them, each tab reads them. */
export const termsLive = remoteData({ termOwners });

/** A line written, or why not. */
const written = z.union([
  z.object({ kind: z.literal("written") }),
  z.object({ kind: z.literal("refused"), why: z.string() }),
]);

export type Written = z.infer<typeof written>;

const id = z.string().check(z.minLength(1));

/**
 * The human's lines: an owner for a terminal (again: the last one holds), its end, and its hand-over to a mission (the
 * human, 12-16: "Lead types into my terminal only after I hand it over"): its owner mission, or any mission for one with
 * no owner; or back (to "").
 */
export const termsApi = rpc({
  "terms.own": {
    input: z.object({ id, owner: z.string(), name: z.string(), made: z.boolean() }),
    output: written,
  },
  "terms.end": { input: z.object({ id }), output: written },
  "terms.hand": { input: z.object({ id, to: z.string() }), output: written },
});

/** The terminals' owners: the live cell and the calls that write them (`terms.live`, `terms.api`). */
export const terms = capsule({ label: "terms", exports: { live: termsLive, api: termsApi } });
