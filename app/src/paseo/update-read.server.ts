import { version as bundled } from "@repo/app/node_modules/@getpaseo/client/package.json";
import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { directorySaid } from "./account-book.server";
import { link } from "./bridge.server";
import { configWords, daemonEnv, jsonOf, textOf } from "./own.server";
import { snapshotSaid } from "./profile-cli.server";
import type { UpdateBook, UpdateItem, UpdatePlace } from "./updates";

const info = z.object({
  serverId: z.string(),
  version: z.nullish(z.string()),
  features: z.optional(z.object({ providerInstallation: z.optional(z.boolean()) })),
});

const settings = z.object({
  config: z.object({
    providers: z.optional(
      z.record(
        z.string(),
        z.object({ extends: z.optional(z.string()), enabled: z.optional(z.boolean()) }),
      ),
    ),
  }),
});

const inspection = z.object({
  provider: z.string(),
  error: z.null(),
  installation: z.nullable(
    z.object({
      inspection: z.optional(z.object({ status: z.string(), version: z.optional(z.string()) })),
    }),
  ),
});

const result = z.object({
  provider: z.string(),
  error: z.null(),
  updateCheck: z.nullable(
    z.object({ status: z.string(), versions: z.optional(z.array(z.string())) }),
  ),
});

const manifest = z.object({
  version: z.string().check(z.regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/)),
});

const names: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

type Target = { id: string; name: string; server?: string; offline?: boolean };
type Releases = { server?: string | undefined; client?: string | undefined };

/** The only HTTP reads. Tests replace the network at this boundary. */
export const updateFetch = resource({
  label: "updates.fetch",
  factory:
    () =>
    async (url: string, signal: AbortSignal): Promise<unknown> => {
      const response = await fetch(url, { signal, redirect: "error", credentials: "omit" });
      if (!response.ok) return null;
      return response.json();
    },
});

/** Read the local manifest only for the daemon Mission owns, at the path used by mission daemon. */
const installedServer = resource({
  label: "updates.installed",
  depends: { env: daemonEnv, configWords, textOf, jsonOf },
  factory:
    ({ env, configWords, textOf, jsonOf }) =>
    async () => {
      const pathOf = (configured: string) => {
        const home = env.HOME ?? "";
        const data = env.XDG_DATA_HOME || (home ? home + "/.local/share" : "");
        return (
          env.MISSION_DAEMON_SERVER ||
          configured ||
          (data && data + "/mission-daemon/server")
        ).replace(/^~(?=\/|$)/, home);
      };

      const words = await configWords.run();
      if ((env.MISSION_DAEMON || words.daemon) !== "own") return;
      const path = pathOf(words.daemonServer);
      if (!path.startsWith("/")) return;

      const input = await textOf.run({
        input: path + "/node_modules/@getpaseo/server/package.json",
      });
      return manifest.safeParse(jsonOf.run({ input })).data?.version;
    },
});

