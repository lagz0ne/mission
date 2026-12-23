import { doerCapSays } from "../../shared/doer-slots.ts";
// The page's word on a mission's doers (mission/mediator-2 pair, doer-cap): the text its Doer: line is read from, and
// how many doers may write (the human, 12-23: up to three doers). Apart from pair.ts, so the write gate in ctx.ts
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

/** The first doer retains the legacy grant. Further slots need a named reason. */
export const doerCap = operation({
  label: "pair.doerCap",
  run: (_, { input }: Operation.Ctx<Parameters<typeof doerCapSays>[0]>): string => doerCapSays(input),
});
