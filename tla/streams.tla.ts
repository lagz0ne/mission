// A stream of the ledger: open or closed, and whether its last check counts (src/mission/ledger.ts lstate, and the
// plugin's server/core/ledger.ts).
// Bounds: 4 lines on one stream, 2 checks; a result of the first is ok or fail, of the second ok.
// Leaves out: other streams, an open with no check, the run of the check itself, who wrote a line, and the proof kinds.
import { lstate as pluginState } from "../server/core/ledger.ts";
import { lstate, type StreamState } from "../src/mission/ledger.ts";
import type { Line } from "../src/mission/types.ts";
import { wired } from "./op.ts";

type Check = "true" | "false";

const appState = wired<readonly Line[], StreamState[]>(lstate);

let lines: Line[] = [];

const add = (line: Line): void => { if (lines.length < 4) lines = [...lines, { stream: "s", by: "lead", t: `2026-12-22T00:00:0${lines.length}Z`, ...line }]; };
export const open = (check: Check): void => add({ kind: "open", text: "x", check });
export const log = (): void => add({ kind: "log", text: "x" });
export const close = (): void => add({ kind: "close", text: "x" });
export const result = (said: "true ok" | "true fail" | "false ok"): void => { const [ran, res] = said.split(" "); add({ kind: "result", ran, res, proof: "proxy" }); };

const said = (): Line[] => lines.filter((l) => l.stream === "s" && l.kind !== "result");
const row = (): StreamState | undefined => appState(lines).find((r) => r.stream === "s");

/** Rule: a stream is open from its first line until a close, and again after a line that follows the close. */
export const openUntilClosed = (): boolean => (said().length === 0 ? row() === undefined : row()?.open === (said().at(-1)?.kind !== "close"));

/** Rule: a result counts only when it is the last one and ran the check the stream has now. */
export const resultOfThisCheck = (): boolean => {
  const last = lines.findLast((l) => l.kind === "result"), check = said().findLast((l) => l.check !== undefined)?.check ?? "";
  return said().length === 0 || row()?.res === (last !== undefined && last.ran === check ? last.res : "");
};

/** Rule: the plugin and the command read each stream the same. */
export const coresAgree = (): boolean => {
  const word = (r: StreamState): string => [r.stream, r.open, r.check, r.res, r.kind].join();
  return pluginState(lines).map(word).join(";") === appState(lines).map(word).join(";");
};
