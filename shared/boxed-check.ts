// Which doer's box a check of a stream runs in. A provider for doers only (config "doerOnly") has no limits of its own: each tool of such
// a doer runs in a box (server/doer-box.ts). A check that it wrote, or asks for, is a command of its own too, so Mission runs it in
// the same box, whoever asks later, and never outside by itself. What such a doer is stands in the ledger, in the line of its
// start: it has no modes, and no other doer's line says "mode none". So it holds with no word of the config left.
export const NO_MODE = "none";
interface Line { stream?: unknown; by?: unknown; check?: unknown; text?: unknown; kind?: unknown }
const START = /^decided: doer (\S+) start: model ([^/\s]+)\/\S+, effort \S+, mode none\b/;

/** The provider whose box this check runs in; "" for none. caller: the agent that asks ("" for a person); mine: it gives the check now.
 *  started: who was started where, for the moment before the ledger has the line of its start (shared/doer-on.ts), with the providers for doers only alone. */
export function boxedBy(lines: readonly Line[], x: { stream: string; caller: string; mine: boolean; started?: readonly { id: string; on: string }[] }): string {
  // by is paseo-<the first seven of the id>. A far lead's has a host behind it: its checks never come here
  const wrote = x.mine ? undefined : lines.findLast((l) => l.stream === x.stream && typeof l.check === "string")?.by;
  const writer = typeof wrote === "string" ? /^paseo-([^@\s]+)$/.exec(wrote)?.[1] ?? "" : "";
  const its = (id: string): boolean => id === x.caller || (writer !== "" && id.startsWith(writer));
  for (const l of lines) {
    const m = l.stream === "-" && typeof l.text === "string" ? START.exec(l.text) : null, id = m?.[1] ?? "";
    if (m && its(id)) return m[2] ?? "";
  }
  return x.started?.find((d) => its(d.id))?.on ?? "";
}

/** The box cannot be made: the check does not run, and what the lead can do. open: the stream is open now; a closed one, and one that did not open, take no log. */
export const noBox = (key: string, stream: string, why: string, open: boolean): string =>
  `the box for this check cannot be made here (${why}): not run, and it does not run outside by itself. The lead may read it and take it as its own: mission ${open ? "log" : "open"} ${key} ${stream} "<text>" --check "<command>" (and --baseline-ok "<why>" when it passes already)`;
