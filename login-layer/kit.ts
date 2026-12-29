// Private, standalone operator commands. Nothing here changes a Mission or Paseo config.
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  CertificateError,
  certificates,
  clearBlock,
  end,
  expire,
  issue,
  LAYER,
  loginsOf,
  privateDir,
  PROXY,
  save,
  setRoute,
  setup,
  start,
  valid,
} from "./layer.ts";

const binHash = "d0a29b1f0d11833b98b368a20cba7a3c540c7f6c6741e15e368e862d452c8572";
const read = (f: string) => readFileSync(f, "utf8");
const file = (d: string, sub: string, id: string) => join(d, sub, valid(id) + ".json");
const proxy = (d: string) => {
  const bin = join(d, "cli-proxy-api");
  if (createHash("sha256").update(readFileSync(bin)).digest("hex") !== binHash)
    throw Error("Expected CLIProxyAPI 8.1.40 linux amd64.");
  return bin;
};
export function settings(d: string, folder = join(d, "auth")) {
  loginsOf(d);
  return {
    "config-version": 8,
    // This also turns off error request captures. request-log=false alone leaves them enabled.
    server: {
      host: "127.0.0.1",
      port: PROXY,
      tls: { enable: true, cert: join(d, "proxy.pem"), key: join(d, "proxy.key") },
      "commercial-mode": true,
      discovery: { enabled: false },
      "kv-store": { disabled: true },
    },
    management: {
      "allow-remote": false,
      "secret-key": read(join(d, "management")),
      "disable-control-panel": true,
      "disable-auto-update-panel": true,
    },
    access: { "api-keys": [read(join(d, "internal"))] },
    routing: {
      "force-model-prefix": true,
      "session-affinity": false,
      retry: { "request-retry": 0, "max-retry-credentials": 1, "max-retry-interval": 0 },
    },
    requests: {
      "passthrough-headers": true,
      streaming: { "bootstrap-retries": 0, "keepalive-seconds": 15, "send-keepalive-before-ft": false },
    },
    upstream: { codex: { "disable-codex-cloaking": true }, claude: { "disable-claude-cloak-mode": true } },
    multimedia: { "disable-image-generation": true },
    oauth: { "auth-dir": folder },
    observability: { logs: { "logging-to-file": false, "request-log": false }, usage: { "usage-statistics-enabled": true } },
    plugins: { enabled: false },
  };
}
function record(path: string) {
  const data = JSON.parse(read(path));
  if (data?.type !== "codex") throw Error("Codex only. Claude logins are refused.");
  if (![data.access_token, data.refresh_token].every((t) => typeof t === "string" && t.trim()))
    throw Error("Incomplete Codex login.");
  return data;
}
export function validateAuth(d: string) {
  const names = loginsOf(d);
  for (const name of readdirSync(join(d, "auth"))) {
    if (!/\.json$/i.test(name)) continue;
    const path = join(d, "auth", name),
      data = record(path);
    if (!names.has(data.prefix) || name !== data.prefix + ".json") throw Error("A login is missing its unique prefix.");
    chmodSync(path, 0o600);
  }
}
export function activate(d: string, login: string) {
  if (!loginsOf(d).has(login)) throw Error("Unknown Codex login.");
  const from = file(d, "stage", login),
    to = file(d, "auth", login);
  if (existsSync(to)) throw Error("Login already active.");
  const data = record(from);
  save(from, JSON.stringify({ ...data, prefix: login, websockets: false }));
  renameSync(from, to);
}
const clean = (home: string) => ({ HOME: home, PATH: "/usr/bin:/bin", LANG: "C.UTF-8" });
export async function signIn(d: string, login: string, binary = proxy(d), show: (line: string) => void = console.log) {
  const staged = file(d, "stage", login);
  if (!loginsOf(d).has(login) || existsSync(staged) || existsSync(file(d, "auth", login)))
    throw Error("Choose an unused configured login.");
  const work = mkdtempSync(join(d, "stage", "attempt-")),
    folder = join(work, "auth");
  privateDir(folder);
  const config = join(work, "config.yaml");
  save(config, JSON.stringify(settings(d, folder)));
  const log = openSync(join(work, "diagnostic.log"), "wx", 0o600);
  let ok = false;
  try {
    const child = spawn(binary, ["-config", config, "-local-model", "-codex-device-login", "-no-browser"], {
      env: clean(work),
      cwd: work,
      stdio: ["ignore", "pipe", log],
    });
    const exit = new Promise<void>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", () => resolve());
    });
    for await (const line of createInterface({ input: child.stdout! })) {
      if (
        line === "Codex device URL: https://auth.openai.com/codex/device" ||
        /^Codex device code: [A-Za-z0-9-]{4,32}$/.test(line)
      )
        show(line);
      else writeSync(log, line + "\n");
    }
    await exit;
    const files = readdirSync(folder).filter((n) => n.endsWith(".json"));
    if (files.length === 1) {
      const path = join(folder, files[0]!);
      record(path);
      chmodSync(path, 0o600);
      renameSync(path, staged);
      ok = true;
    }
  } catch {
    writeSync(log, "Could not verify a saved Codex login.\n");
  } finally {
    closeSync(log);
    rmSync(config, { force: true });
    show(ok ? "signed in" : "not signed in");
  }
  return ok;
}
export const profile = () => `model_provider = "mission_layer"
check_for_update_on_startup = false
[model_providers.mission_layer]
name = "Mission layer"
base_url = "https://127.0.0.1:${LAYER}/v1"
env_key = "MISSION_ROUTE_KEY"
wire_api = "responses"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = 1800000
[shell_environment_policy]
exclude = ["MISSION_ROUTE_KEY", "CODEX_CA_CERTIFICATE"]
`;
async function childProcess(binary: string, args: string[], env: Record<string, string>, cwd: string, quiet = false) {
  const io = quiet ? "ignore" : "inherit";
  const child = Bun.spawn([binary, ...args], { env, cwd, stdin: io, stdout: io, stderr: io });
  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const)
    process.once(sig, () => {
      stopping = true;
      child.kill(sig);
    });
  const status = await child.exited;
  return stopping ? null : status;
}
// What git, the mission command and Paseo's own tools need. No token, key or login of the daemon goes on.
const kept = [
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "PASEO_HOME",
  "PASEO_AGENT_ID",
  "PASEO_AGENT_CWD",
  "PASEO_WORKSPACE_ID",
  "PASEO_THREAD_STORAGE",
  "BB_THREAD_STORAGE",
];
async function builder(d: string, agent: string, args: string[]) {
  const home = join(d, "profiles", valid(agent)),
    codex = read(join(d, "codex.path")).trim();
  privateDir(join(d, "profiles"));
  privateDir(home);
  const env: Record<string, string> = {
    CODEX_HOME: home,
    CODEX_CA_CERTIFICATE: join(d, "layer-ca.pem"),
    PATH: [dirname(codex), dirname(process.execPath), process.env.PATH ?? "/usr/bin:/bin"].join(":"),
  };
  for (const k of kept) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  save(join(home, "config.toml"), profile());
  // A question for the version needs no key.
  const key = args.includes("app-server") ? issue(d, agent) : "";
  if (key) env.MISSION_ROUTE_KEY = key;
  try {
    process.exitCode = (await childProcess(codex, args, env, process.cwd())) ?? 0;
  } finally {
    if (key) expire(d, key);
  }
}

