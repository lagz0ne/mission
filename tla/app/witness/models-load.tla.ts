// Op: paseo.chat.models.load
// The input that reaches each exit of the read of a provider's models (app/src/paseo/tune.ts), one read after another.
// The runner adds the question (bun run tla --witness).
// Bounds: 1 provider, this daemon; each answer works or fails.
import { loadModels } from "../../../app/src/paseo/tune.ts";
import { wired } from "../../op.ts";

type Cell = "paseo.chat.models" | "paseo.chat.unlisted" | "paseo.chat.pinned";

let cells: Record<Cell, Record<string, unknown>> = { "paseo.chat.models": {}, "paseo.chat.unlisted": {}, "paseo.chat.pinned": {} };
let exit = "";
let wrote: string[] = [];
let says = { config: true, models: true };

const cell = (name: Cell) => ({
  get: () => cells[name],
  set: (next: Record<string, unknown>): void => { cells = { ...cells, [name]: next }; if (!wrote.includes(name)) wrote = [...wrote, name].sort(); },
});
const call = {
  run: async ({ input }: { input: { method: string } }): Promise<unknown> => {
    if (input.method === "getDaemonConfig") return says.config ? { kind: "done", value: { config: { providers: { claude: { shownModels: ["b"] } } } } } : { kind: "failed", error: "no config" };
    return says.models ? { kind: "done", value: { models: [{ id: "a" }, { id: "b" }] } } : { kind: "failed", error: "no models" };
  },
};
const read = wired<object, Promise<{ kind: string }>>(loadModels, { call, models: cell("paseo.chat.models"), unlisted: cell("paseo.chat.unlisted"), pinned: cell("paseo.chat.pinned") });

export const load = async (config: boolean, models: boolean, again: boolean): Promise<void> => {
  exit = "";
  wrote = [];
  says = { config, models };
  exit = (await read({ provider: "claude", cwd: "/x", again })).kind;
};
