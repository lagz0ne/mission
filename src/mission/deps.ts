// What the cmd gives the mission tools (the config, the host, the way to Paseo), and who calls.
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
export interface Caller { agentId: string; taskActor: string; cwd: string; remote?: { mission: string; host: string; name: string; checkout?: RemoteCheckout }; sender?: string }
/** The ids of a note's lines (mission send, mediator shadow and on): random; a golden test presets them, so its ledgers
 *  are the same each run (test/tinker/run-app.ts). */
export const ids = resource({ label: "mission.ids", factory: () => ({ next: (): string => crypto.randomUUID() }) });

export const caller = data<Caller>({ label: "mission.caller", initial: { agentId: "", taskActor: "", cwd: "/" } });