async function main() {
  process.umask(0o077);
  const d = import.meta.dir;
  const [task, id = "", ...args] = process.argv.slice(2);
  switch (task) {
    case "init":
      setup(
        d,
        [id, ...args].map((name) => ({ name, provider: "codex" })),
      );
      break;
    case "sign-in":
      if (!(await signIn(d, id))) process.exitCode = 1;
      break;
    case "activate":
      activate(d, id);
      break;
    case "route": {
      const [project, mission, role, login, ...models] = args;
      if (!project || !mission || !role || !login) throw Error("Expected agent, project, mission, role, login and models.");
      setRoute(d, id, { project, mission, role, login: login === "-" ? "" : login, models });
      break;
    }
    case "end":
      end(d, id);
      break;
    case "clear":
      clearBlock(d, id);
      break;
    case "entry": {
      const agent = valid(id);
      console.log(
        JSON.stringify(
          {
            ["layer-" + agent]: {
              enabled: true,
              extends: "codex",
              label: "Mission builder " + agent,
              command: [join(d, "control"), "builder", agent],
              env: { CODEX_HOME: join(d, "profiles", agent) },
            },
          },
          null,
          2,
        ),
      );
      break;
    }
    case "builder":
      await builder(d, id, args);
      break;
    case "serve":
      try {
        loginsOf(d);
      } catch {
        console.error("Invalid login list. Expected distinct Codex prefixes. Claude is refused.");
        process.exitCode = 78;
        break;
      }
      start(d);
      break;
    case "proxy": {
      let failure = "Missing or wrong CLIProxyAPI binary. Expected 8.1.40 linux amd64.";
      const path = join(d, "config.yaml");
      let bin;
      try {
        bin = proxy(d);
        failure =
          "Invalid login configuration. Only complete Codex records with distinct prefixes are allowed. Claude is refused.";
        validateAuth(d);
        failure = "Cannot write the private proxy configuration.";
        save(path, JSON.stringify(settings(d)));
      } catch {
        console.error(failure);
        process.exitCode = 78;
        break;
      }
      certificates(d, "proxy");
      // Even a failed bind can exit zero. Never forward the proxy's account diagnostics.
      try {
        if ((await childProcess(bin, ["-local-model", "-config", path], clean(d), d, true)) === null) break;
        console.error("Proxy exited. Check port 18317 and the kit certificates.");
      } catch {
        console.error("Cannot start the proxy process.");
      }
      process.exitCode = 1;
      break;
    }
    default:
      throw Error("Unknown layer operation.");
  }
}
if (import.meta.main)
  main().catch((e) => {
    if (e instanceof CertificateError) {
      console.error(e.message);
      process.exitCode = 78;
      return;
    }
    console.error(
      e instanceof Error && !e.message.includes("\n") && !e.message.includes("{") && e.name === "Error"
        ? e.message
        : "Layer operation failed.",
    );
    process.exitCode = 1;
  });
