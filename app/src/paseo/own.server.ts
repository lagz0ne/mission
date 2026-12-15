import { operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

// Which Paseo daemon the server links to. Mission's own (`mission daemon`, cmds/daemon.ts of the repo) when the config
// file says "daemon": "own" (or MISSION_DAEMON=own), read as the command line reads it (cmds/mission.ts); else the
// daemon at PASEO_URL, as before. So a machine changes only when its config says so. While both run (the trial,
// mission/embed's b-both-app), the other one is linked too, when its pid file is there: the server shows both.

/** The env the server runs with: the config file's place (MISSION_CONFIG, XDG_CONFIG_HOME, HOME) and the daemon's words. */
export const daemonEnv = tag<Record<string, string | undefined>>({
  label: "paseo.own.env",
  default: {},
});

/** The config file's words for the daemon; any other shape counts as none. */
const words = z.object({
  daemon: z.catch(z.string(), ""),
  daemonHome: z.catch(z.string(), ""),
  paseoHome: z.catch(z.string(), ""),
  /** Where profiles keep their folders (profiles.server.ts); "" for the system's own place. */
  profilesHome: z.catch(z.string(), ""),
});

/** The pid file a running daemon writes in its home: where it listens. */
const pidFile = z.object({ listen: z.string() });

/** The disk, loaded when the server first reads a file: a page that imports the server's side (a browser test) has none. */
export const fsModule = resource({
  label: "module:node:fs/promises",
  factory: async () => {
    const { readFile, mkdir, chmod, writeFile } = await import("node:fs/promises");
    return { readFile, mkdir, chmod, writeFile };
  },
});

/** A file's text; "" when it cannot be read. */
export const textOf = operation({
  label: "paseo.own.text",
  depends: { fs: fsModule },
  run: async ({ fs }, { input }: { input: string }) => {
    try {
      return await fs.readFile(input, "utf8");
    } catch {
      return "";
    }
  },
});

/** A JSON text's value; null when it is no JSON. */
export const jsonOf = operation({
  label: "paseo.own.json",
  run: (_, { input }: { input: string }): unknown => {
    try {
      return JSON.parse(input);
    } catch {
      return null;
    }
  },
});

/** The config file's words for the daemon, where `mission` reads it (MISSION_CONFIG, else XDG_CONFIG_HOME's or HOME's). */
export const configWords = operation({
  label: "paseo.own.words",
  depends: { env: daemonEnv, textOf, jsonOf },
  run: async ({ env, textOf, jsonOf }) => {
    const file =
      env.MISSION_CONFIG ||
      `${env.XDG_CONFIG_HOME || `${env.HOME ?? ""}/.config`}/mission/config.json`;
    const read = words.safeParse(jsonOf.run({ input: await textOf.run({ input: file }) }));
    return read.success
      ? read.data
      : { daemon: "", daemonHome: "", paseoHome: "", profilesHome: "" };
  },
});

/** The home of Mission's daemon: MISSION_DAEMON_HOME, else the config's daemonHome ("~" for HOME), else XDG_DATA_HOME's. */
export const ownHome = operation({
  label: "paseo.own.home",
  depends: { env: daemonEnv },
  run: ({ env }, { input }: { input: string }) => {
    const home = env.HOME ?? "";
    const data = `${env.XDG_DATA_HOME || `${home}/.local/share`}/mission-daemon/home`;
    return (env.MISSION_DAEMON_HOME || input || data).replace(/^~(?=\/|$)/, home);
  },
});

/**
 * Mission's own daemon, when the config says so: its socket (the pid file's listen; before its first start, the socket
 * `mission daemon` puts in its home) and the file of its token. Null: the daemon at the url.
 */
export const daemonAt = operation({
  label: "paseo.own.at",
  depends: { env: daemonEnv, configWords, ownHome, textOf, jsonOf },
  run: async ({ env, configWords, ownHome, textOf, jsonOf }) => {
    const said = await configWords.run();
    if ((env.MISSION_DAEMON || said.daemon) !== "own") return null;

    const dir = ownHome.run({ input: said.daemonHome });
    const pid = pidFile.safeParse(
      jsonOf.run({ input: await textOf.run({ input: `${dir}/paseo.pid` }) }),
    );
    return {
      listen: pid.success ? pid.data.listen : `unix://${dir}/paseo.sock`,
      credential: `${dir}/local-credential`,
    };
  },
});

/**
 * The daemon beside the home one, while both run: its pid file is there. Mission's own when the home is PASEO_URL's;
 * PASEO_URL's (its home: PASEO_HOME, else the config's paseoHome, else ~/.paseo) when the home is Mission's own; listen ""
 * says: at the url. Null: none runs beside it.
 */
export const otherAt = operation({
  label: "paseo.own.other",
  depends: { env: daemonEnv, configWords, ownHome, textOf, jsonOf },
  run: async ({ env, configWords, ownHome, textOf, jsonOf }) => {
    const said = await configWords.run();
    const homeIsOwn = (env.MISSION_DAEMON || said.daemon) === "own";
    const dir = homeIsOwn
      ? (env.PASEO_HOME || said.paseoHome || "~/.paseo").replace(/^~(?=\/|$)/, env.HOME ?? "")
      : ownHome.run({ input: said.daemonHome });
    const pid = pidFile.safeParse(
      jsonOf.run({ input: await textOf.run({ input: `${dir}/paseo.pid` }) }),
    );
    if (!pid.success) return null;

    return homeIsOwn
      ? { listen: "", credential: "" }
      : { listen: pid.data.listen, credential: `${dir}/local-credential` };
  },
});

/** The daemon beside the home one, read once as the link opens (otherAt); null: the home one alone. */
export const otherDaemon = resource({
  label: "paseo.own.beside",
  depends: { otherAt },
  factory: async ({ otherAt }) => otherAt.run(),
});

/** Where the server's link goes, read once as it opens: Mission's own daemon, or null for the daemon at the url. */
export const ownDaemon = resource({
  label: "paseo.own.reach",
  depends: { daemonAt },
  factory: async ({ daemonAt }) => daemonAt.run(),
});
