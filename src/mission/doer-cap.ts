// The page's word on a mission's doers (mission/mediator-2 pair, doer-cap): the text its Doer: line is read from, and
// how many doers may write (the human, 12-22 02:5x: "At most 2 doers"). Apart from pair.ts, so the write gate in ctx.ts
// can use it: pair.ts reads agents.ts, which reads ctx.ts.
import { type Operation, operation } from "@tinkered/core";

import { posix } from "node:path";

import { host } from "./deps.ts";

/** The text a Doer: line is read from: the handoff file, and the page it names (Mission page: `path`, in the checkout). */
export const pageText = operation({
  label: "pair.pageText",
  depends: { host: host.required },
  run: (d, { input: m }: Operation.Ctx<{ hd: string; s: string }>): string => {
    if (m.hd === "") return "";
    const h = d.host.get(), read = (p: string): string => h.read(`${m.hd}/${p}`) ?? "";
    const ho = read(`docs/handoff/${m.s}.md`), raw = /Mission page: `([^`\n]*)`/.exec(ho)?.[1] ?? "", norm = posix.normalize(raw);
    const inside = raw !== "" && !raw.startsWith("/") && norm !== ".." && !norm.startsWith("../");
    return inside ? `${ho}\n${read(raw)}` : ho;
  },
});

/** A doer's place among the doers of its mission (doer-cap; the human, 12-22 02:5x: "At most 2 doers"). doers: the
 *  mission's agents labelled role=doer, not archived (one at rest counts). Oldest first, the first writes; the second writes when
 *  the page's Doer line names it after "second:" with a reason; a third never. "" when it writes (one that is none of
 *  them too), else the line that refuses it. The same as server/core/pair.ts doerCapSays. */
export const doerCap = operation({
  label: "pair.doerCap",
  run: (_, { input }: Operation.Ctx<{ key: string; doers: readonly { id: string; created: string }[]; me: string; page: string }>): string => {
    const { key, doers, me, page } = input;
    const all = [...doers].sort((x, y) => (Date.parse(x.created) || 0) - (Date.parse(y.created) || 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const i = all.findIndex((x) => x.id === me), a = all[0]?.id ?? "", b = all[1]?.id ?? "";
    if (i <= 0) return "";
    if (i >= 2) return `${key} has 2 doers (${a.slice(0, 7)}, ${b.slice(0, 7)}): at most 2. A third (${me.slice(0, 7)}) writes nothing here. Ask the lead to close one first.`;
    // the page's Doer line names it after "second:" (7 or more chars of its id), with a reason after it
    const line = /^Doer:.*$/m.exec(page)?.[0] ?? "";
    const x = /second:\s*`?([0-9A-Za-z][0-9A-Za-z-]{6,79})`?\s*(?:\((?:\d{4}-)?\d\d-\d\d(?:[ T]\d\d:\d\d)?\)|\(<date>\))?\s*(.*)$/i.exec(line);
    const named = x !== null && me.startsWith(x[1] ?? "-") && ((x[2] ?? "").replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length >= 2;
    return named ? "" : `${key} has a doer (${a.slice(0, 7)}). A second (${me.slice(0, 7)}) needs a reason on the page's Doer line: Doer: ${a.slice(0, 8)} (<date>); second: ${me.slice(0, 8)} (<date>) <why>. Ask the lead to write it.`;
  },
});
