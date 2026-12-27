import { version as bundled } from "@repo/app/node_modules/@getpaseo/client/package.json";
import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { directorySaid } from "./account-book.server";
import { link } from "./bridge.server";
import { configWords, daemonEnv, jsonOf, textOf } from "./own.server";
import { snapshotSaid } from "./profile-cli.server";
import {
  toolNames,
  reportedVersion,
  versionNumber,
  type UpdateBook,
  type UpdateItem,
  type UpdatePlace,
  type UpdateIssue,
} from "./updates";

export const serverInfo = z.object({
  serverId: z.string(),
  version: reportedVersion,
  features: z.optional(
    z.object({
      providerInstallation: z.optional(z.boolean()),
      agentMessageQueue: z.optional(z.boolean()),
      backgroundAgents: z.optional(z.boolean()),
      backgroundWorkspaces: z.optional(z.boolean()),
    }),
  ),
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
  error: z.nullable(z.string()),
  installation: z.nullable(
    z.object({
      canUpdate: z.optional(z.boolean()),
      inspection: z.optional(
        z.object({
          status: z.enum(["installed", "not_installed", "error"]),
          message: z.optional(z.string()),
          version: reportedVersion,
        }),
      ),
    }),
  ),
});

const result = z.object({
  provider: z.string(),
  error: z.nullable(z.string()),
  updateCheck: z.nullable(
    z.object({
      status: z.enum(["current", "available", "unknown", "error"]),
      message: z.optional(z.string()),
      versions: z.catch(z.optional(z.array(versionNumber)), undefined),
    }),
  ),
});

const manifest = z.object({ version: versionNumber });

const names: Record<string, string> = {
  ...toolNames,
  opencode: "OpenCode",
};

type Target = { id: string; name: string; server?: string; offline?: boolean };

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

type Read<T> = { data: T; issue?: undefined } | { data?: undefined; issue: UpdateIssue };
type Release = Read<{ version: string; checked: number }>;
type Releases = { server: Release; client: Release };
const retryAfter = 60000;
const mismatch = new Error("Wrong server");
const invalid = new Error("Invalid reply");
const unanswered = new Error("Timed out");

/** Only fixed codes cross the server boundary. Provider messages can contain commands and secrets. */
export const probes = resource({
  label: "updates.probes",
  depends: { link, send: updateFetch },
  factory: async ({ link, send }, { clock, closing }) => {
    const self = {
      slow: (item: { issue?: UpdateIssue | undefined }) => item.issue?.reason === "timeout",
      within: async <T>(
        stage: UpdateIssue["stage"],
        ms: number,
        run: (signal: AbortSignal) => Promise<T>,
      ): Promise<Read<T>> => {
        const start = clock.currentTimeMillis();
        const stop = new AbortController();
        try {
          const signal = AbortSignal.any([closing, stop.signal]);
          signal.throwIfAborted();
          const limit = clock.sleep(ms, signal).then(() => {
            throw unanswered;
          });
          return { data: await Promise.race([limit, run(signal)]) };
        } catch (error) {
          const reason = (): UpdateIssue["reason"] => {
            if (error === mismatch) return "mismatch";
            if (error === invalid || error instanceof z.core.$ZodError) return "invalid";
            if (!(error instanceof Error)) return "unavailable";

            const timedOut = () =>
              ("code" in error && error.code === "DAEMON_REQUEST_TIMEOUT") ||
              /\b(time(?:d\s*out|out)|etimedout|deadline exceeded)\b/i.test(error.message);
            if (timedOut()) return "timeout";

            const text = error.message;
            if (/\b(eacces|eperm|forbidden|permission denied|unauthorized)\b/i.test(text)) {
              return "denied";
            }
            return error.cause === "provider" ? "failed" : "unavailable";
          };

          const elapsedMs = Math.max(0, clock.currentTimeMillis() - start);
          return { issue: { stage, reason: reason(), elapsedMs } };
        } finally {
          stop.abort();
        }
      },
      latest: (pkg: string) =>
        self.within("registry", 5000, async (signal) => {
          const body = await send(
            "https://registry.npmjs.org/@getpaseo%2f" + pkg + "/latest",
            signal,
          );
          if (!body) throw Error("Registry unavailable");
          return { version: manifest.parse(body).version, checked: clock.currentTimeMillis() };
        }),
      directory: () =>
        self.within("directory", 5000, async () =>
          directorySaid.parse(await link.call("listHosts", [])),
        ),
      identity: (at?: string, expected?: string) =>
        self.within("server", 5000, async () => {
          const server = serverInfo.parse(await link.call("getLastServerInfoMessage", [], at));
          if (expected && server.serverId !== expected) throw mismatch;
          return server;
        }),
      bases: async (at?: string) => {
        const snapshot = await self.within("providers", 5000, async () =>
          snapshotSaid.parse(await link.call("getProvidersSnapshot", [{}], at)),
        );
        if (snapshot.issue) return snapshot;
        const config = await self.within("settings", 5000, async () =>
          settings.parse(await link.call("getDaemonConfig", [], at)),
        );
        if (config.issue) return config;

        const { entries } = snapshot.data;
        const { providers = {} } = config.data.config;
        const on = (id: string) =>
          providers[id]?.enabled ?? entries.find((e) => e.provider === id)?.enabled ?? true;
        const enabled = () => {
          const ids = new Set<string>();
          for (const { provider } of entries) {
            const base = providers[provider]?.extends;
            const id = base && base !== "acp" ? base : provider;
            if (on(id) && on(provider)) ids.add(id);
          }
          return ids;
        };
        return { data: enabled(), issue: undefined };
      },
      inspect: (at: string | undefined, id: string) =>
        self.within("inspect", 60000, async () => {
          const read = inspection.parse(
            await link.call("inspectProviderInstallation", [id, { refresh: true }], at),
          );

          if (read.provider !== id) throw invalid;
          if (read.error !== null) throw new Error(read.error, { cause: "provider" });
          const seen = read.installation?.inspection;
          if (seen?.status === "error") throw new Error(seen.message, { cause: "provider" });
          return seen && { ...seen, canUpdate: read.installation?.canUpdate };
        }),
      lookup: (at: string | undefined, id: string) =>
        self.within("lookup", 60000, async () => {
          const read = result.parse(
            await link.call("checkProviderUpdates", [id, { refresh: true }], at),
          );

          if (read.provider !== id) throw invalid;
          if (read.error !== null) throw new Error(read.error, { cause: "provider" });
          const check = read.updateCheck;
          if (check?.status === "error") throw new Error(check.message, { cause: "provider" });
          return check;
        }),
    };
    return self;
  },
});

