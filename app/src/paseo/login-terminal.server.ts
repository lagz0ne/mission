import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import { jsonOf, stateFile, stateWrite, textOf } from "./own.server";

const terminalSaid = z.object({
  terminal: z.nullish(z.object({ id: z.string() })),
  error: z.nullish(z.string()),
});

const directory = z.object({
  directoryPath: z.nullish(z.string()),
  error: z.nullish(z.string()),
  errorCode: z.nullish(z.string()),
});

const opened = z.object({
  workspace: z.nullish(z.object({ id: z.string(), workspaceDirectory: z.string() })),
  error: z.nullish(z.string()),
});

const listed = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      workspaceDirectory: z.optional(z.string()),
      title: z.nullish(z.string()),
      background: z.optional(z.boolean()),
    }),
  ),
});

/** What Mission calls its place on one server: its folder in the home folder there, and how often its workspace went. */
const placeKept = z.object({
  name: z.string().check(z.regex(/^\.mission-login-[a-f0-9-]{36}$/)),
  round: z.number(),
});

/** By server id; "" is this server. */
const placesFile = z.object({ places: z.record(z.string(), placeKept) });

type Place = z.infer<typeof placeKept>;

type Space = { dir: string; workspaceId: string };

/** Paseo answered, with no workspace or no terminal. */
type Refused = { why: string };

const TITLE = "Account sign-in";

/** Mission's folder in Paseo's answer. One that is there already is Mission's only when its name was kept before. */
const folderOf = operation({
  label: "paseo.login.folder",
  run: (_, { input }: { input: { said: unknown; name: string; known: boolean } }) => {
    const { directoryPath, error, errorCode } = directory.parse(input.said);
    const there = errorCode === "directory_exists";
    if (error && !(there && input.known)) return { dir: "", why: error, taken: there };

    const dir = directoryPath ?? "";
    const right = dir.startsWith("/") && dir.endsWith("/" + input.name);
    return { dir, why: right ? "" : "Paseo did not create the sign-in folder.", taken: false };
  },
});

/**
 * Keeps sign-in and status commands out of project folders: one folder and one background workspace on each server,
 * shared by all checks, and found again after a restart of the app. Mission takes only what it made: the folder's name
 * is random and written down here before the folder is made, and Paseo gives the workspace back for the same key.
 */
export const loginTerminal = resource({
  label: "paseo.login.terminal",
  depends: { link, textOf, jsonOf, stateFile, stateWrite, folderOf },
  factory: async ({ link, textOf, jsonOf, stateFile, stateWrite, folderOf }) => {
    const places = new Map<string, Place>();
    const kept: { read?: Promise<void>; written: Promise<unknown> } = {
      written: Promise.resolve(),
    };

    const readPlaces = async () => {
      const path = stateFile.run({ input: "login-places.json" });
      const text = path ? await textOf.run({ input: path }) : "";
      const read = placesFile.safeParse(jsonOf.run({ input: text }));
      for (const [server, one] of Object.entries(read.success ? read.data.places : {})) {
        places.set(server, one);
      }
    };

    // one write after the other, so the last one holds all places
    const writePlaces = () =>
      (kept.written = kept.written.then(() =>
        stateWrite.run({
          input: {
            name: "login-places.json",
            text: JSON.stringify({ places: Object.fromEntries(places) }) + "\n",
          },
        }),
      ));

    /** The place kept for a server; a new one is written down before anything is made there. */
    const placeOf = async (key: string) => {
      await (kept.read ??= readPlaces());
      const known = places.get(key);
      if (known) return { place: known, known: true };

      const place = { name: ".mission-login-" + crypto.randomUUID(), round: 0 };
      places.set(key, place);
      await writePlaces();
      return { place, known: false };
    };

    const folder = async (server?: string): Promise<{ dir: string; place: Place }> => {
      const { place, known } = await placeOf(server ?? "");
      const said = await link.call(
        "createProjectDirectory",
        [{ parentPath: "~", name: place.name }],
        server,
      );

      const { dir, why, taken } = folderOf.run({ input: { said, name: place.name, known } });
      if (taken) {
        places.delete(server ?? "");
        await writePlaces();
      }
      if (why) throw new Error(why);
      return { dir, place };
    };

    /** The workspace of the place's key: made the first time, given back after that. */
    const space = async (dir: string, place: Place, server?: string): Promise<Space | Refused> => {
      const result = opened.parse(
        await link.call(
          "createWorkspace",
          [
            {
              source: { kind: "directory", path: dir },
              title: TITLE,
              background: true,
              idempotencyKey: place.round ? place.name + "-" + place.round : place.name,
            },
          ],
          server,
        ),
      );
      const wrong = "Paseo did not open the sign-in workspace.";
      if (result.error || !result.workspace?.id) return { why: result.error || wrong };
      if (result.workspace.workspaceDirectory !== dir) throw new Error(wrong);
      return { dir, workspaceId: result.workspace.id };
    };

    /**
     * The workspace that Paseo has in Mission's folder, when the one of the key (gone) does not do. None there: a person
     * archived it, and a new key makes one. The same one, or a server that does not say: the first fault stands.
     */
    const again = async (why: string, gone: string, server?: string): Promise<Space> => {
      const { dir, place } = await folder(server);
      const said = listed.safeParse(
        await link.call(
          "fetchWorkspaces",
          [{ filter: { cwd: dir, includeBackground: true }, page: { limit: 200 } }],
          server,
        ),
      );
      if (!said.success) throw new Error(why);

      const own = said.data.entries.filter(
        (one) => one.workspaceDirectory === dir && one.title === TITLE && one.background,
      );
      if (own.some((one) => one.id === gone)) throw new Error(why);
      if (own[0]) return { dir, workspaceId: own[0].id };

      const next = { ...place, round: place.round + 1 };
      places.set(server ?? "", next);
      await writePlaces();
      const made = await space(dir, next, server);
      if ("why" in made) throw new Error(made.why);
      return made;
    };

    const open = async (server?: string): Promise<Space> => {
      const { dir, place } = await folder(server);
      const made = await space(dir, place, server);
      return "why" in made ? again(made.why, "", server) : made;
    };

    const spaces = new Map<string | undefined, Promise<Space>>();
    const share = (server: string | undefined, pending: Promise<Space>) => {
      spaces.set(server, pending);
      pending.catch(() => {
        if (spaces.get(server) === pending) spaces.delete(server);
      });
      return pending;
    };

    const start = async (
      { dir, workspaceId }: Space,
      { server, title, args }: { server?: string; title: string; args: string[] },
    ): Promise<{ id: string; dir: string } | Refused> => {
      const made = terminalSaid.parse(
        await link.call(
          "createTerminal",
          [dir, title, undefined, { workspaceId, command: "/bin/sh", args }],
          server,
        ),
      );
      const id = made.terminal?.id;
      return id ? { id, dir } : { why: made.error || "Paseo made no terminal." };
    };

    return async (server: string | undefined, title: string, args: string[]) => {
      const first = spaces.get(server) ?? share(server, open(server));
      const place = await first;
      const made = await start(place, { server, title, args });
      if (!("why" in made)) return made;

      // its workspace may be gone: found or made once for all who wait
      const other =
        spaces.get(server) === first
          ? share(server, again(made.why, place.workspaceId, server))
          : spaces.get(server);
      const last = await start(await (other ?? open(server)), { server, title, args });
      if ("why" in last) throw new Error(last.why);
      return last;
    };
  },
});
