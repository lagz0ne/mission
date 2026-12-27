// The bugs the runner plants (scripts/tla.ts): each in a copy of the shipped code, where its rule must catch it. A rule
// that no bug here can break proves nothing, so test/tla.test.ts wants one for each rule.

export interface Break {
  /** The model, tla/<model>.tla.ts, and its rule that must fail. */
  model: string;
  rule: string;
  /** The shipped file, and its text, there once, with the bug in its place. */
  file: string;
  old: string;
  next: string;
}

const PAIR = "shared/doer-slots.ts";
const CREW = "shared/crew.ts";
const LEDGER = "src/mission/ledger.ts";
const PLUGIN_LEDGER = "server/core/ledger.ts";
const MAIL = "src/mission/mail.ts";
const HOSTS = "app/src/paseo/hosts.ts";

export const breaks: readonly Break[] = [
  { model: "mediator", rule: "neverSilent", file: "shared/review.ts", old: "!busy && !blocked", next: "busy && !blocked" },
  { model: "mediator", rule: "doneIsGood", file: "shared/review.ts", old: "ready && passed && !blocked", next: "ready && !blocked" },
  { model: "mediator", rule: "cutNotPushed", file: "shared/review.ts", old: "state === \"now\" && own", next: "state !== \"next\" && own" },
  { model: "mediator", rule: "fresh", file: "shared/review.ts", old: "state === \"next\" && !blocked", next: "state !== \"cut\" && !blocked" },
  { model: "mediator", rule: "doneFits", file: "shared/review.ts", old: "if (l.state === \"done\") pending.add(l.leg);", next: "if (l.state === \"ask\") pending.add(l.leg);" },
  { model: "mediator", rule: "wordSeen", file: "shared/review.ts", old: "next(id, prior.task ?? old?.text, \"now\", \"building\")", next: "next(id, prior.task ?? old?.text, \"done\", \"building\")" },
  { model: "mediator", rule: "baseFirst", file: "shared/review.ts", old: "dependencies(l.waits).includes(base)", next: "false" },
  { model: "doer-cap", rule: "oldestWrites", file: PAIR, old: "if (i <= 0) return \"\";", next: "if (i < 0) return \"\";" },
  { model: "doer-cap", rule: "secondNeedsName", file: PAIR, old: "if (assigned(page, all, i))", next: "if (i === 1 || assigned(page, all, i))" },
  { model: "doer-cap", rule: "thirdNeedsName", file: PAIR, old: "if (assigned(page, all, i))", next: "if (i === 2 || assigned(page, all, i))" },
  { model: "doer-cap", rule: "fourthNeedsName", file: PAIR, old: "if (assigned(page, all, i))", next: "if (i === 3 || assigned(page, all, i))" },
  { model: "doer-cap", rule: "fifthNeedsName", file: PAIR, old: "if (assigned(page, all, i))", next: "if (i === 4 || assigned(page, all, i))" },
  { model: "doer-cap", rule: "sixthNeverWrites", file: PAIR, old: "if (i >= MAX_DOERS) return `", next: "if (i >= MAX_DOERS) return ''; else if (i >= MAX_DOERS) return `" },
  { model: "doer-cap-parity", rule: "coresAgree", file: "src/mission/doer-cap.ts", old: "=> doerCapSays(input),", next: "=> doerCapSays({ ...input, page: '' })," },
  { model: "claims", rule: "heldAsClaimed", file: "src/mission/claims.ts", old: "else if (ended.delete(leg)) held.delete(leg);", next: "else ended.delete(leg);" },
  { model: "claims", rule: "coresAgree", file: "server/core/claims-read.ts", old: "else if (ended.delete(leg)) held.delete(leg);", next: "else ended.delete(leg);" },
  { model: "crew", rule: "neverMoreThanPlaces", file: CREW, old: "(all.length >= most || openPlace(all)", next: "(openPlace(all)" },
  { model: "crew", rule: "eachHasItsPlace", file: CREW, old: "kept = one ? has.slice(0, 1) : has", next: "kept = one ? has.slice(0, 1) : has.slice(1)" },
  { model: "crew", rule: "noneOnItsWayForgotten", file: CREW, old: 'word === "none" ? "again" : "open";', next: 'word === "none" ? "again" : "free";' },
  { model: "crew", rule: "noPlaceNoWrite", file: CREW, old: 'if (typeof all === "string" ? !stray : p !== undefined', next: 'if (typeof all === "string" ? !stray : all.length === 0 || p !== undefined' },
  { model: "crew", rule: "seenNeedsPlace", file: CREW, old: 'if (typeof all === "string" ? !stray :', next: 'if (typeof all === "string" ? true :' },
  { model: "road", rule: "eachLegOnce", file: LEDGER, old: "cur.filter((c) => !top(c) && c.under === p.leg)", next: "cur.filter((c) => c.under === p.leg)" },
  { model: "road", rule: "childFollowsParent", file: LEDGER, old: "if (cur.every(top)) return cur;", next: "return cur;" },
  { model: "road", rule: "childFollowsParent", file: LEDGER, old: 'under = ul && ul.under !== "" ? t.S(ul.under) : null;', next: "under = ul ? null : null;" },
  { model: "road", rule: "newLifeWaitsOnNothing", file: LEDGER, old: 'const cut = z.state === "cut" ? -1 : e.map((x) => x.state).lastIndexOf("cut");', next: "const cut = -1;" },
  { model: "road", rule: "coresAgree", file: PLUGIN_LEDGER, old: "if (i !== -1) cur = [...r.slice(0, i + 1), m,", next: "if (i !== -1) cur = [...r.slice(0, i), m," },
  { model: "streams", rule: "openUntilClosed", file: LEDGER, old: 'open: l.kind !== "close"', next: 'open: l.kind === "open"' },
  { model: "streams", rule: "resultOfThisCheck", file: LEDGER, old: "const same = r != null && r.ran === c;", next: "const same = r != null;" },
  { model: "streams", rule: "resultOfThisCheck", file: LEDGER, old: "r = t.last(rs);", next: "r = rs[0] ?? null;" },
  { model: "streams", rule: "coresAgree", file: PLUGIN_LEDGER, old: "const same = r != null && r.ran === c;", next: "const same = r != null;" },
  { model: "mail", rule: "noNoteLost", file: MAIL, old: "new Set(batches.flatMap((b) => b.members))", next: 'new Set(lines.filter((l) => l.kind === "batch").flatMap((l) => (Array.isArray(l.members) ? l.members.map((x) => t.S(x)) : [])))' },
  { model: "mail", rule: "onceForOneLead", file: MAIL, old: " && !inBatch.has(t.S(l.id))", next: "" },
  { model: "mail", rule: "onceForOneLead", file: MAIL, old: "members: mode === \"on\" ? [] : state.pending.filter((n) => n.cls === \"fold\" || n.cls === \"fyi\")", next: "members: mode === \"on\" ? [] : [...state.pending, ...state.pending]" },
  { model: "mail", rule: "quietWhenOn", file: MAIL, old: "members: mode === \"on\" ? [] :", next: "members: mode === \"off\" ? [] :" },
  { model: "mail", rule: "takenNotSentAgain", file: MAIL, old: "open: unfinished.filter((b) => !took.has(b.id)), finish: unfinished.filter((b) => took.has(b.id))", next: "open: unfinished, finish: []" },
  { model: "app/host-list", rule: "readEnds", file: HOSTS, old: 'state: "done",\n        self: read.self.label,', next: 'state: list.get().state,\n        self: read.self.label,' },
  { model: "app/host-list", rule: "pageIsTrue", file: HOSTS, old: "hosts: now.hosts.map((one) => (one.registrationId === registration ? turned : one)),", next: "hosts: [...now.hosts, turned]," },
  { model: "app/host-list", rule: "pageIsTrue", file: HOSTS, old: '{ method: "removeHost", args: [registration] }', next: '{ method: "removeHost", args: [list.get().hosts.at(-1)?.registrationId ?? registration] }' },
];
