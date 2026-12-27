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
  daemonServer: z.catch(z.string(), ""),
  paseoHome: z.catch(z.string(), ""),
  /** Where profiles keep their folders (profiles.server.ts); "" for the system's own place. */
  profilesHome: z.catch(z.string(), ""),
});

/** The pid file a running daemon writes in its home: its process and where it listens. */
// ownerEndpoint: Paseo 0.22's owner socket (Unix, private), where the daemon lets its owner in with no password
const pidFile = z.object({
  pid: z.catch(z.number(), 0),
  listen: z.string(),
  ownerEndpoint: z.optional(z.catch(z.string(), "")),
});

/** Node's path helpers, in the host's own spelling. */
export const pathModule = resource({
  label: "module:node:path",
  factory: async () => {
    const { resolve, relative, isAbsolute, sep, dirname, basename } = await import("node:path");
    return { resolve, relative, isAbsolute, sep, dirname, basename };
  },
});

/** The disk, loaded when the server first reads a file: a page that imports the server's side (a browser test) has none. */
export const fsModule = resource({
  label: "module:node:fs/promises",
  factory: async () => {
    const { readFile, mkdir, chmod, writeFile, rename, rm, realpath, stat, lstat, readlink } =
      await import("node:fs/promises");
    return {
      readFile,
      mkdir,
      chmod,
      writeFile,
      rename,
      rm,
      realpath,
      readlink,
      stat,
      lstat,
    };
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

/** A file of the app's own state by its name: in APP_STATE_DIR, else the user's data folder's mission/; "" with no home. */
export const stateFile = operation({
  label: "paseo.own.state.file",
  depends: { env: daemonEnv },
  run: ({ env }, { input: name }: { input: string }) => {
    if (env.APP_STATE_DIR) return `${env.APP_STATE_DIR}/${name}`;
    const data = env.XDG_DATA_HOME || (env.HOME ? `${env.HOME}/.local/share` : "");
    return data ? `${data}/mission/${name}` : "";
  },
});

/** Replaces such a file whole (0600, in a 0700 folder). It fails quietly: what the file holds, the app can find again. */
export const stateWrite = operation({
  label: "paseo.own.state.write",
  depends: { fs: fsModule, stateFile },
  run: async (
    { fs, stateFile },
    { input, random }: { input: { name: string; text: string }; random: { uuid: () => string } },
  ) => {
    const path = stateFile.run({ input: input.name });
    if (!path) return;

    const temp = path + "." + random.uuid() + ".tmp";
    try {
      await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true, mode: 0o700 });
      await fs.writeFile(temp, input.text, { mode: 0o600 });
      await fs.rename(temp, path);
    } catch {
      await fs.rm(temp, { force: true }).catch(() => undefined);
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
      : { daemon: "", daemonServer: "", daemonHome: "", paseoHome: "", profilesHome: "" };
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
      listen: pid.success ? pid.data.ownerEndpoint || pid.data.listen : `unix://${dir}/paseo.sock`,
      // the token only where no owner socket is: a daemon before Paseo 0.22
      credential: pid.success && pid.data.ownerEndpoint ? "" : `${dir}/local-credential`,
    };
  },
});

/** The process table, loaded at first use: a page that imports the server's side (a browser test) has none. */
export const processModule = resource({
  label: "module:node:process",
  factory: async () => {
    const { default: process } = await import("node:process");
    return { process };
  },
});

/** The disk's calls that answer at once, loaded at first use: a path's presence, and what a change of the config file takes. */
export const fsSyncModule = resource({
  label: "module:node:fs",
  factory: async () => {
    const {
      chmodSync,
      existsSync,
      mkdirSync,
      readlinkSync,
      renameSync,
      rmSync,
      statSync,
      writeFileSync,
    } = await import("node:fs");
    return {
      chmodSync,
      existsSync,
      mkdirSync,
      readlinkSync,
      renameSync,
      rmSync,
      statSync,
      writeFileSync,
    };
  },
});

/**
 * Does a daemon run, as embed's `running()` (server/daemon-port.ts) tells: its pid names a process that is there, and
 * when it listens on a Unix socket, that socket file is there too (a dead daemon's pid may be another process's now).
 */
export const aliveAt = operation({
  label: "paseo.own.alive",
  depends: { proc: processModule, fs: fsSyncModule },
  run: async ({ proc, fs }, { input }: { input: { pid: number; listen: string } }) => {
    const unix = input.listen.startsWith("unix://") ? input.listen.slice("unix://".length) : "";
    if (!(input.pid > 0) || (unix !== "" && !fs.existsSync(unix))) return false;
    try {
      return proc.process.kill(input.pid, 0);
    } catch {
      return false;
    }
  },
});

/** The live home and Mission's daemon's home, as embed's `daemonHomes` reads them, and whether the home is the own one. */
export const homesOf = operation({
  label: "paseo.own.homes",
  depends: { env: daemonEnv, configWords, ownHome },
  run: async ({ env, configWords, ownHome }) => {
    const said = await configWords.run();
    const tilde = (path: string) => path.replace(/^~(?=\/|$)/, env.HOME ?? "").replace(/\/+$/, "");
    return {
      live: tilde(env.PASEO_HOME || said.paseoHome || "~/.paseo"),
      own: tilde(ownHome.run({ input: said.daemonHome })),
      homeIsOwn: (env.MISSION_DAEMON || said.daemon) === "own",
    };
  },
});

/**
 * The home of the daemon beside the home one, as embed's `otherHomeOf`: PASEO_URL's (PASEO_HOME, else the config's
 * paseoHome, else ~/.paseo) when the home is Mission's own, Mission's own when the home is PASEO_URL's. "" for none:
 * PASEO_HOST names one daemon, or the two homes are one folder.
 */
export const besideHome = operation({
  label: "paseo.own.besideHome",
  depends: { env: daemonEnv, homesOf },
  run: async ({ env, homesOf }) => {
    const { live, own, homeIsOwn } = await homesOf.run();
    const none = Boolean(env.PASEO_HOST) || live === own;
    return { dir: none ? "" : homeIsOwn ? live : own, homeIsOwn };
  },
});

/**
 * The daemon beside the home one, while both run: its home (besideHome) has a pid file of a daemon that runs (aliveAt).
 * Mission's own when the home is PASEO_URL's; PASEO_URL's when the home is Mission's own, listen "" says: at the url.
 * Null: none runs beside it.
 */
export const otherAt = operation({
  label: "paseo.own.other",
  depends: { besideHome, textOf, jsonOf, aliveAt },
  run: async ({ besideHome, textOf, jsonOf, aliveAt }) => {
    const { dir, homeIsOwn } = await besideHome.run();
    if (dir === "") return null;
    const pid = pidFile.safeParse(
      jsonOf.run({ input: await textOf.run({ input: `${dir}/paseo.pid` }) }),
    );
    if (!pid.success || !(await aliveAt.run({ input: pid.data }))) return null;

    return homeIsOwn
      ? { listen: "", credential: "" }
      : pid.data.ownerEndpoint
        ? { listen: pid.data.ownerEndpoint, credential: "" }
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