/** All calls are serial. A slow or older daemon cannot hold up the next server forever. */
export const updateRead = resource({
  label: "updates.read",
  depends: { link, send: updateFetch, installedServer },
  factory: async ({ link, send, installedServer }, { clock, closing }) => {
    const self = {
      within: async (ms: number, read: (signal: AbortSignal) => Promise<unknown>) => {
        const stop = new AbortController();
        try {
          const signal = AbortSignal.any([closing, stop.signal]);
          if (signal.aborted) return null;
          const limit = clock.sleep(ms, signal).then(() => null);
          return await Promise.race([limit, read(signal)]);
        } catch {
          return null;
        } finally {
          stop.abort();
        }
      },
      call: (method: string, server?: string, provider?: string) => {
        const args = provider
          ? [provider, { refresh: true }]
          : method === "getProvidersSnapshot"
            ? [{}]
            : [];
        return self.within(provider ? 60000 : 5000, () => link.call(method, args, server));
      },
      latest: async (pkg: string) => {
        const body = await self.within(5000, (signal) =>
          send("https://registry.npmjs.org/@getpaseo%2f" + pkg + "/latest", signal),
        );
        return manifest.safeParse(body).data?.version;
      },
      problem: (old?: { failed?: number | undefined }, error = "Check failed") => ({
        error,
        failed: old?.failed ?? clock.currentTimeMillis(),
      }),
      // A lookup belongs to the version checked. Linked Paseo only reports the running version.
      missed: (one: UpdateItem, old?: UpdateItem): UpdateItem => {
        const same =
          old &&
          (one.installed
            ? one.installed === old.installed
            : !old.installed && one.running && one.running === old.running);
        const lookup = same ? { out: old.out, checked: old.checked } : {};
        return { ...one, ...lookup, ...self.problem(old) };
      },
      paseo: (one: UpdateItem, latest: string | undefined, old?: UpdateItem): UpdateItem => {
        if (!latest) return self.missed(one, old);
        const version = manifest.safeParse({ version: one.installed || one.running }).data?.version;
        const newer = version && Bun.semver.order(latest, version) > 0;
        return { ...one, checked: clock.currentTimeMillis(), out: newer ? latest : undefined };
      },
      packages: async (
        place: Target,
        running: string | undefined,
        versions: Releases,
        old?: UpdatePlace,
      ) => {
        const installed = place.server ? undefined : await installedServer();
        const items: UpdateItem[] = [];
        if (installed || running) {
          items.push(
            self.paseo(
              { name: "Paseo server", running, installed },
              versions.server,
              old?.items.find((i) => i.name === "Paseo server"),
            ),
          );
        }
        if (!place.server) {
          items.push(
            self.paseo(
              { name: "Paseo client", installed: bundled },
              versions.client,
              old?.items.find((i) => i.name === "Paseo client"),
            ),
          );
        }
        return items;
      },
      bases: async (at?: string) => {
        const { entries } = snapshotSaid.parse(await self.call("getProvidersSnapshot", at));
        const { providers = {} } = settings.parse(await self.call("getDaemonConfig", at)).config;
        const on = (id: string) =>
          providers[id]?.enabled ?? entries.find((e) => e.provider === id)?.enabled ?? true;

        const ids = new Set<string>();
        for (const { provider } of entries) {
          const base = providers[provider]?.extends;
          const id = base && base !== "acp" ? base : provider;
          if (on(id) && on(provider)) ids.add(id);
        }
        return ids;
      },
      inspect: async (at: string | undefined, id: string) => {
        const read = inspection.safeParse(
          await self.call("inspectProviderInstallation", at, id),
        ).data;
        if (!read || read.provider !== id) return null;
        const seen = read.installation?.inspection;
        if (seen?.status === "error") return null;
        return seen ?? { status: "", version: undefined };
      },
      harness: async (
        at: string | undefined,
        id: string,
        old?: UpdateItem,
      ): Promise<UpdateItem> => {
        const name = names[id] ?? id;
        const seen = await self.inspect(at, id);
        if (!seen) return { ...old, name, ...self.problem(old) };
        if (seen.status === "not_installed") return { name, absent: true };

        const one = { name, installed: seen.version };
        const reply = result.safeParse(await self.call("checkProviderUpdates", at, id)).data;
        if (!reply || reply.provider !== id) return self.missed(one, old);
        return self.checked(one, reply.updateCheck, old);
      },
      checked: (
        one: UpdateItem,
        check: z.infer<typeof result>["updateCheck"],
        old?: UpdateItem,
      ): UpdateItem => {
        const checked = clock.currentTimeMillis();
        if (!check) return one;
        if (check.status === "available") {
          return { ...one, checked, out: check.versions?.join(", ") || "New version" };
        }

        if (check.status === "current") return { ...one, checked };
        if (check.status === "error") return self.missed(one, old);
        return one;
      },
      providers: async (
        place: UpdatePlace,
        at: string | undefined,
        show: (place: UpdatePlace) => void,
        old?: UpdatePlace,
      ) => {
        try {
          const bases = await self.bases(at);
          const waiting =
            old?.items.filter((i) => i.name !== "Paseo server" && i.name !== "Paseo client") ?? [];
          for (const base of bases) {
            const previous = waiting.find((i) => i.name === (names[base] ?? base));
            const pending = waiting.filter(
              (i) => !place.items.some((done) => done.name === i.name),
            );
            show({ ...place, items: [...place.items, ...pending] });
            place.items.push(await self.harness(at, base, previous));
          }
          return place;
        } catch {
          const kept = old?.items.filter((i) => !i.name.startsWith("Paseo ")) ?? [];
          return {
            ...place,
            ...self.problem(old, "Couldn’t read harnesses"),
            items: [...place.items, ...kept],
          };
        }
      },
      place: async (
        target: Target,
        versions: Releases,
        show: (place: UpdatePlace) => void,
        old?: UpdatePlace,
      ): Promise<UpdatePlace> => {
        const { server, id, name } = target;
        const missed = (error: string) => ({
          id,
          name,
          items: old?.items ?? [],
          ...self.problem(old, error),
        });
        if (target.offline) return missed("Offline");
        const said = info.safeParse(await self.call("getLastServerInfoMessage", server)).data;
        if (!said || said.serverId !== id) return missed("Couldn’t read server");

        const items = await self.packages(target, said.version ?? undefined, versions, old);
        const place = { id, name, items };
        if (!said.features?.providerInstallation) return place;
        return self.providers(place, server, show, old);
      },
      // Older daemons may know their own identity without serving a host directory.
      directory: async () => {
        const listed = directorySaid.safeParse(await self.call("listHosts")).data;
        if (listed?.self) return { home: listed.self, hosts: listed.hosts, missing: false };

        const home = info.parse(await self.call("getLastServerInfoMessage"));
        return {
          home: { serverId: home.serverId, label: "This server" },
          hosts: listed?.hosts ?? [],
          missing: !listed,
        };
      },
      targets: async () => {
        const { home, hosts, missing } = await self.directory();
        const targets: Target[] = [{ id: home.serverId, name: home.label || "This server" }];
        for (const host of hosts) {
          const id = host.serverId;
          if (!id || !host.enabled || targets.some((t) => t.id === id)) continue;
          targets.push({
            id,
            server: id,
            name: host.label || "Linked server",
            offline: host.status !== "online",
          });
        }
        return { targets, missing };
      },
      round: async (
        old: UpdateBook,
        attempt: number,
        publish: (places: UpdatePlace[]) => void,
      ): Promise<UpdateBook> => {
        const { targets, missing } = await self.targets();
        const versions = {
          server: await self.latest("server"),
          client: await self.latest("client"),
        };
        const places: UpdatePlace[] = [];
        for (const target of targets) {
          if (closing.aborted) throw Error("Closed");
          const show = (one: UpdatePlace) => {
            const next = [...places, one];
            const rest = old.places.filter((p) => !next.some((done) => done.id === p.id));
            publish([...next, ...rest]);
          };

          const previous = old.places.find((p) => p.id === target.id);
          const done = await self.place(target, versions, show, previous);
          if (closing.aborted) throw Error("Closed");
          show(done);
          places.push(done);
        }

        const done = { places, attempt, checking: false };
        if (!missing) return done;

        const kept = old.places.slice(1).filter((p) => p.id !== places[0]?.id);
        return {
          ...done,
          places: [...places, ...kept],
          ...self.problem(old, "Couldn’t list linked servers"),
        };
      },
    };
    return self;
  },
});
