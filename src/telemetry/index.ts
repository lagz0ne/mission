// Telemetry of the mission tools: one line per command in a local spool (append only, no network), shipped later by a
// sender that runs apart from the command. A command never waits on the network: one request to the Victoria stack
// takes about 420 ms. The sender makes of each line a log line (VictoriaLogs), a trace (VictoriaTraces, OTLP JSON) and
// metrics (VictoriaMetrics): mission_cmd_total and mission_cmd_duration_ms by command and exit code, and the count of
// lines it could not ship.
import { capsule, data, type Data, type Operation, operation, resource, type Resource, tag } from "@tinkered/core";

/** Where the spool is and where the sender ships to. A sink that is "" is not shipped to. */
export interface TeleConfig { spool: string; logs: string; metrics: string; traces: string; service: string; keepDays: number; projects: string[] }

/** What telemetry may do outside the process. The cmd gives it. */
export interface SpoolHost {
  append(path: string, text: string): void;
  read(path: string): string | null;
  write(path: string, text: string): void;
  list(dir: string): string[];
  rename(from: string, to: string): boolean;
  remove(path: string): void;
  mtime(path: string): number | null;
  /** a lock folder; false when another sender holds it (one older than staleMs was left behind and is taken) */
  lock(path: string, staleMs: number): boolean;
  /** says that the holder of a lock is still at work, so no other sender takes it over */
  touch(path: string): void;
  unlock(path: string): void;
  /** the HTTP status, or 0 when the request did not get an answer in time */
  post(url: string, body: string, type: string, ms: number): Promise<number>;
  /** starts the sender apart from this process (it ships the spool and ends); the command does not wait for it */
  startSender(): void;
}

/** A span the command kept: its W3C ids, name, times in ms and status. */
export interface KeptSpan { traceId: string; spanId: string; parentSpanId: string; name: string; start: number; end: number; ok: boolean }
/** One command, as the spool keeps it. */
export interface Event { t: number; ms: number; cmd: string; mission: string; code: number; spans: KeptSpan[]; leg?: string; state?: string; reader?: string; via?: string }
/** Who ran a command of the notes (note, leg show, leg): the mission's own lead, a lead of another mission, a reporter,
 *  another agent, or no agent (a person or a script). The cmd finds it from the Paseo labels of the caller. */
export const READERS = ["own", "other-lead", "reporter", "agent", "none"] as const;

const conf = tag<TeleConfig>({ label: "telemetry.config" });
const spoolBackend = tag<Resource.Handle<SpoolHost>>({ label: "telemetry.spoolBackend" });
/** The spool host the cmd gives: telemetry({ spoolHost: spoolOf({ backend: <a resource of the cmd> }) }). */
export const spoolOf = resource({ label: "telemetry.spoolOf", config: { backend: spoolBackend.required }, depends: (c) => ({ b: c.backend }), factory: ({ b }) => b });
const spoolHost = tag<Data.Built<SpoolHost>>({ label: "telemetry.host" });

// the commands of the tool; any other first word is counted as "other", so a typo makes no new series
const CMDS = new Set(["open", "log", "close", "ledger", "leg", "leg-show", "note", "road", "rules", "news", "card", "claim", "free", "who", "board", "status", "list", "doctor", "start", "new", "send", "retire", "adopt", "reporter", "guard", "worktree", "pin", "unpin"]);
// the commands whose first argument is a mission (<project>/<slug>), and those whose first argument is a project
const KEYED = new Set(["open", "log", "close", "ledger", "leg", "leg-show", "note", "road", "rules", "card", "claim", "free", "start", "new", "send", "retire", "adopt", "status", "worktree", "pin", "unpin"]);
const PROJECT = new Set(["news", "board", "reporter"]);
const SPOOL = "events.jsonl", STATE = "state.json", LOCK = ".ship.lock", STAMP = ".shipped";

/** The spans of this command the trace keeps: the command's own, those of its command op, and any slow one (5 ms or
 *  more), at most 50. The tap of the start hook fills it as the spans end. */
const kept = data<KeptSpan[]>({ label: "telemetry.kept", initial: [] });
const keptNote = { role: "state", explain: "The spans of this command that its trace keeps" } as const;