/** Serial on both passes. A timeout retries once after the other servers have had their turn. */
export const updateRead = resource({
  label: "updates.read",
  depends: { probe: probes, installedServer },
  factory: async ({ probe, installedServer }, { clock, closing }) => {
    const self = {
      problem: (
        old?: { failed?: number | undefined },
        error = "Check failed",
        issue?: UpdateIssue,
      ) => ({
        error,
        failed: old?.failed ?? clock.currentTimeMillis(),
        issue,
      }),
      missed: (one: UpdateItem, issue: UpdateIssue, old?: UpdateItem): UpdateItem => {
        const { installed, running, checked, previousCheck, out } = old ?? {};
        const same =
          one.installed === installed && (installed || (running && one.running === running));
        // Only the timestamp survives a change of installed version.
        const lookup =
          same && checked ? { out, checked } : { previousCheck: checked ?? previousCheck };
        return { ...one, ...lookup, ...self.problem(old, "Check failed", issue) };
      },
      paseo: (one: UpdateItem, latest: Release, old?: UpdateItem): UpdateItem => {
        if (latest.issue) return self.missed(one, latest.issue, old);
        const version = manifest.safeParse({ version: one.installed || one.running }).data?.version;
        const newer = version && Bun.semver.order(latest.data.version, version) > 0;
        return {
          ...one,
          checked: latest.data.checked,
          out: newer ? latest.data.version : undefined,
        };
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

      harness: async (
        at: string | undefined,
        id: string,
        old?: UpdateItem,
      ): Promise<UpdateItem> => {
        const name = names[id] ?? id;
        const seen = await probe.inspect(at, id);
        if (seen.issue) return { ...old, name, ...self.problem(old, "Check failed", seen.issue) };
        if (seen.data?.status === "not_installed") return { name, absent: true };

        const one = { name, installed: seen.data?.version, was: old?.was };
        const reply = await probe.lookup(at, id);
        if (reply.issue) return self.missed(one, reply.issue, old);
        return self.checked(one, reply.data);
      },
      checked: (one: UpdateItem, check: z.infer<typeof result>["updateCheck"]): UpdateItem => {
        const checked = clock.currentTimeMillis();
        if (check?.status === "available") {
          const out = check.versions?.length === 1 ? check.versions[0] : "New version";
          return { ...one, checked, out };
        }
        if (check?.status === "current") return { ...one, checked };
        return one;
      },
      keep: (retry: boolean, previous?: UpdateItem) =>
        retry && previous && !probe.slow(previous) ? previous : undefined,
      providers: async (
        place: UpdatePlace,
        at: string | undefined,
        show: (place: UpdatePlace) => void,
        old?: UpdatePlace,
        retry = false,
      ) => {
        const waiting = old?.items.filter((i) => !i.name.startsWith("Paseo ")) ?? [];
        const bases = await probe.bases(at);
        if (bases.issue) {
          return {
            ...place,
            ...self.problem(old, "Couldn’t read harnesses", bases.issue),
            items: [...place.items, ...waiting],
          };
        }
        for (const base of bases.data) {
          const previous = waiting.find((i) => i.name === (names[base] ?? base));
          const kept = self.keep(retry, previous);
          if (kept) {
            place.items.push(kept);
            continue;
          }

          const pending = waiting.filter((i) => !place.items.some((done) => done.name === i.name));
          show({ ...place, items: [...place.items, ...pending] });
          place.items.push(await self.harness(at, base, previous));
        }
        return place;
      },
      place: async (
        target: Target,
        versions: Releases,
        show: (place: UpdatePlace) => void,
        old?: UpdatePlace,
        retry = false,
      ): Promise<UpdatePlace> => {
        const { server, id, name } = target;
        const missed = (error: string, issue: UpdateIssue) => ({
          id,
          name,
          items: old?.items ?? [],
          ...self.problem(old, error, issue),
        });

        if (target.offline) {
          return missed("Offline", { stage: "server", reason: "offline", elapsedMs: 0 });
        }
        const said = await probe.identity(server, id);
        if (said.issue) return missed("Couldn’t read server", said.issue);
        const items = await self.packages(target, said.data.version ?? undefined, versions, old);
        const place = { id, name, items };
        if (!said.data.features?.providerInstallation) return place;
        return self.providers(place, server, show, old, retry);
      },
      directory: async () => {
        const listed = await probe.directory();
        if (listed.data?.self) {
          return { home: listed.data.self, hosts: listed.data.hosts, issue: undefined };
        }
        const home = await probe.identity();
        return {
          home: home.data && { serverId: home.data.serverId, label: "This server" },
          hosts: listed.data?.hosts ?? [],
          issue: home.issue ?? listed.issue,
        };
      },
      targets: async () => {
        const { home, hosts, issue } = await self.directory();
        const targets: Target[] = [];
        if (home) targets.push({ id: home.serverId, name: home.label || "This server" });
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
        return { targets, issue };
      },
      quiet: <T extends UpdateItem | UpdatePlace>(one: T) => {
        if (!probe.slow(one)) return one;
        return { ...one, issue: undefined, error: undefined, failed: undefined };
      },
      visible: (places: UpdatePlace[]) =>
        places.map((p) => ({ ...self.quiet(p), items: p.items.map(self.quiet) })),
      round: async (
        old: UpdateBook,
        attempt: number,
        publish: (places: UpdatePlace[]) => void,
      ): Promise<UpdateBook> => {
        const directory = await self.targets();
        const versions = {
          server: await probe.latest("server"),
          client: await probe.latest("client"),
        };
        const places: UpdatePlace[] = [];
        for (const target of directory.targets) {
          if (closing.aborted) throw Error("Closed");
          const show = (one: UpdatePlace) => {
            const next = [...places, one];
            const rest = old.places.filter((p) => !next.some((done) => done.id === p.id));
            publish([...self.visible(next), ...rest]);
          };

          const previous = old.places.find((p) => p.id === target.id);
          const done = await self.place(target, versions, show, previous);
          if (closing.aborted) throw Error("Closed");
          show(done);
          places.push(done);
        }
        const next = await self.retry(directory, versions, places, old);
        const done = {
          places: next.places,
          attempt,
          checking: false,
          home: directory.targets.find((t) => !t.server)?.id,
          rolls: old.rolls,
        };
        if (!next.issue) return done;

        const kept = old.places.filter((p) => !done.places.some((one) => one.id === p.id));
        return {
          ...done,
          places: [...done.places, ...kept],
          ...self.problem(old, "Couldn’t list linked servers", next.issue),
        };
      },
      // npm answers are shared. Retrying one must not touch every daemon again
      // or move a successful release timestamp forward.
      refreshedPackages: (place: UpdatePlace, versions: Releases) => {
        if (place.issue?.stage === "server") return place;
        const items = place.items.map((item) => {
          if (item.issue?.stage !== "registry" || !probe.slow(item)) return item;
          const { name, installed, running } = item;
          const release = name === "Paseo client" ? versions.client : versions.server;
          return self.paseo({ name, installed, running }, release, item);
        });
        return { ...place, items };
      },
      retryVersions: async (versions: Releases) => {
        if (probe.slow(versions.server)) versions.server = await probe.latest("server");
        if (probe.slow(versions.client)) versions.client = await probe.latest("client");
      },
      retryPlace: async (
        target: Target,
        versions: Releases,
        first: UpdatePlace | undefined,
        old: UpdateBook,
      ) => {
        const before = first ?? old.places.find((one) => one.id === target.id);
        return self.place(target, versions, () => {}, before, !!first && !first.error);
      },
      retry: async (
        directory: { targets: Target[]; issue?: UpdateIssue | undefined },
        versions: Releases,
        places: UpdatePlace[],
        old: UpdateBook,
      ) => {
        const due = (p: UpdatePlace) =>
          probe.slow(p) ||
          (!p.error && p.items.some((i) => probe.slow(i) && i.issue?.stage !== "registry"));
        const delayed = [directory, versions.client, versions.server].some(probe.slow);
        if (!delayed && !places.some(due)) return { places, issue: directory.issue };
        await clock.sleep(retryAfter, closing);
        const list = probe.slow(directory) ? await self.targets() : directory;
        await self.retryVersions(versions);

        const retried: UpdatePlace[] = [];
        for (const target of list.targets) {
          const first = places.find((one) => one.id === target.id);
          if (first && !due(first)) {
            retried.push(self.refreshedPackages(first, versions));
            continue;
          }

          retried.push(await self.retryPlace(target, versions, first, old));
        }
        return { places: retried, issue: list.issue };
      },
    };
    return self;
  },
});
