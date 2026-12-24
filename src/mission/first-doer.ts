// The first doer asked for with a mission (shared/first-doer.ts): its record here, the two reads the app makes of it,
// mission doer status and mission doer capabilities, and the human's three moves, mission doer retry, cancel and release
// (doer-cmds.ts). None of them starts or sends a thing. The same as
// server/core/first-doer.ts.
import { type Operation, operation } from "@tinkered/core";

import { CAPABILITIES_USE, COMMAND_VERSION, firstDoer, STATUS_USE } from "../../shared/first-doer.ts";
import { scope, split } from "./ctx.ts";
import { cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";

/** The first doer's record of a mission; one that does not read stops the command. */
export const first = operation({
  label: "doer.first",
  depends: { cfg, host: host.required },
  run: (d, { input: m }: Operation.Ctx<{ p: string; s: string }>): ReturnType<typeof firstDoer> =>
    firstDoer(d.host.get().launchStore, d.cfg.ledgerDir, m, (line) => { throw new Die(line); }),
});

/** mission doer status <project>/<slug> --json, mission doer capabilities --json: one line of JSON. False: another
 *  doer command. */
export const doerReads = operation({
  label: "doer.reads",
  depends: { host: host.required, split, scope, first },
  run: async (d, { input: a, clock }: Operation.Ctx<readonly string[]>): Promise<boolean> => {
    const [sub, key = "", json] = a, h = d.host.get(), live = async (): Promise<number | undefined> => h.controllerVersion?.();
    if (sub === "capabilities") {
      if (a.length !== 2 || key !== "--json") throw new Die(`usage: ${CAPABILITIES_USE}`);
      h.say(JSON.stringify({ commandVersion: COMMAND_VERSION, controllerVersion: (await live()) ?? 0 }));
      return true;
    }
    if (sub !== "status") return false;
    if (a.length !== 3 || json !== "--json" || key.startsWith("--")) throw new Die(`usage: ${STATUS_USE}`);
    const m = d.split.run({ input: key });
    d.scope.run({ input: m });
    h.say(JSON.stringify(d.first.run({ input: m }).status(await live(), clock.currentTimeMillis())));
    return true;
  },
});