/** Writes one command to the spool: one appended line, no network. At most every 30 s it starts the sender. */
const record = operation({
  label: "telemetry.record",
  depends: { conf, spoolHost, kept },
  run: ({ conf, spoolHost, kept }, { input, clock }: Operation.Ctx<{ argv: string[]; code: number; ms: number; reader?: string; via?: string }>): void => {
    const h = spoolHost.get(), now = clock.currentTimeMillis();
    // leg show is a command of its own here: how often notes are read, apart from how often legs change
    const show = input.argv[0] === "leg" && input.argv[1] === "show", av = show ? ["leg-show", ...input.argv.slice(2)] : input.argv;
    const [c = "", a = ""] = av;
    // of the commands of the notes: the leg (a name of the road's form, no other text), a leg's new state, who and how
    const notes = c === "note" || c === "leg" || c === "leg-show", named = av[2] ?? "";
    const leg = notes && /^[a-z0-9][a-z0-9._-]{0,23}$/.test(named) && conf.projects.includes((a.split("/")[0] ?? "")) ? named : "", state = c === "leg" && /^(done|now|next|ask|cut)$/.test(av[3] ?? "") ? av[3] ?? "" : "";
    const reader = notes ? READERS.find((r) => r === input.reader) ?? "" : "", via = notes && input.via === "hook" ? "hook" : notes ? "cmd" : "";
    const ev: Event = {
      t: now, ms: Math.round(input.ms * 100) / 100, cmd: c === "" ? "usage" : CMDS.has(c) ? c : "other",
      ...(leg !== "" ? { leg } : {}), ...(state !== "" ? { state } : {}), ...(reader !== "" ? { reader } : {}), ...(via !== "" ? { via } : {}),
      // the mission (or the project) the command names, of a project of the config; no other text, so nothing private gets out
      mission: (KEYED.has(c) && /^[\w.-]+\/[\w.-]+$/.test(a)) || (PROJECT.has(c) && /^[\w.-]+$/.test(a)) ? (conf.projects.includes(a.split("/")[0] ?? "") ? a : "") : "",
      code: input.code,
      // a command that ends with an exit code other than 0 failed, though no op threw
      spans: kept.filter((s) => s.name === "mission.main" || s.parentSpanId !== "").map((s) => (s.name === "mission.main" ? { ...s, ok: input.code === 0 } : s)),
    };
    h.append(`${conf.spool}/${SPOOL}`, JSON.stringify(ev) + "\n");
    if (now - (h.mtime(`${conf.spool}/${STAMP}`) ?? 0) > 30_000) { h.write(`${conf.spool}/${STAMP}`, ""); h.startSender(); }
  },
});

/** Makes the payloads of a batch of spooled commands: a file per sink, named <batch>.<lines>.<sink>. The counters go on
 *  from the totals in the state file, so a payload sent again later says the same. */
const batch = operation({
  label: "telemetry.batch",
  depends: { conf, spoolHost },
  run: ({ conf, spoolHost }, { input: name }: Operation.Ctx<string>): void => {
    const h = spoolHost.get();
    const dir = conf.spool, raw = h.read(`${dir}/${name}`) ?? "", evs: Event[] = [];
    for (const l of raw.split("\n")) {
      if (l === "") continue;
      try { const v: unknown = JSON.parse(l); if (v !== null && typeof v === "object" && "cmd" in v && "t" in v) evs.push(JSON.parse(l)); } catch { /* a line cut short by a crash */ }
    }
    let state: { totals: Record<string, number>; dropped: number; failures: number } = { totals: {}, dropped: 0, failures: 0 };
    try { state = { ...state, ...JSON.parse(h.read(`${dir}/${STATE}`) ?? "{}") }; } catch { /* a new state */ }
    const n = evs.length, b = name.replace(/\.jsonl$/, "");
    if (n > 0) {
      const logs: string[] = [], prom: string[] = [], spans: unknown[] = [];
      for (const e of evs) {
        const root = e.spans.find((s) => s.parentSpanId === "") ?? e.spans[0];
        logs.push(JSON.stringify({
          _time: new Date(e.t).toISOString(), _msg: `mission ${e.cmd}${e.mission ? " " + e.mission : ""}: exit ${e.code} in ${e.ms} ms`,
          service: conf.service, cmd: e.cmd, mission: e.mission, code: String(e.code), ms: e.ms, trace_id: root?.traceId ?? "", span_id: root?.spanId ?? "",
          ...(e.leg ? { leg: e.leg } : {}), ...(e.state ? { state: e.state } : {}), ...(e.reader ? { reader: e.reader } : {}), ...(e.via ? { via: e.via } : {}),
        }));
        const k = `${e.cmd}|${e.code}`, tot = (state.totals[k] ?? 0) + 1;
        state.totals[k] = tot;
        // the command is a word of CMDS and the service a name of the config: no sign to escape
        const labels = `cmd="${e.cmd}",code="${e.code}",service="${conf.service}"`;
        prom.push(`mission_cmd_total{${labels}} ${tot} ${e.t}`, `mission_cmd_duration_ms{${labels}} ${e.ms} ${e.t}`);
        for (const s of e.spans) {
          const attrs = [["mission.cmd", e.cmd], ["mission.mission", e.mission], ["mission.code", String(e.code)]].map(([key, v]) => ({ key, value: { stringValue: v } }));
          spans.push({
            traceId: s.traceId, spanId: s.spanId, ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}), name: s.name, kind: 1,
            startTimeUnixNano: String(BigInt(Math.round(s.start * 1000)) * 1000n), endTimeUnixNano: String(BigInt(Math.round(s.end * 1000)) * 1000n),
            attributes: s === root ? [...attrs, { key: "mission.ms", value: { doubleValue: e.ms } }] : [], status: { code: s.ok ? 1 : 2 },
          });
        }
      }
      if (conf.logs) h.write(`${dir}/${b}.${n}.logs`, logs.join("\n") + "\n");
      if (conf.metrics) h.write(`${dir}/${b}.${n}.metrics`, prom.join("\n") + "\n");
      if (conf.traces && spans.length > 0) h.write(`${dir}/${b}.${n}.traces`, JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: conf.service } }] }, scopeSpans: [{ scope: { name: "mission" }, spans }] }] }));
      h.write(`${dir}/${STATE}`, JSON.stringify(state));
    }
    h.remove(`${dir}/${name}`);
  },
});

