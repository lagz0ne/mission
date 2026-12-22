import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { acts, asks, inspectApi, what } from "./contract";

/**
 * Inspection on the server. An ask goes in the served cell `asks`; the tab it names, or every tab, answers with
 * `inspect.answer`; the ask waits for the answers, then leaves the cell. The operator asks on this machine only,
 * through a unix socket of this user (0600), as Docker's daemon socket: nothing on the public origin.
 * The cmd gives its env:
 * - APP_INSPECT_SOCKET: the socket's path; by default mission-app/inspect.sock in XDG_RUNTIME_DIR, the user's own
 *   runtime folder; neither: no socket.
 */
export const env = tag<Readonly<Record<string, string | undefined>>>({
  label: "inspect.env",
  default: {},
});

/** One tab's answer. */
type Answer = { tab: string; body: unknown };

/** The asks that wait, by id: the answers so far, and the wake of the one waiting. */
const pending = resource({
  label: "inspect.pending",
  factory: (_, { defer }) => {
    const open = new Map<string, { answers: Answer[]; first: boolean; wake: () => void }>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    defer(() => {
      for (const timer of timers) clearTimeout(timer);
    });
    return {
      /** Waits for the answers to `id`: the first one (one tab asked), or all within `ms` ("*"). */
      wait: (id: string, first: boolean, ms: number) =>
        new Promise<Answer[]>((done) => {
          const answers: Answer[] = [];
          const end = () => {
            clearTimeout(timer);
            timers.delete(timer);
            open.delete(id);
            done(answers);
          };
          const timer = setTimeout(end, ms);
          timers.add(timer);
          open.set(id, { answers, first, wake: end });
        }),
      /** An answer: kept if its ask still waits, and the end of the wait when one tab was asked. */
      take: (id: string, answer: Answer) => {
        const one = open.get(id);
        if (!one) return false;

        one.answers.push(answer);
        if (one.first) one.wake();
        return true;
      },
    };
  },
});

/**
 * What the operator asks: what, of which tab ("*": every tab), narrowed by `filter`, with `text` for an act, waiting
 * `wait` ms at most.
 */
export const askInput = z.object({
  what,
  tab: z._default(z.string().check(z.minLength(1)), "*"),
  filter: z._default(z.string(), ""),
  text: z._default(z.string(), ""),
  wait: z._default(z.number().check(z.gte(100), z.lte(30_000)), 2_000),
});

/** Asks the tabs: the answers that came within the wait, or none. */
export const ask = operation({
  label: "inspect.ask",
  input: askInput,
  depends: { asks: asks.controller, pending },
  run: async ({ asks, pending }, { input }) => {
    if (acts.has(input.what) && input.tab === "*") {
      return {
        kind: "refused",
        reason: "an act goes to one tab: give its id (from where)",
      } as const;
    }
    const id = crypto.randomUUID();
    const got = pending.wait(id, input.tab !== "*", input.wait);
    asks.set({ tab: input.tab, id, what: input.what, filter: input.filter, text: input.text });

    const answers = await got;
    asks.delete({ tab: input.tab, id });

    return answers.length > 0 ? ({ kind: "answered", answers } as const) : ({ kind: "silent" } as const);
  },
});

/** A tab's answer: taken while its ask waits; late once the ask stopped waiting. */
export const answer = operation({
  label: "inspect.answer.take",
  input: inspectApi["inspect.answer"].input,
  depends: { pending },
  run: ({ pending }, { input }) =>
    pending.take(input.id, { tab: input.tab, body: input.body })
      ? ({ kind: "taken" } as const)
      : ({ kind: "late" } as const),
});

/** A data URL of a PNG: its bytes. */
const pngOf = z.looseObject({ png: z.string().check(z.startsWith("data:image/png;base64,")) });

/** Each answer with a picture: the PNG kept in `dir` as a file, its path in the answer in place of the bytes. */
export const keepPictures = operation({
  label: "inspect.pictures",
  input: z.object({
    dir: z.string(),
    answers: z.array(z.object({ tab: z.string(), body: z.unknown() })),
  }),
  run: async (_, { input }) => {
    await mkdir(input.dir, { recursive: true, mode: 0o700 });
    return Promise.all(
      input.answers.map(async (one) => {
        const picture = pngOf.safeParse(one.body);
        if (!picture.success) return one;

        const path = `${input.dir}/${new Date().toISOString().replaceAll(":", "-")}-${one.tab.slice(0, 8)}.png`;
        await writeFile(
          path,
          Buffer.from(picture.data.png.slice(picture.data.png.indexOf(",") + 1), "base64"),
          {
            mode: 0o600,
          },
        );
        const { png: _bytes, ...rest } = picture.data;
        return { tab: one.tab, body: { ...rest, file: path } };
      }),
    );
  },
});

/** The operator's socket: POST an ask as JSON, get its answers. Null when no path is set. */
export const listener = resource({
  label: "inspect.listener",
  depends: { env, ask, keepPictures },
  factory: async ({ env, ask, keepPictures }, { defer }) => {
    const path =
      env.APP_INSPECT_SOCKET ||
      (env.XDG_RUNTIME_DIR ? `${env.XDG_RUNTIME_DIR}/mission-app/inspect.sock` : "");
    if (path === "") return null;

    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await rm(path, { force: true });
    const server = Bun.serve({
      unix: path,
      fetch: async (request) => {
        const read = askInput.safeParse(await request.json().catch(() => null));
        if (!read.success) {
          return Response.json({ kind: "invalid", issues: read.error.issues }, { status: 400 });
        }

        const said = await ask.run({ input: read.data });
        if (said.kind !== "answered") {
          return Response.json(said, { status: said.kind === "refused" ? 400 : 200 });
        }
        if (read.data.what !== "picture") return Response.json(said);

        // only a picture ask's answers become files
        return Response.json({
          ...said,
          answers: await keepPictures.run({
            input: { dir: `${dirname(path)}/pictures`, answers: said.answers },
          }),
        });
      },
    });
    await chmod(path, 0o600);
    defer(() => void server.stop(true));
    return path;
  },
});

/**
 * Inspection on the server: the asks, the answers, the operator's socket. The cmd fills the call:
 * `inspect.api({ implement: { "inspect.answer": inspected.answer } })`, and serves `inspect.live`.
 */
export const inspectServer = capsule({
  label: "inspect.server",
  config: { env },
  exports: { ask, answer, listener, keepPictures },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(listener, { role: "worker", explain: "The operator's socket, on this machine only" });
      return done;
    },
  },
});
