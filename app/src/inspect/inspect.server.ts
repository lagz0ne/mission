import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { capsule, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { acts, asks, copyAsk, inspectApi, what } from "./contract";
import { chatPicture, draw, drawWait, env, files, piece } from "./draw.server";

/**
 * Inspection on the server. An ask goes in the served cell `asks`; the tab it names, or every tab, answers with
 * `inspect.answer`; the ask waits for the answers, then leaves the cell. The operator asks on this machine only,
 * through a unix socket of this user (0600), as Docker's daemon socket: nothing on the public origin.
 * The cmd gives its env:
 * - APP_INSPECT_SOCKET: the socket's path; by default mission-app/inspect.sock in XDG_RUNTIME_DIR, the user's own
 *   runtime folder; neither: no socket.
 * - APP_CHROME: the Chrome that draws a picture (draw.server.ts); by default one is looked for.
 * - APP_LEAD_PICTURES: 1 lets the operator's ask take a picture of a tab, and the tab says so each time (lead-note.ts).
 *   By default it may not: the ask gives the facts in text. "Show the lead" is the human's own act and does not ask it.
 */

/** What a picture ask says while the human's setting does not let one be taken. */
const picturesWait = "No picture: pictures wait for the human's setting (APP_LEAD_PICTURES).";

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

/** Whether the human lets the operator's ask take a picture of a tab. */
const pictures = resource({
  label: "inspect.pictures.on",
  depends: { env },
  factory: ({ env }) => env.APP_LEAD_PICTURES === "1",
});

/**
 * What the operator asks: what (a picture: a copy of the view, drawn here), of which tab ("*": every tab), narrowed by
 * `filter`, with `text` for an act, waiting `wait` ms at most.
 */
export const askInput = z.object({
  // the copy a picture is drawn from is no ask of its own: it would go past the setting
  what: z.enum([...what.options, "picture"]).check(z.refine((one) => one !== "copy")),
  tab: z._default(z.string().check(z.minLength(1)), "*"),
  filter: z._default(z.string(), ""),
  text: z._default(z.string(), ""),
  wait: z._default(z.number().check(z.gte(100), z.lte(30_000)), 2_000),
});

/** Asks the tabs: the answers that came within the wait, or none. */
export const ask = operation({
  label: "inspect.ask",
  input: askInput,
  depends: { asks: asks.controller, pending, pictures },
  run: async ({ asks, pending, pictures }, { input }) => {
    if (acts.has(input.what) && input.tab === "*") {
      return {
        kind: "refused",
        reason: "an act goes to one tab: give its id (from where)",
      } as const;
    }
    const id = crypto.randomUUID();
    const got = pending.wait(id, input.tab !== "*", input.wait);
    // a picture starts with a copy the tab writes. A tab of an older build drew it itself and hung for that long: it
    // does not know this name, so it draws nothing
    const what = input.what === "picture" ? (pictures ? "copy" : "facts") : input.what;
    asks.set({ tab: input.tab, id, what, filter: input.filter, text: input.text });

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

/** Each answer with a copy of its view: drawn, one by one; the PNG is kept in `dir` as a file, its path in the answer. */
export const drawPictures = operation({
  label: "inspect.pictures",
  input: z.object({
    dir: z.string(),
    answers: z.array(z.object({ tab: z.string(), body: z.unknown() })),
  }),
  depends: { draw },
  run: async ({ draw }, { input }) => {
    await mkdir(input.dir, { recursive: true, mode: 0o700 });
    const answers: Answer[] = [];
    for (const { tab, body } of input.answers) {
      const asked = z.looseObject(copyAsk.shape).safeParse(body);
      if (!asked.success) {
        answers.push({ tab, body });
        continue;
      }

      const { copy, pieces, ...rest } = asked.data;
      const drawn = await draw.run({ input: { copy, pieces, view: rest.view } });
      if (drawn.kind === "none") {
        answers.push({ tab, body: { ...rest, error: drawn.why } });
        continue;
      }

      const path = `${input.dir}/${new Date().toISOString().replaceAll(":", "-")}-${tab.slice(0, 8)}.png`;
      await writeFile(path, Buffer.from(drawn.png, "base64"), { mode: 0o600 });
      answers.push({ tab, body: { ...rest, file: path } });
    }
    return answers;
  },
});

/** The operator's socket: POST an ask as JSON, get its answers. Null when no path is set. */
export const listener = resource({
  label: "inspect.listener",
  depends: { env, ask, pictures, drawPictures },
  factory: async ({ env, ask, pictures, drawPictures }, { defer }) => {
    const path =
      env.APP_INSPECT_SOCKET ||
      (env.XDG_RUNTIME_DIR ? `${env.XDG_RUNTIME_DIR}/mission-app/inspect.sock` : "");
    if (path === "") return null;

    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await rm(path, { force: true });
    const server = Bun.serve({
      unix: path,
      // the wait for a tab, then the drawing: longer than Bun's 10 s of silence
      idleTimeout: 120,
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
        if (!pictures) {
          const answers = said.answers.map(({ tab, body }) => ({
            tab,
            body: { ...Object(body), error: picturesWait },
          }));
          return Response.json({ ...said, answers });
        }

        // only a picture ask's answers are drawn and become files
        return Response.json({
          ...said,
          answers: await drawPictures.run({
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
 * Inspection on the server: the asks, the answers, the operator's socket, the pictures. The cmd fills the calls:
 * `inspect.api({ implement: { "inspect.answer": inspected.answer, … } })`, and serves `inspect.live`.
 */
export const inspectServer = capsule({
  label: "inspect.server",
  config: { env, files, wait: drawWait, picture: chatPicture.optional },
  exports: { ask, answer, piece, draw, listener },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(listener, { role: "worker", explain: "The operator's socket, on this machine only" });
      return done;
    },
  },
});