/** Ships what the spool holds, then sends how many lines are still not shipped. One sender at a time; a payload that
 *  fails stays for the next round, and one older than keepDays is dropped and counted. Answers the lines not shipped. */
const ship = operation({
  label: "telemetry.ship",
  depends: { conf, spoolHost, batch },
  run: async ({ conf, spoolHost, batch }, { clock, random }: Operation.Ctx<void>): Promise<number> => {
    const h = spoolHost.get(), dir = conf.spool, now = clock.currentTimeMillis();
    if (!h.lock(`${dir}/${LOCK}`, 300_000)) return -1;
    try {
      const fresh = `batch-${now}-${random.uuid().slice(0, 8)}.jsonl`;
      if (h.rename(`${dir}/${SPOOL}`, `${dir}/${fresh}`)) batch.run({ input: fresh });
      // a batch that a sender left when it stopped
      for (const f of h.list(dir)) if (/^batch-.*\.jsonl$/.test(f)) batch.run({ input: f });
      let state: { totals: Record<string, number>; dropped: number; failures: number } = { totals: {}, dropped: 0, failures: 0 };
      try { state = { ...state, ...JSON.parse(h.read(`${dir}/${STATE}`) ?? "{}") }; } catch { /* a new state */ }
      const url: Record<string, [string, string]> = {
        logs: [`${conf.logs}/insert/jsonline?_stream_fields=service&_msg_field=_msg&_time_field=_time`, "application/stream+json"],
        metrics: [`${conf.metrics}/api/v1/import/prometheus`, "text/plain"],
        traces: [`${conf.traces}/insert/opentelemetry/v1/traces`, "application/json"],
      };
      // a command counts once, though each of its sinks has a payload; a sink that fails is not tried again this round
      const left = new Map<string, number>(), dropped = new Map<string, number>(), down = new Set<string>();
      for (const f of h.list(dir).sort()) {
        const m = /^(batch-(\d+)-[^.]*)\.(\d+)\.(logs|metrics|traces)$/.exec(f);
        if (!m) continue;
        const b = m[1] ?? "", n = Number(m[3]), kind = m[4] ?? "", sink = url[kind];
        if (sink === undefined) continue;
        if (now - Number(m[2]) > conf.keepDays * 86_400_000) { h.remove(`${dir}/${f}`); dropped.set(b, n); continue; }
        const code = down.has(kind) ? 0 : await h.post(sink[0], h.read(`${dir}/${f}`) ?? "", sink[1], 10_000);
        h.touch(`${dir}/${LOCK}`);
        if (code >= 200 && code < 300) h.remove(`${dir}/${f}`);
        else { if (!down.has(kind)) state.failures++; down.add(kind); left.set(b, n); }
      }
      for (const n of dropped.values()) state.dropped += n;
      const unshipped = [...left.values()].reduce((a, n) => a + n, 0);
      h.write(`${dir}/${STATE}`, JSON.stringify(state));
      if (conf.metrics) {
        const s = `service="${conf.service}"`;
        await h.post(url.metrics?.[0] ?? "", [`mission_telemetry_unshipped_lines{${s}} ${unshipped} ${now}`, `mission_telemetry_dropped_lines_total{${s}} ${state.dropped} ${now}`,
          `mission_telemetry_ship_failures_total{${s}} ${state.failures} ${now}`].join("\n") + "\n", "text/plain", 10_000);
      }
      return unshipped;
    } finally { h.unlock(`${dir}/${LOCK}`); }
  },
});

export const telemetry = capsule({
  label: "telemetry",
  config: { conf: conf.required, spoolHost: spoolHost.required },
  exports: { record, ship },
  hooks: {
    start(event) {
      const k = event.load(kept, keptNote);
      event.tap({
        export(s) {
          // the command's own span ends last: it is kept whatever came before it
          if (s.kind === "operation" && s.end !== undefined && (s.name === "mission.main" || ((s.name.startsWith("cmd.") || s.end - s.start >= 5) && k.get().length < 49)))
            k.set([...k.get(), { traceId: s.traceId, spanId: s.spanId, parentSpanId: s.parentSpanId ?? "", name: s.name, start: s.start, end: s.end, ok: s.status !== "failed" }]);
        },
      });
      return event.next();
    },
  },
});
