import { capsule, operation, resource } from "@tinkered/core";

import { paseoApi } from "./contract";
import { daemonEnv, jsonOf, stateFile, stateWrite, textOf } from "./own.server";
import { updateRead } from "./update-read.server";
import { rollout } from "./update-roll.server";
import { updates, updateBook, type UpdateBook } from "./updates";

const name = "updates.json";
const day = 86400000;
const delay = 5 * 60000;

/** One worker for every tab. Save the attempt before the first request, including when the app stops mid-pass. */
const schedule = resource({
  label: "updates.schedule",
  depends: {
    live: updates.controller,
    env: daemonEnv,
    stateFile,
    stateWrite,
    textOf,
    jsonOf,
    read: updateRead,
    rollout,
  },
  factory: async (
    { live, env, stateFile, stateWrite, textOf, jsonOf, read, rollout },
    { clock, closing },
  ) => {
    const input = stateFile.run({ input: name });
    const load = async () =>
      updateBook.safeParse(jsonOf.run({ input: await textOf.run({ input }) })).data;
    const saved = await load();
    let last: UpdateBook = saved
      ? { ...saved, checking: false }
      : { attempt: 0, places: [], checking: false };

    if (saved?.checking) {
      last = { ...last, error: "Check interrupted", failed: saved.failed ?? saved.attempt };
    }
    if (last.rolls) last.rolls = last.rolls.map((row) => rollout.restore(last, row));
    live.set(last);
    let busy = false;

    const self = {
      save: (value: UpdateBook) => stateWrite.run({ input: { name, text: JSON.stringify(value) } }),
      mark: async (book: UpdateBook) => {
        last = book;
        await self.save(book);
        const saved = await load();
        if (
          !saved ||
          JSON.stringify(saved.rolls) !== JSON.stringify(updateBook.parse(book).rolls)
        ) {
          throw Error("Roll was not saved");
        }
        live.set({ ...book, checking: true });
      },
      run: async (attempt: number, refresh: boolean, manual: boolean) => {
        if (refresh) await self.refresh(attempt);
        if (manual) last = await rollout.recover(last);
        last = await rollout.tick(last, self.mark);
        await self.save(last);
      },
      refresh: async (attempt: number) => {
        const started = { ...last, attempt, checking: true };
        live.set(started);
        await self.save(started);
        if ((await load())?.attempt !== attempt) throw Error("No state file");

        last = await read.round(last, attempt, (places) => live.set({ ...started, places }));
      },
      start: (manual: boolean) => {
        const now = clock.currentTimeMillis();
        if (busy || closing.aborted) return false;
        const refresh = manual || !last.attempt || now - last.attempt >= day;
        if (!refresh && !rollout.enabled) return false;

        busy = true;
        void self
          .run(now, refresh, manual)
          .catch(() => {
            if (closing.aborted) return;
            last = { ...last, attempt: now, checking: false, ...read.problem(last) };
            return self.save(last);
          })
          .finally(() => {
            busy = false;
            if (!closing.aborted) live.set(last);
          });

        return true;
      },
      daily: async () => {
        // The optional login probes also wake every five minutes. Offset the first
        // wake by a minute so the daily check does not start alongside them.
        let wait = delay + 60000;
        while (!closing.aborted) {
          await clock.sleep(wait, closing).catch(() => undefined);
          wait = delay;
          self.start(false);
        }
      },
    };

    if (env.NODE_ENV === "production") void self.daily();
    return self;
  },
});

/** Returns immediately. The result travels through the same live data as an automatic check. */
export const checkUpdates = operation({
  label: "updates.check",
  input: paseoApi["updates.check"].input,
  depends: { schedule },
  run: async ({ schedule }) => schedule.start(true),
});

export const updateWorker = capsule({
  label: "updates.worker",
  exports: { schedule },
  hooks: {
    async start({ next, load }) {
      const done = await next();
      await load(schedule, { role: "worker", explain: "Checks releases once a day after startup" });
      return done;
    },
  },
});
