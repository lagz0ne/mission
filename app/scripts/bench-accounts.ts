// The accounts bench: how long the server takes to give the Accounts list, step by step, with fakes only (no daemon, no
// account, no token). Home answers fast; one linked server takes as long as asked for each call, or never answers.
// Per run and link, on an app server that has just started: "ever", the first look with no list kept, then "kept", a look
// after a restart, with the list of the look before in its file. Of each: the first rows, this server's own fresh rows,
// and the whole read. Of the first look also each step: the list of servers, each server's profiles (its models,
// settings and agents), its usage reports, then what comes after the last server: probes, checks, GitHub, the rest.
//   bun scripts/bench-accounts.ts [--runs 7] [--links 50,1000,3000,silent] [--home 20] [--usage 700] [--out x.json]
// home: ms for each call here; usage: ms for one usage report here (Paseo asks the provider: 0.7 s is usual).
// Numbers on a shared box are rough (benchctl exec).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { fakeLink } from "@repo/app/tests/browser/paseo-side";
import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { channel, createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { missionPage } from "@/board/page.server";
import type { LoginsFrame } from "@/paseo/account-contract";
import { accountFollow } from "@/paseo/account-live.server";
import { probesFile, probesRead } from "@/paseo/account-probes.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import { githubLogins } from "@/paseo/one-identity.server";
import { accountChecks } from "@/paseo/profiles.server";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const options = {
  runs: Number(flag("runs", "7")),
  links: flag("links", "50,1000,3000,silent").split(","),
  home: Number(flag("home", "20")),
  usage: Number(flag("usage", "700")),
  out: resolve(flag("out", "accounts-bench.json")),
};

const median = (all: readonly number[]) => {
  const sorted = all.toSorted((a, b) => a - b);
  return Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0);
};

const at = new Date().toISOString();

const report = (id: string, used: number) => ({
  id: "claude:" + id,
  account: { label: id + "@example.test" },
  fetchedAt: at,
  sourceId: "claude",
  sourceLabel: "Claude",
  report: { status: "available", windows: [{ id: "five_hour", label: "Session", usedPct: used }] },
});

