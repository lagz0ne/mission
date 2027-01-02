import { roleStart } from "../../shared/role-starts.ts";
// Where a lead starts (f-place, the human 12-22 06:4x: use the fleet, not always smith). A start with no pin goes to the
// least-loaded of home and the linked hosts with a clone of its project; a pin always wins: --host <name|here>, or the
// ledger's last "host: <name>" note. Only a mission with no lead before is placed: an older one has its checkout where
// its leads worked. A host that is down is skipped; a tie, or a gain under a quarter of a CPU, keeps home. The config's
// "place": "home" turns the pick off. Ledgers stay at home; a lead on a host sends its commands home (server/lead-shim.ts).
import { operation, type Operation } from "@tinkered/core";

import { providerFamily } from "../../shared/provider-mode.ts";
import { cfg, host, paseo } from "./deps.ts";
import type { Mission } from "./ctx.ts";
import { Die } from "./fail.ts";
import { heldHost, readyRows } from "./ready.ts";
import { notReady, readyLine } from "../../shared/ready.ts";

/** The harnesses a lead on another host can run: they take a system prompt and an HTTP MCP server. */
export const TAKES_SYSTEM = ["claude", "codex", "opencode", "omp", "pi"];

/** Can the lead's provider run on the candidate host? An extended one is resolved there, before a lead token is minted. */
export const canHost = operation({
  label: "lead.canHost",
  depends: { host: host.required, paseo: paseo.required },
  run: async (d, { input: { name, lead } }: Operation.Ctx<{ name: string; lead: string }>): Promise<boolean> => {
    if (TAKES_SYSTEM.includes(lead.split("/")[0] ?? "")) return true;
    try {
      const id = d.host.get().hostServer?.(name);
      if (!id) return false;
      const target = await (await d.paseo.get().open()).host?.(id);
      return providerFamily(lead, await target?.providerBases?.()) !== null;
    } catch { return false; }
  },
});

/** How much less a host must carry, per CPU, before a lead goes there instead of home. */
export const GAIN = 0.25;

/** pin: --host's word or the ledger's note ("" is here), null for none; fresh: the mission has no lead before. name:
 *  where the lead starts ("" home); picked: the pick chose it (the start notes it, so the next start stays). */
export const placeHost = operation({
  label: "lead.placeHost",
  depends: { cfg, host: host.required, canHost, readyRows, heldHost },
  run: async (d, { input: { m, pin, fresh } }: Operation.Ctx<{ m: Mission; pin: string | null; fresh: boolean }>): Promise<{ name: string; picked: boolean }> => {
    const h = d.host.get();
    if (d.cfg.place === "home" || !h.hostLoads) return { name: pin ?? "", picked: false };

    if (pin !== null) {
      h.err("host: " + (pin === "" ? "here" : pin) + " (pinned)\n");
      return { name: pin, picked: false };
    }

    if (!fresh) return { name: "", picked: false };

    // each machine's load per CPU, with a tenth for each agent running there
    const all = (await h.hostLoads(m.p)).map((x) => ({ ...x, score: x.load / Math.max(1, x.cpus) + 0.1 * x.agents }));
    const home = all.find((x) => x.home), far = all.filter((x) => !x.home);
    if (far.length === 0 && !h.exists(m.dir)) throw new Die("no host has a clone of " + m.p + ", home neither: clone it once");

    // no lead can start on another host from here (no host start, or the config's lead cannot run there): home
    if (!h.hostLead) return { name: "", picked: false };

    // a read that came back odd (not finite) counts as down
    const candidates = far.filter((x) => !x.down && Number.isFinite(x.score));
    const row = m.s !== "reporter" && !d.cfg.roleLocks?.model ? roleStart(d.cfg, m.p + "/" + m.s, "lead") : null;
    const eligible = await Promise.all(candidates.map(async (x) => await d.canHost.run({ input: { name: x.name, lead: d.cfg.lead } })
      || (!!row?.row && !row.problems.length && await d.canHost.run({ input: { name: x.name, lead: row.row.model } }))));
    const up = candidates.filter((_, i) => eligible[i]);
    if (up.length === 0 || !home || home.down || !Number.isFinite(home.score)) return { name: "", picked: false };

    // the least loaded first; one that is not ready for the project is passed over (host-ready), so only as many are looked at as it takes
    for (const best of up.filter((x) => x.score + GAIN < home.score).toSorted((a, b) => a.score - b.score)) {
      if (!await d.heldHost.run({ input: best.name })) { h.err("host: " + best.name + " is not linked by this command, passed over\n"); continue; }
      const no = h.ready ? notReady(await d.readyRows.run({ input: { p: m.p, dir: m.dir, name: best.name, ...(row ? { s: m.s } : {}) } })) : [];
      if (no[0]) { h.err("host: " + best.name + " is not ready for " + m.p + ", passed over (" + readyLine(no[0]).replace(/ +/g, " ") + (no.length > 1 ? "; " + (no.length - 1) + " more" : "") + "): mission ready " + m.p + " --host " + best.name + "\n"); continue; }
      h.err("host: picked " + best.name + " (load " + (best.load / Math.max(1, best.cpus)).toFixed(1) + " a CPU; home " + (home.load / Math.max(1, home.cpus)).toFixed(1) + ")\n");
      return { name: best.name, picked: true };
    }

    h.err("host: home (the least loaded)\n");
    return { name: "", picked: true };
  },
});
