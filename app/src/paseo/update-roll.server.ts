import { resource } from "@tinkered/core";

import { daemonEnv } from "./own.server";
import { rollPort } from "./update-port.server";
import { homeUse } from "./update-proof.server";
import {
  toolNames,
  type Tool,
  type Roll,
  type UpdateBook,
  type UpdatePlace,
  type UpdateItem,
} from "./updates";

const fiveMinutes = 300000;
const version = /^\d+\.\d+\.\d+$/;
const tools: Tool[] = ["claude", "codex"];

/** The two idle readings are in memory. The stop and the version to restore
 * are in the same durable snapshot as the displayed versions. */
export const rollout = resource({
  label: "updates.roll",
  depends: { port: rollPort, use: homeUse, env: daemonEnv },
  factory: async ({ port, use, env }, { clock, closing }) => {
    const flag = env.NODE_ENV === "production" ? env.APP_UPDATE_ROLL : undefined;
    const first = new Map<string, { key: string; since: number }>();
    const self = {
      enabled: flag === "1" || !!flag?.startsWith("server:"),
      allows: (server: string) => flag === "1" || flag === "server:" + server,
      matches: async (home: string, tool: Tool, expected: string) => {
        const version = await port.localVersion(home, tool);
        // A later read can see the old number again on a different installation.
        if (version && version !== expected) use.record(tool, undefined);
        return version === expected;
      },
      changed: async (book: UpdateBook) => {
        const home = book.home;
        const local = book.places.find((place) => place.id === home);
        if (!home || !local) return false;

        for (const tool of tools) {
          const installed = local.items.find((item) => item.name === toolNames[tool])?.installed;
          if (
            installed &&
            use.tested(tool, installed) &&
            !(await self.matches(home, tool, installed))
          ) {
            return true;
          }
        }
        return false;
      },
      candidate: (place: UpdatePlace, tool: Tool): Roll | undefined => {
        const row = place.items.find((i) => i.name === toolNames[tool]);
        if (!row || row.error || !row.installed || !row.out) return;

        const previous = row.installed;
        const target = row.out;
        const server = place.id;
        return self.offer({ tool, previous, target, server });
      },
      offer: (base: Pick<Roll, "tool" | "previous" | "target" | "server">): Roll | undefined => {
        const { tool, previous, target, server } = base;
        if (!version.test(previous) || !version.test(target)) return { ...base, state: "release" };
        if (Bun.semver.order(target, previous) <= 0) return;
        if (!self.allows(server)) return { ...base, state: "preview" };
        return { ...base, state: use.tested(tool, target) ? "idle" : "wait" };
      },
      row: (place: UpdatePlace, prior?: Roll) => {
        if (place.error) return;
        const options = tools.flatMap((tool) => self.candidate(place, tool) ?? []);
        const ready = options.find((r) => r.state === "idle");
        if (options.length) return ready ?? options[0];

        if (prior?.state === "updated") return prior;
        if (prior?.state === "untested") return { ...prior, state: "updated" as const };
        return;
      },
      plan: (book: UpdateBook) => {
        const rows: Roll[] = [];
        for (const place of book.places) {
          if (place.id === book.home) continue;
          const prior = book.rolls?.find((r) => r.server === place.id);
          const row = self.row(place, prior);
          if (row) rows.push(row);
        }
        for (const id of first.keys()) {
          if (!rows.some((row) => row.server === id && row.state === "idle")) first.delete(id);
        }
        return rows;
      },
      observe: async (home: string, row: Roll): Promise<Roll> => {
        const check = await port.idle(home, row.server).catch(() => "Link not confirmed" as const);
        if (check === "idle" || check === "busy") return { ...row, state: check };
        return { ...row, state: "unknown", reason: check };
      },
      ready: async (home: string, row: Roll) => {
        const key = JSON.stringify([home, row.server, row.tool, row.previous, row.target]);
        const seen = await self.observe(home, row);
        if (seen.state !== "idle") {
          first.delete(row.server);
          return seen;
        }

        const now = clock.currentTimeMillis();
        const prior = first.get(row.server);
        if (prior?.key !== key) {
          first.set(row.server, { key, since: now });
          return row;
        }
        if (now - prior.since < fiveMinutes) return row;
        first.delete(row.server);
        return self.confirm(home, row);
      },
      confirm: async (home: string, row: Roll): Promise<Roll> => {
        const current = await self.matches(home, row.tool, row.target).catch(() => false);
        const latest = current ? await port.latest(row).catch(() => undefined) : undefined;
        if (latest === undefined) {
          return { ...row, state: "unknown", reason: "Couldn’t confirm versions" };
        }
        if (!version.test(latest)) return { ...row, state: "release" };

        if (latest !== row.target) return { ...row, state: "wait", target: latest };
        if (!use.tested(row.tool, latest)) return { ...row, state: "wait" };
        return { ...row, state: "updating" };
      },
      block: (rows: Roll[], barrier: Roll) => {
        first.clear();
        const others = rows
          .filter((r) => r.server !== barrier.server)
          .map((r) => ({ ...r, state: "held" as const }));
        return [barrier, ...others];
      },
      restore: (book: UpdateBook, row: Roll): Roll => {
        if (row.state === "updating") {
          const failed: Roll = {
            ...row,
            state: "failed",
            reason: "Lost update status",
            installed: undefined,
          };
          self.reflect(book, failed);
          return failed;
        }

        if (["failed", "untested", "updated", "held"].includes(row.state)) return row;
        if (!self.allows(row.server)) return { ...row, state: "preview", reason: undefined };
        return row.state === "unknown" ? row : { ...row, state: "wait" };
      },
      // Only a manual round has permission to lift a stop. An inspection error
      // retains old versions for display, so it cannot prove recovery.
      recover: async (book: UpdateBook): Promise<UpdateBook> => {
        const rows = book.rolls ?? [];
        const failed = rows.find((row) => row.state === "failed");
        if (!failed || book.error) return book;
        const place = book.places.find((p) => p.id === failed.server);
        if (!place || place.error) return book;

        const item = place.items.find(
          (i) => i.name === toolNames[failed.tool] && i.issue?.stage !== "inspect",
        );
        if (!item?.installed) return book;
        return self.confirmRecovery(book, failed, item.installed);
      },
      confirmRecovery: async (
        book: UpdateBook,
        row: Roll,
        installed: string,
      ): Promise<UpdateBook> => {
        if (!book.home || (await port.linkProblem(book.home, row.server))) return book;
        const healthy = await port.verify(row).catch(() => false);
        const others = book.rolls?.filter((one) => one.server !== row.server) ?? [];
        const result = { ...row, installed };
        if (!healthy) return { ...book, rolls: [result, ...others] };

        first.clear();
        if (installed === row.previous) return { ...book, rolls: others };
        const state: Roll["state"] = installed === row.target ? "updated" : "untested";
        return { ...book, rolls: [{ ...result, state, reason: undefined }, ...others] };
      },
      guarded: async (book: UpdateBook) => {
        const last = book.rolls ?? [];
        const failed = last.find((r) => r.state === "failed" || r.state === "updating");
        if (failed) return self.block(last, { ...failed, state: "failed" });

        const ahead = last.find((r) => r.state === "untested");
        if (!ahead) return;
        if (!ahead.installed || !use.tested(ahead.tool, ahead.installed)) {
          return self.block(last, ahead);
        }
        if (!book.home || (await port.localVersion(book.home, ahead.tool)) !== ahead.installed) {
          use.clear();
          return self.block(last, ahead);
        }
        return;
      },
      reflect: (book: UpdateBook, row: Roll) => {
        const replace = (item: UpdateItem): UpdateItem => {
          if (item.name !== toolNames[row.tool]) return item;
          if (row.state === "wait") {
            return { ...item, out: row.target, checked: clock.currentTimeMillis() };
          }
          return {
            name: item.name,
            installed: row.installed,
            out: row.installed === row.previous ? item.out : undefined,
            was: row.previous,
            previousCheck: item.checked,
          };
        };
        book.places = book.places.map((p) =>
          p.id === row.server ? { ...p, items: p.items.map(replace) } : p,
        );
      },
      tick: async (
        book: UpdateBook,
        publish: (book: UpdateBook) => Promise<void>,
      ): Promise<UpdateBook> => {
        if (self.enabled) use.track(book);
        const stopped = await self.guarded(book);
        if (stopped) return { ...book, rolls: stopped };
        if (!book.home || book.error) {
          first.clear();
          return book;
        }

        const rolls = self.plan(book);
        const next = { ...book, rolls };
        await self.visit(next, book.home, publish);

        next.rolls.forEach((row) => {
          if (row.state !== "unknown" || !row.reason) return;
          const prior = book.rolls?.find((r) => r.server === row.server);
          if (prior?.state !== "unknown" || prior.reason !== row.reason) {
            console.warn("Tool update waiting · " + row.reason);
          }
        });
        return next;
      },
      visit: async (
        book: UpdateBook & { rolls: Roll[] },
        home: string,
        publish: (book: UpdateBook) => Promise<void>,
      ) => {
        const { rolls } = book;
        for (const [i, row] of rolls.entries()) {
          if (row.state !== "idle") continue;
          const next = await self.ready(home, row);
          rolls[i] = next;
          if (next.state === "wait" && next.target !== row.target) self.reflect(book, next);
          if (next.state !== "updating") continue;

          await publish({ ...book, rolls: [...rolls] });
          // The release lookup can take a minute. Check the route and all work
          // after saving the marker. ready has already consumed the idle readings.
          const seen = await self.observe(home, row);
          if (seen.state !== "idle") {
            rolls[i] = seen;
            break;
          }

          closing.throwIfAborted();
          const done = await port.apply(next);
          first.clear();
          rolls[i] = done;
          self.reflect(book, done);
          if (done.state !== "updated") book.rolls = self.block(rolls, done);
          break;
        }
      },
    };
    return self;
  },
});
