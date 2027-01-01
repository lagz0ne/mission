import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { vi } from "vite-plus/test";

// Which account `mission new` starts a lead on: the command itself, in a scope of its own, on a made-up daemon that
// answers what the app's fake one answers. Its own port reads those answers, so a new fact of the command counts here
// with no change of this file (tests/config-shape.test.ts holds the page to it).

/** The command's own copy of its modules: the app's server holds some of the same ones in a capsule of its own. */
async function loaded() {
  vi.resetModules();
  return {
    ...(await import("@repo/cmds/link.ts")),
    ...(await import("@repo/server/core/config.ts")),
    ...(await import("@repo/server/daemon-port.ts")),
    ...(await import("@repo/server/disk.ts")),
    ...(await import("@repo/src/mission/deps.ts")),
    ...(await import("@repo/src/mission/index.ts")),
    ...(await import("@repo/test/fake-paseo.ts")),
  };
}

/** Runs `mission new app/<slug>` on a config, and gives the account its lead started on. */
export async function commandPick({ home, config, state, call }) {
  const { disk, fakePort, hostOf, loadConfig, mission, paseoLink, portOn } = await loaded();
  const paseoState = join(home, "paseo.json");
  writeFileSync(
    paseoState,
    JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }),
  );
  mkdirSync(join(home, "dev/app"), { recursive: true });

  const said = { err: "" };
  const host = resource({
    label: "test.pick.host",
    depends: { disk },
    factory: ({ disk }) => ({
      ...disk,
      out: () => undefined,
      say: () => undefined,
      err: (text) => void (said.err += text),
    }),
  });
  // the daemon's words through the command's own port; the changes go to the made-up state
  const asks = [
    "listProviderUsage",
    "getProvidersSnapshot",
    "getDaemonConfig",
    "fetchAgents",
    "fetchAgent",
    "listAgentQueue",
    "listUsageReports",
    "listProviderModels",
  ];
  const client = Object.fromEntries(asks.map((name) => [name, (...args) => call(name, args)]));
  const read = portOn(client, true);
  const made = fakePort(paseoState, Date.now());
  const port = {
    ...made,
    usage: read.usage,
    providers: read.providers,
    providerBases: read.providerBases,
    rotationProfiles: read.rotationProfiles,
    providerModels: read.providerModels,
    agents: async (view) => [...(await made.agents(view)), ...(await read.agents(view))],
  };
  const paseo = resource({
    label: "test.pick.paseo",
    factory: () => ({ open: async () => ({ port, close: async () => undefined }) }),
  });
  const app = mission({
    cfg: {
      ...loadConfig({ HOME: home, MISSION_CONFIG: config }),
      cacheDir: join(home, "cache"),
    },
    host: hostOf({ backend: host }),
    paseo: paseoLink({ opener: paseo }),
  });

  // the command reads the token probes where its env names them
  const before = process.env.APP_STATE_DIR;
  process.env.APP_STATE_DIR = state;
  try {
    const live = await createScope({
      capsules: [exits({ file: process.env.TINKER_EXITS }), app],
    }).ready;
    const code = await live.run(app.main, {
      input: { argv: ["new", "app/pick", "a goal"], agentId: "", taskActor: "", cwd: home },
    });
    await live.close();

    const { calls } = JSON.parse(readFileSync(paseoState, "utf8"));
    const run = calls.find((one) => one.op === "run");
    if (code !== 0 || !run) throw new Error(`mission new: ${code} ${said.err}`);
    return run.provider.split("/")[0];
  } finally {
    if (before === undefined) delete process.env.APP_STATE_DIR;
    else process.env.APP_STATE_DIR = before;
  }
}
