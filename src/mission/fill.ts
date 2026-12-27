// A fill (host-fill): the values and keys of a project go to a machine that gets them in memory. Home sends names only, to the sender beside the
// human's folder (container/send); it goes by the human's table. Nothing fills by itself: somebody runs this. What must be there is the
// project's list on origin/main, fetched now; a list that is not there is not an empty one, which would take all away.
import { operation, type Operation } from "@tinkered/core";

import { FILL_NAME, type FillDo, fillNames, noList } from "../../shared/fill.ts";
import { type Needs, needsOf } from "../../shared/ready.ts";
import { pinsOf, PINS_MAX, sameLine, standing } from "../../shared/pins.ts";
import { actor, lfile, split } from "./ctx.ts";
import { cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { append, holdLedger } from "./ledger-cmds.ts";
import { readLedger } from "./ledger.ts";
import { needsList } from "./ready.ts";
import { text } from "./text.ts";

/** The names that a fill of p asks for; an Error where there is no list to go by. */
export const fillList = operation({
  label: "fill.list",
  depends: { needsList },
  run: async (d, { input: { p, dir } }: Operation.Ctx<{ p: string; dir: string }>): Promise<string[]> => {
    const l = await d.needsList.run({ input: dir }), nothing = ": nothing was sent and nothing was taken away";
    if (!l.home) throw new Die("home has no clone of " + p + " with origin/main" + nothing);
    if (!l.fetched) throw new Die("origin did not answer, so the list of " + p + " may be old" + nothing);
    if (!l.read) throw new Die("git at home does not read the list of " + p + nothing);
    if (l.text === null) throw new Die(noList(p));
    let needs: Needs;
    try { needs = needsOf(l.text, true); } catch (e) { throw new Die("the list of " + p + " does not read (" + (e instanceof Error ? e.message : String(e)) + ")" + nothing); }
    const { names, odd } = fillNames(needs);
    if (odd.length > 0) throw new Die("no fill can bring " + odd.join(", ") + ", as " + FILL_NAME + nothing);
    return names;
  },
});

/** What waits stands in the project chat as one pin for each machine, until a fill or a forget goes through. The human's word on it stays. */
export const fillPin = operation({
  label: "fill.pin",
  depends: { host: host.required, text, split, lfile, readLedger, append, actor, holdLedger },
  run: async (d, { input: { p, name, line }, clock }: Operation.Ctx<{ p: string; name: string; line: string }>): Promise<void> => {
    const m = d.split.run({ input: p + "/reporter" }), file = d.lfile.run({ input: m });
    if (!d.host.get().exists(file)) return;
    const pin = ("fill-" + name).slice(0, 24), free = await d.holdLedger.run({ input: m });
    try {
      const all = pinsOf(d.readLedger.run({ input: file })), on = standing(all), was = on.find((x) => x.pin === pin), by = { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run() };
      if (line === "") { if (was) d.append.run({ input: { file, line: { ...by, kind: "unpin", pin, who: "agent" } } }); return; }
      if (was?.text === line || all.taken.some((x) => sameLine(x.text, line)) || (!was && on.length >= PINS_MAX)) return;
      d.append.run({ input: { file, line: { ...by, kind: "pin", pin, text: line } } });
    } finally { await free(); }
  },
});

/** fill <project> --host <name> [--check | --forget]: every name with its state. --check changes nothing; --forget takes away what a fill brought.
 *  Exit 0: all that the list asks for is there (after --forget: nothing is); 1: not so. */
export const cmdFill = operation({
  label: "cmd.fill",
  depends: { cfg, host: host.required, fillList, fillPin },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<number> => {
    const h = d.host.get(), words = a.filter((x) => x !== "--check" && x !== "--forget"), [p = "", flag, name = ""] = words;
    if (p === "" || p.startsWith("-") || words.length !== 3 || flag !== "--host" || name === "" || name.startsWith("-") || a.length > 4) throw new Die("fill takes <project> --host <name> [--check | --forget]");
    const dir = d.cfg.projects[p] ?? "", what: FillDo = a.includes("--check") ? "check" : a.includes("--forget") ? "forget" : "fill";
    if (dir === "") throw new Die("no project " + p + " in the config");
    if (!h.ready?.fill) throw new Die("this command line cannot reach a sender");
    // to take away needs no list: it goes also when origin does not answer
    const names = what === "forget" ? [] : await d.fillList.run({ input: { p, dir } });
    let said;
    try { said = await h.ready.fill({ what, project: p, host: name, names }); } catch (e) { throw new Die(e instanceof Error ? e.message : String(e)); }
    const rows = new Map([...names.map((x) => [x, "pending"] as const), ...said.states]);
    for (const [x, s] of [...rows].toSorted(([x], [y]) => (x < y ? -1 : 1))) h.say(s.padEnd(24) + x);
    for (const x of said.why) h.err(x + "\n");
    if (what === "forget" && said.all && [...rows.values()].includes("would go")) h.say("The next mission fill " + p + " --host " + said.host + " brings back what would go.");
    // no yes is a no: a name that the answer leaves out is pending
    const good = said.all && names.every((x) => rows.get(x) === "there");
    // a refusal waits for nobody's answer: the human's table or the machine has to change first
    const waits = what === "forget" ? !said.all && !said.refused : said.ours ? !said.all && (rows.size === 0 || [...rows.values()].some((s) => s === "pending" || s === "may be there")) : !said.refused;
    // by the config's name, whatever name the caller gave: one machine has one pin
    const run = "mission fill " + p + " --host " + said.host + (what === "forget" ? " --forget" : "");
    if (what !== "check") await d.fillPin.run({ input: { p, name: said.host, line: waits ? "Pending on " + said.host + ", it did not go through: " + run : "" } });
    return good ? 0 : 1;
  },
});
