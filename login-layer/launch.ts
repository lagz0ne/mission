// The builder's side. It runs in the builder's OS account and holds one grant for each assigned profile: the ticket, and
// where the layer is. It knows no path of the services and has no operator command.
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { childProcess, explain, locked, privateDir, save, valid } from "./common.ts";

// As in layer.ts: React Native's types would give another signal.
declare const AbortSignal: { timeout(ms: number): Request["signal"] };

type Grant = { agent: string; owner: number; port: number; ca: string; ticket: string; order: number };
const read = (f: string) => readFileSync(f, "utf8");
const grantPath = (d: string, agent: string) => join(d, "grants", valid(agent));

function checked(agent: string, text: string): Grant {
  let g;
  try {
    g = JSON.parse(text) as Grant;
    if (!Number.isInteger(g.port) || !Number.isInteger(g.owner) || !Number.isSafeInteger(g.order) || !new X509Certificate(g.ca).ca) throw Error();
  } catch {
    throw Error("Expected a grant from the operator.");
  }
  if (g.agent !== agent || typeof g.ticket !== "string" || !g.ticket.startsWith(agent + ".")) throw Error("This grant is for another profile.");
  return g;
}
function granted(d: string, agent: string) {
  if (!existsSync(grantPath(d, agent))) throw Error("No grant for " + agent + ". Ask the operator for one.");
  return checked(agent, read(grantPath(d, agent)));
}
export async function accept(d: string, agent: string, text: string) {
  const path = grantPath(d, agent),
    g = checked(agent, text);
  if (g.owner === process.getuid?.()) throw Error("The services run in this account, so a builder can read the logins. Move them to a separate OS account.");
  await locked(d, () => {
    privateDir(join(d, "grants"));
    // The operator's newest grant ended the ones before it. An older one that comes in late is dead.
    const here = existsSync(path) ? granted(d, agent) : null;
    if (here && JSON.stringify(here) === JSON.stringify(g)) return;
    if (here && here.order >= g.order) throw Error("A newer grant for " + agent + " is here already. It stays.");
    save(path, JSON.stringify(g));
  });
}

async function call(g: Grant, what: "launch" | "close" | "end" | "check", token: string) {
  try {
    return await fetch("https://127.0.0.1:" + g.port + "/builder/" + what, {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      tls: { ca: g.ca, rejectUnauthorized: true },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw Error("Cannot reach the login layer. Ask the operator to check the service and its certificate.");
  }
}
async function ask(g: Grant, what: "launch" | "check") {
  const res = await call(g, what, g.ticket);
  if (res.status === 401) throw Error("The grant for " + g.agent + " has ended. Ask the operator for a new one.");
  return res;
}
async function session(g: Grant) {
  const res = await ask(g, "launch");
  const key = res.ok ? ((await res.json()) as { key?: unknown }).key : "";
  if (typeof key !== "string" || !key.startsWith(g.agent + ".")) throw Error("The login layer gave no session.");
  return key;
}
/** What the layer says of this assignment. It starts nothing. Any answer but these words is none, so a caller that starts
 * only on "ready" is on the safe side. */
export async function check(d: string, agent: string) {
  const res = await ask(granted(d, agent), "check");
  const said = (res.ok ? await res.json().catch(() => null) : null) as Record<string, unknown> | null;
  const { project, mission, role, models, state, until } = said ?? {};
  const known = ["ready", "no-route", "blocked", "unknown"].includes(state as string) || (state === "full" && !Number.isNaN(Date.parse(String(until))));
  if (!known || [project, mission, role].some((s) => typeof s !== "string") || !Array.isArray(models)) throw Error("The login layer gave no state.");
  return { project, mission, role, models, state, until };
}
/** Gives up the ticket and ends every session it started. The operator's route stays. */
export async function end(d: string, agent: string) {
  const g = granted(d, agent),
    { status } = await call(g, "end", g.ticket);
  if (status !== 204 && status !== 401) throw Error("The login layer could not end the grant. It still works: run end again.");
  // A newer grant can have come in while the layer answered. It is not the one that ended.
  await locked(d, () => {
    if (existsSync(grantPath(d, agent)) && granted(d, agent).ticket === g.ticket) rmSync(grantPath(d, agent));
  });
}

export const profile = (port: number) => `model_provider = "mission_layer"
check_for_update_on_startup = false
[model_providers.mission_layer]
name = "Mission layer"
base_url = "https://127.0.0.1:${port}/v1"
env_key = "MISSION_ROUTE_KEY"
wire_api = "responses"
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
stream_idle_timeout_ms = 1800000
[shell_environment_policy]
exclude = ["MISSION_ROUTE_KEY", "CODEX_CA_CERTIFICATE"]
`;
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
async function run(d: string, agent: string, args: string[]) {
  const home = join(d, "profiles", valid(agent)),
    codex = read(join(d, "codex.path")).trim(),
    ca = join(home, "layer-ca.pem");
  const env: Record<string, string> = {
    CODEX_HOME: home,
    CODEX_CA_CERTIFICATE: ca,
    PATH: [dirname(codex), dirname(process.execPath), process.env.PATH ?? "/usr/bin:/bin"].join(":"),
  };
  for (const k of kept) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  privateDir(join(d, "profiles"));
  privateDir(home);
  // A question for the version needs no grant.
  const g = args.includes("app-server") ? granted(d, agent) : null;
  const key = g ? await session(g) : "";
  try {
    if (g) {
      save(ca, g.ca);
      save(join(home, "config.toml"), profile(g.port));
      env.MISSION_ROUTE_KEY = key;
    }
    process.exitCode = (await childProcess(codex, args, env, process.cwd())) ?? 0;
  } finally {
    const closed = g ? await call(g, "close", key).then((r) => r.status === 204 || r.status === 401, () => false) : true;
    if (!closed) console.error("The session of " + agent + " did not close. Its key works until this grant or the assignment ends.");
  }
}
/** The provider to merge into agents.providers in Paseo's settings. */
const entry = (d: string, agent: string) => ({
  ["layer-" + agent]: {
    enabled: true,
    extends: "codex",
    label: "Mission builder " + agent,
    command: [join(d, "launch"), "run", agent],
    env: { CODEX_HOME: join(d, "profiles", agent) },
  },
});

async function main() {
  process.umask(0o077);
  const d = import.meta.dir;
  const [task, id = "", ...args] = process.argv.slice(2);
  switch (task) {
    case "accept":
      await accept(d, valid(id), await Bun.stdin.text());
      break;
    case "entry":
      granted(d, id);
      console.log(JSON.stringify(entry(d, id), null, 2));
      break;
    case "run":
      await run(d, id, args);
      break;
    case "check":
      console.log(JSON.stringify(await check(d, valid(id))));
      break;
    case "end":
      await end(d, id);
      break;
    default:
      throw Error("Unknown launcher operation. Use accept, entry, check, run or end.");
  }
}
if (import.meta.main)
  main().catch((e) => {
    console.error(explain(e, "Launcher operation failed."));
    process.exitCode = 1;
  });
