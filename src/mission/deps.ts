// What the cmd gives the mission tools (the config, the host, the way to Paseo), and who calls.
import type { Names } from "../../shared/names.ts";
import { data, type Data, resource, type Resource, tag } from "@tinkered/core";

import type { Config, Host, PaseoLink, RemoteCheckout } from "./types.ts";

export const cfg = tag<Config>({ label: "mission.cfg" });

const hostBackend = tag<Resource.Handle<Host>>({ label: "mission.hostBackend" });
/** The host the cmd gives: mission({ host: hostOf({ backend: <a resource of the cmd> }) }). */
export const hostOf = resource({ label: "mission.hostOf", config: { backend: hostBackend.required }, depends: (c) => ({ b: c.backend }), factory: ({ b }) => b });
export const host = tag<Data.Built<Host>>({ label: "mission.host" });

/** The way to Paseo the cmd gives: a keyed read of a resource of the cmd. */
export const paseo = tag<Data.Built<PaseoLink>>({ label: "mission.paseo" });

/** Who runs the command: PASEO_AGENT_ID (or ""), TASK_ACTOR (or ""), and the folder it runs in. */
/** remote: a lead on another host, as its token at the lead MCP names it (server/lead-mcp.ts); it has no agent file here */
/** sender: the name of a sender (a plain process on a host, server/lead-mcp.ts asSender, MISSION_FAR_SENDER): no agent, not the human */
/** tty: stdin is a real terminal (cmds/mission.ts): with no agent id, only that is the human (roles.md). farDoer: the
 *  agent id is MISSION_FAR_DOER, a doer on its lead's token (x-mission-doer): a doer, not the lead. farReviewer: its host
 *  says that one is the reviewer (x-mission-role): it only narrows it to the reviewer's rules. tool: the plugin runs
 *  it for the mission tool, with the id the daemon gives (server/send-app.ts): steer and gate may run. */
export interface Caller { agentId: string; taskActor: string; cwd: string; remote?: { mission: string; host: string; name: string; checkout?: RemoteCheckout }; sender?: string; tty?: boolean; farDoer?: boolean; farReviewer?: boolean; tool?: boolean; boxed?: string;
  /** the checkout's command line: it opens the daemons of this machine and has no link to another host */
  oneMachine?: boolean }
/** The ids of a note's lines (mission send, mediator shadow and on): random; a golden test presets them, so its ledgers
 *  are the same each run (test/tinker/run-app.ts). */
export const ids = resource({ label: "mission.ids", factory: () => ({ next: (): string => crypto.randomUUID() }) });

export const caller = data<Caller>({ label: "mission.caller", initial: { agentId: "", taskActor: "", cwd: "/" } });
/** names.json as this command read and checked it once (rename): the road shows a name from it, not from a new read */
export const names = data<Names>({ label: "mission.names", initial: {} });
