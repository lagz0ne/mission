import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { daemon } from "./daemon";
import { host } from "./host";
import { approved, failures, installed, reach, store } from "./state";

/** Where this device keeps the plugins it lets run. */
export const approvalsKey = "mission.plugins.approved";

/** The first sync runs alongside the chat, before the catalog or the plugin runtime is ready. */
export const startingPlugins = data<boolean>({ label: "paseo.plugins.starting", initial: false });

const ids = z.array(z.string());

/** Read the current approvals at each step, including changes made by another tab. */
const approvals = resource({
  label: "paseo.plugins.approvals",
  depends: { store },
  factory: ({ store }) => () => {
    const parsed = ids.safeParse(JSON.parse(store.getItem(approvalsKey) ?? '["genui"]'));
    return parsed.success ? parsed.data : [];
  },
});

const bundles = z.array(
  z.object({ id: z.string(), clientBundle: z.string(), clientBundleHash: z.string() }),
);

/** Starts these plugins' client code; a plugin that runs already with this bundle stays as it is. */
export const launch = operation({
  label: "paseo.plugins.launch",
  input: z.union([bundles, z.object({ candidates: bundles })]),
  depends: { host, approvals, failures: failures.controller },
  run: async ({ host, approvals, failures }, { input }) => {
    // Loading the runtime may have taken long enough for another tab to revoke approval.
    const permitted = approvals();
    const ready = Array.isArray(input)
      ? input
      : input.candidates.filter((one) => permitted.includes(one.id));

    const started = await Promise.all(ready.map((bundle) => host.start(bundle)));
    failures.update((all) => ({
      ...Object.fromEntries(
        Object.entries(all).filter(([plugin]) => !started.some((one) => one.plugin === plugin)),
      ),
      ...Object.fromEntries(
        started.flatMap((one) => (one.error === undefined ? [] : [[one.plugin, one.error]])),
      ),
    }));
    const failed = started.filter((one) => one.error !== undefined).length;
    return { kind: "launched", running: started.length - failed, failed } as const;
  },
});

/**
 * Reads the daemon's plugins, then starts the client code of those this device lets run. The plugin runtime loads
 * only when one of them has client code.
 */
const refresh = operation({
  label: "paseo.plugins.refresh",
  depends: {
    daemon,
    approvals,
    launch,
    installed: installed.controller,
    approved: approved.controller,
    reach: reach.controller,
  },
  run: async ({ daemon, approvals, launch, installed, approved, reach }) => {
    approved.set(approvals());

    const answer = await Promise.all([daemon.catalog(), daemon.plugins()]).catch((error: unknown) =>
      String(error),
    );
    if (typeof answer === "string") {
      reach.set("out");
      return { kind: "unreachable", error: answer } as const;
    }

    const [catalog, list] = answer;
    reach.set("on");
    installed.set(
      list.map((plugin) => ({
        id: plugin.id,
        name: plugin.name ?? plugin.id,
        description: plugin.description ?? "",
        status: plugin.status,
        client: catalog.some((entry) => entry.id === plugin.id && Boolean(entry.clientBundle)),
      })),
    );

    // The user can turn a plugin off while the catalog is in flight.
    const allowed = approvals();
    approved.set(allowed);
    const ready = catalog.flatMap((entry) =>
      allowed.includes(entry.id) && entry.clientBundle && entry.clientBundleHash
        ? [
            {
              id: entry.id,
              clientBundle: entry.clientBundle,
              clientBundleHash: entry.clientBundleHash,
            },
          ]
        : [],
    );

    const launched = ready.length ? await launch.run({ input: { candidates: ready } }) : undefined;
    return { kind: "synced", plugins: list.length, running: launched?.running ?? 0 } as const;
  },
});

/** Reconnect, startup and Settings share a read. An approval changed mid-start gets its own turn. */
const reader = resource({
  label: "paseo.plugins.reader",
  depends: { refresh, store },
  factory: ({ refresh, store }) => {
    let pending: ReturnType<typeof refresh.run> | undefined;
    let key: string | null;
    const read = async (): Promise<Awaited<ReturnType<typeof refresh.run>>> => {
      const current = store.getItem(approvalsKey);
      if (pending) {
        if (key === current) return pending;
        await pending;
        return read();
      }
      key = current;
      pending = refresh.run().finally(() => {
        pending = undefined;
      });
      return pending;
    };
    return read;
  },
});

export const sync = operation({
  label: "paseo.plugins.sync",
  depends: { reader },
  run: ({ reader }) => reader(),
});

/** The human lets a plugin's client code run in Mission on this device, as Paseo's execution approval. */
export const approve = operation({
  label: "paseo.plugins.approve",
  input: z.string().check(z.minLength(1)),
  depends: { store, sync, approved: approved.controller },
  run: async ({ store, sync, approved }, { input }) => {
    const next = [...new Set([...approved.get(), input])];
    store.setItem(approvalsKey, JSON.stringify(next));
    approved.set(next);
    return sync.run();
  },
});

/** The human takes the approval back: the plugin's code stops, and all it added goes. */
export const revoke = operation({
  label: "paseo.plugins.revoke",
  input: z.string().check(z.minLength(1)),
  depends: { store, host, approved: approved.controller },
  run: async ({ store, host, approved }, { input }) => {
    const next = approved.get().filter((plugin) => plugin !== input);
    store.setItem(approvalsKey, JSON.stringify(next));
    approved.set(next);
    await host.stop(input);
    return { kind: "revoked", plugin: input } as const;
  },
});