/** What each server answers: four Claude profiles, each with an agent, and one with none (its room: the whole list). */
const answers = (server: string, args: readonly unknown[]): Record<string, unknown> => {
  const ids = ["claude", "work", "spare", "team", "idle"];
  const asked: unknown = Object(args[0]).agentId;
  const reports = ids.map((id, i) => report(server + "-" + id, 10 + i * 15));
  return {
    getLastServerInfoMessage: { serverId: server },
    getProvidersSnapshot: {
      entries: ids.map((provider) => ({ provider, label: provider, status: "ready", models: [] })),
    },
    getDaemonConfig: {
      config: {
        providers: Object.fromEntries(
          ids.slice(1).map((id) => [
            id,
            { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/none/" + id } },
          ]),
        ),
      },
    },
    fetchAgents: {
      entries: ids.slice(0, 4).map((provider) => ({ agent: { id: provider + "-1", provider } })),
      pageInfo: { nextCursor: null },
    },
    listUsageReports: {
      requestId: "r",
      reports: asked === undefined ? reports : reports.filter((_, i) => ids[i] + "-1" === asked),
    },
  };
};

const PROFILES = ["getProvidersSnapshot", "getDaemonConfig", "fetchAgents"];

type Call = { server: string; method: string; from: number; to: number };

/** How long a server takes for a call, `link` ms away; the client has a server's info already: it asks nobody. */
const waitOf = (method: string, link: number) => {
  if (method === "getLastServerInfoMessage") return 0;
  return method === "listUsageReports" ? link + options.usage : link;
};

/** One look at the list, with the far server's calls at `far`; from an app server that has just started on `root`. */
async function look(root: string, far: string) {
  const calls: Call[] = [];
  const hung = new Set<() => void>();

  const call = async (method: string, args: readonly unknown[] = [], server?: string) => {
    const one = { server: server ?? "home", method, from: performance.now(), to: 0 };
    calls.push(one);

    const own = one.server === "home";
    if (!own && far === "silent") return new Promise((done) => hung.add(() => done(null)));
    await Bun.sleep(waitOf(method, own ? options.home : Number(far)));

    one.to = performance.now();
    if (method === "listHosts") {
      const host = { serverId: "far", label: "Far", status: "online", enabled: true };
      return { self: { serverId: "home", label: "Home" }, hosts: [host] };
    }
    return answers(one.server, args)[method];
  };

  const env = { APP_ONE_PLACE: "1", APP_STATE_DIR: root, HOME: root };
  const scope = await createScope({
    capsules: [
      paseoServer({ url: "ws://bench/ws", env }),
      missionPage({
        env: { HOME: root, MISSION_CONFIG: join(root, "config.json") },
        ledgers: join(root, "ledgers"),
        host: hostOf({ backend: disk }),
      }),
    ],
    presets: [preset(link, async () => fakeLink([], false, { call }).link)],
  }).ready;

  const start = performance.now();
  const frames: { ms: number; frame: LoginsFrame }[] = [];
  const send = (frame: LoginsFrame) => void frames.push({ ms: performance.now() - start, frame });
  const closed = new AbortController().signal;
  await scope.run(accountFollow, { input: {}, tags: [channel({ send, closed })] });
  const total = performance.now() - start;
  const when = (is: (frame: LoginsFrame) => boolean) => frames.find((one) => is(one.frame))?.ms ?? total;
  const places = (frame: LoginsFrame) => frame.book.logins.flatMap((one) => one.places);

  // from a step's first call to its last answer; a call that never came back counts until the book came
  const span = (server: string, methods: readonly string[]) => {
    const own = calls.filter((one) => one.server === server && methods.includes(one.method));
    if (!own.length) return 0;
    const ends = own.map((one) => one.to || start + total);
    return Math.max(...ends) - Math.min(...own.map((one) => one.from));
  };
  const last = Math.max(...calls.map((one) => one.to || 0));

  const timed = async (work: () => Promise<unknown>) => {
    const from = performance.now();
    await work();
    return performance.now() - from;
  };
  const steps = {
    firstRows: when((frame) => frame.book.logins.length > 0),
    homeRows: when((frame) => places(frame).some((one) => one.server === "home" && !one.old)),
    total,
    hosts: span("home", ["listHosts"]),
    homeProfiles: span("home", PROFILES),
    homeReports: span("home", ["listUsageReports"]),
    farProfiles: span("far", PROFILES),
    farReports: span("far", ["listUsageReports"]),
    // from the last answer that came to the book: the files, the merge, and the wait for a silent server
    after: start + total - last,
    probes: await timed(() => scope.run(probesRead, { input: scope.run(probesFile) })),
    checks: await timed(() => scope.run(accountChecks)),
    github: await timed(() => scope.run(githubLogins)),
  };

  for (const release of hung) release();
  await scope.close();
  return { steps, rows: frames.at(-1)?.frame.book.logins.length ?? 0 };
}

/** The first look ever, then one after a restart with the list kept; the far server answers as asked in both. */
async function once(far: string) {
  const root = mkdtempSync(join(tmpdir(), "bench-accounts-"));
  writeFileSync(join(root, "config.json"), JSON.stringify({ rotation: { accounts: ["claude"] } }));

  const ever = await look(root, far);
  // a server that is silent now has said its rows before
  if (far === "silent") await look(root, "50");
  const kept = await look(root, far);

  rmSync(root, { recursive: true, force: true });
  return { ever, kept };
}

const results = [];

for (const far of options.links) {
  const runs: Awaited<ReturnType<typeof once>>[] = [];
  for (let run = 0; run < options.runs; run++) runs.push(await once(far));
  const first = runs[0];
  if (!first) continue;

  const middle = (way: "ever" | "kept", names: readonly string[]) =>
    Object.fromEntries(
      names.map((name) => [
        name,
        median(
          runs.map((run) => Object.entries(run[way].steps).find(([key]) => key === name)?.[1] ?? 0),
        ),
      ]),
    );
  results.push({
    far,
    ever: { rows: first.ever.rows, ...middle("ever", Object.keys(first.ever.steps)) },
    kept: { rows: first.kept.rows, ...middle("kept", ["firstRows", "homeRows", "total"]) },
  });
  console.log(JSON.stringify(results.at(-1)));
}

writeFileSync(options.out, JSON.stringify({ options, results }, null, 2) + "\n");
process.exit(0);
