import { type Operation, operation } from "@tinkered/core";

import { callerMission, liveAgentFiles, missionDoers, missionLeads, split } from "./ctx.ts";
import { caller, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { text } from "./text.ts";
import { recordOf, whoCalls } from "./who.ts";

const denied = "Only a local mission lead or doer can run Cloudflare.";
const override = /^--(?:account(?:-id)?|profile|debug|token|api-(?:key|token|headers|base-url)|base-url)(?:=|$)/;

export const cmdCloudflare = operation({
  label: "cmd.cloudflare",
  depends: { host: host.required, caller, callerMission, liveAgentFiles, recordOf, text, split, whoCalls, missionLeads, missionDoers },
  run: (d, { input: [action, sep, program, ...args] }: Operation.Ctx<string[]>): number => {
    if (action !== "run" || sep !== "--" || program !== "cf") throw new Die("usage: mission cloudflare run -- cf tunnels list\nUse only commands that finish. Leave out tail and tunnel run.");
    if (args.some((a) => override.test(a))) throw new Die("Use the Cloudflare account chosen in Accounts. Leave out overrides and debug flags.");
    const cf = d.host.get().cloudflare, id = d.caller.agentId;
    if (!cf || d.caller.remote || d.caller.sender || !/^[\w-]+$/.test(id)) throw new Die(denied);
    const files = d.liveAgentFiles.run({ input: { start: id + ".json", end: ".json" } });
    if (files.filter((path) => path.endsWith("/" + id + ".json")).length !== 1) throw new Die(denied);

    const key = d.callerMission.run(), record = d.recordOf.run({ input: id }), get = d.text.get;
    const born = get(get(record, "metadata"), "mission");
    if (!/^[\w.-]+\/[\w.-]+$/.test(key) || get(record, "id") !== id || get(born, "key") !== key) throw new Die(denied);
    const m = d.split.run({ input: key }), { role } = d.whoCalls.run({ input: m });
    const lead = role === "lead" && d.missionLeads.run({ input: m }).includes(id);
    const doer = role === "doer" && get(born, "role") === "doer" && d.missionDoers.run({ input: { p: m.p, s: m.s, named: [] } }).some((a) => a.id === id);
    if (!lead && !doer) throw new Die(denied);
    return cf.run(m.p, args);
  },
});
