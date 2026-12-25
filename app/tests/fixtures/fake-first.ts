// A stand-in for a `mission` with the first doer of Mission's own (contract v1). The record and every answer on it come
// from the command's own code (shared/first-doer.ts), so a change there reaches the app's tests. It starts no agent: it
// writes each ask to $HOME/calls with the program it ran as. FAKE_CAPS: what it says it can do.
import { appendFileSync } from "node:fs";

import { launchStore } from "@repo/server/core/launch-store.ts";
import { firstDoer, firstDoerAsk, moveArgs } from "@repo/shared/first-doer.ts";

const [program = "", ...words] = process.argv.slice(2);
const [command = "", second = "", third = ""] = words;
appendFileSync(`${process.env.HOME}/calls`, `${JSON.stringify([program, ...words])}\n`);

const say = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

const stop = (line: string): never => {
  process.stderr.write(`mission: ${line}\n`);
  process.exit(1);
};

const now = new Date();

const of = (key: string) => {
  const [p = "", s = ""] = key.split("/");
  return firstDoer(launchStore, process.env.MISSION_LEDGER_DIR ?? "", { p, s }, stop);
};

if (command === "new") {
  const { ask, no } = firstDoerAsk(words.slice(2), "app", ["auto"]);
  if (no) stop(no);

  if (ask) of(second).ask(third, ask, now.toISOString());
  process.stdout.write("lead-one\n");
} else if (second === "capabilities") {
  process.stdout.write(
    `${process.env.FAKE_CAPS ?? '{"commandVersion":1,"controllerVersion":1}'}\n`,
  );
} else if (second === "status") {
  say(of(third).status(1, now.getTime()));
} else if (second === "start") {
  process.stdout.write(`doer d1 of ${third}: started\n`);
} else {
  const x = moveArgs(words.slice(1));
  if (typeof x === "string") throw new Error(stop(x));
  const no = of(x.key).act(x, 1, [], now.toISOString());
  if (no) stop(no);
  say(of(x.key).status(1, now.getTime()));
}
