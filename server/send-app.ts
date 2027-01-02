// mission_send of the plugin runs the send of the app (src/mission cmdSend), as the bin does: the sender mark, --fyi
// and --now and the mediator's shadow lines are in one place (codex review 12-17). So do start, new and reporter (tool-start):
// they get the leads on other hosts from their tokens file, with no link to a host. Most other tools run the core.
import { join } from "node:path";

import { createScope, resource, type Resource, tag } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { hostOf } from "mission-core/deps.ts";
import { PaseoFail } from "mission-core/fail.ts";
import { mission } from "mission-core/index.ts";
import type { Config, Host, PaseoLink, PaseoPort } from "mission-core/types.ts";

import type { Deps, Result } from "./core/cli.ts";
import { disk } from "./disk.ts";
import { activeRoster, leadInfo, leadTokensFile, tokenStore } from "./lead-tokens.ts";

/** The commands that make a lead. */
const STARTS = ["start", "new", "reporter"];
/** The leads of a mission on other hosts, from their tokens file: with these a start refuses a second one. No link to a host is needed. */
function farWords(ledgerDir: string): Pick<Host, "farLeadOf" | "parkedOf" | "heldOf"> {
  const store = () => tokenStore(leadTokensFile(ledgerDir));
  return {
    farLeadOf: (k) => { const l = store().has((x) => x.mission === k); return l ? leadInfo(l) : null; },
    parkedOf: (k) => store().parked((x) => x.mission === k).map(leadInfo),
    heldOf: (k) => store().held((x) => x.mission === k).map(leadInfo),
  };
}

/** Each call to Paseo that fails comes out as the app's PaseoFail: the app says it as "Error: ...", as the core does. */
function failing(p: PaseoPort): PaseoPort {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    out[k] = typeof v !== "function" ? v : async (...a: unknown[]) => { try { return await (v as (...x: unknown[]) => Promise<unknown>).apply(p, a); } catch (e) { throw new PaseoFail(e); } };
  }
  return out as unknown as PaseoPort;
}

/** The way to Paseo the app takes: a resource built with its config, as hostOf (src/mission/deps.ts). */
const opener = tag<Resource.Handle<PaseoLink>>({ label: "plugin.paseoOpener" });
export const linkOf = resource({ label: "plugin.paseoLink", config: { o: opener.required }, depends: (c) => ({ o: c.o }), factory: ({ o }) => o });

/** One command of the app (send), with the plugin's config, Paseo and caller; its output and code as runCli gives them. */
/** tool: false for the command line (bin/run.ts), which runs it as the bin does: as its caller, at its terminal or not;
 *  sender: MISSION_FAR_SENDER, a sender-only process on another host (as cmds/mission.ts gives it). */
export async function runOnApp(argv: string[], deps: Deps, o: { tool: boolean; sender?: string; oneMachine?: boolean; doer?: { mission: string; host: string; name: string; guard(): void; refresh(): Promise<void> } } = { tool: true }): Promise<Result> {
  const said = { out: "", err: "" }, starts = STARTS.includes(argv[0] ?? ""), far = farWords(deps.cfg.ledgerDir);
  const host = resource({ label: "plugin.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk,
    ...(o.doer ? {
      refreshDoer: o.doer.refresh,
      append(path: string, text: string) { o.doer!.guard(); disk.append(path, text); },
      check: async () => { throw new Error("a remote doer cannot execute checks at home"); },
    } : {}),
    // a doer's start reads it again under the lock: the mission can move to another host after the core's look. send and inbox say
    // by it how a held note reaches the lead
    ...(starts ? far : {}),
    ...(["doer", "send", "inbox"].includes(argv[0] ?? "") ? { farLeadOf: far.farLeadOf } : {}),
    ...(deps.controllerVersion ? { controllerVersion: deps.controllerVersion } : {}),
    out: (t) => { said.out += t; deps.onOut?.(t); },
    say: (l) => { said.out += `${l}\n`; deps.onOut?.(`${l}\n`); },
    err: (t) => { said.err += t; deps.onErr?.(t); } }) });
  const link = resource({ label: "plugin.paseo", factory: (): PaseoLink => {
    let opened: Promise<PaseoPort> | null = null;
    // a lead that a retire left behind is not counted by a start, as the core's roster does
    return { open: () => (opened ??= deps.paseo().then((p) => failing((starts ? activeRoster(deps.cfg.ledgerDir, p) : p) as unknown as PaseoPort), (e: unknown) => { throw new PaseoFail(e); })) };
  } });
  // the core's config has no cacheDir: the bin's default (cmds/mission.ts)
  const cfg = { cacheDir: join(process.env.XDG_CACHE_HOME || join(deps.cfg.home, ".cache"), "mission"), ...deps.cfg } as unknown as Config;
  const app = mission({ cfg, host: hostOf({ backend: host }), paseo: linkOf({ o: link }) });
  const live = await createScope({ clock: deps.now ? makeTestClock({ now: deps.now() }) : undefined, capsules: [app] }).ready;
  try {
    // tool: the mission tool, whose agent id the daemon gives: steer and gate may run (roles-build.3)
    const code = await live.run(app.main, { input: { argv, ...(o.doer ? { remote: o.doer, farDoer: true } : {}), ...(deps.keysOnly ? { keysOnly: true } : {}), agentId: deps.agentId ?? "", taskActor: deps.taskActor ?? "", cwd: deps.cwd ?? process.env.PWD ?? process.cwd(), ...(o.tool ? { tool: true } : {}), ...(o.sender ? { sender: o.sender } : {}), ...(deps.tty !== undefined ? { tty: deps.tty } : {}), ...(deps.boxed ? { boxed: deps.boxed } : {}), ...(o.oneMachine ? { oneMachine: true } : {}) } });
    return { stdout: said.out, stderr: said.err, code };
  } finally { await live.close(); }
}
