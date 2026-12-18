// Test only. The harness supplies authenticated sessions and trusted, private host roots.
// No daemon, terminal, real queue or ambient Mission configuration is used.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { decodeNetworkTunnelFrame as dec, encodeNetworkTunnelFrame as enc } from "@getpaseo/protocol/network-tunnel";
import { tunnel } from "../../server/tunnel-client.ts";

type Host = "local" | "linked";
type Placement = { actor: string; mission: string; project: string; target: Host; generation: number };
type Input = { id: string; operation: "scratch"; project: string; priority: number };
type Work = Input & Placement & { digest: string };
type Receipt = Work & { device: string; inode: string; birth: string; uid: string };
type Event = { kind: "work"; t: string; by: string; work: Work; state: string; receipt?: Receipt };
type Result = { state: string; receipt?: Receipt };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// One small request and response on the real Paseo tunnel codec. Only the peer is simulated.
async function linked(id: string, handle: (id: string) => Result): Promise<Result> {
  let receive: (bytes: Uint8Array) => void;
  const size = 4096;
  const route = tunnel({
    onFrame(f) { receive = f; }, onClose() {}, close() {},
    send(bytes) {
      const frame = dec(bytes);
      if (frame.type === "open") {
        queueMicrotask(() => receive(enc({ type: "opened", streamId: frame.streamId, initialWindowBytes: size })));
      }
      if (frame.type === "data") {
        const response = handle(Buffer.from(frame.data).toString());
        const data = Buffer.from(JSON.stringify(response));
        queueMicrotask(() => receive(enc({ type: "data", streamId: frame.streamId, data })));
      }
    },
  }, { enc, dec }, { maxFrame: size, stream: size, connection: size });
  try {
    const stream = await route.open("127.0.0.1", 47100);
    const reply = new Promise<Result>((resolve, reject) => {
      stream.onData(bytes => resolve(JSON.parse(Buffer.from(bytes).toString())));
      void stream.ended.then(() => reject(new Error("route closed")));
    });
    await stream.write(Buffer.from(id));
    return await reply;
  } finally { route.close(); }
}

function identity(path: string, work: Work): Receipt | undefined {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isDirectory() || stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o777n) !== 0o700n) return;
  return { ...work, device: String(stat.dev), inode: String(stat.ino), birth: String(stat.birthtimeNs), uid: String(stat.uid) };
}

// Single synchronous handler per fixture host. A claim with no recorded identity
// never authorizes adoption of an existing destination.
function scratch(root: string, work: Work, verifyOnly = false): Receipt | undefined {
  const file = join(root, work.id + ".claim");
  const dest = join(root, work.id);
  const stage = join(root, work.id + ".pending");
  const record = join(root, work.id + ".receipt");
  const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
  if (!exists(file)) {
    if (verifyOnly || exists(dest) || exists(stage) || exists(record)) return;
    writeFileSync(file, work.digest, { flag: "wx" });
  }
  if (readFileSync(file, "utf8") !== work.digest) return;
  if (!exists(record)) {
    if (verifyOnly || exists(dest)) return;
    if (!exists(stage)) mkdirSync(stage, { mode: 0o700 });
    const candidate = identity(stage, work);
    if (!candidate) return;
    writeFileSync(record, JSON.stringify(candidate), { flag: "wx" });
  }
  const saved: Receipt = JSON.parse(readFileSync(record, "utf8"));
  if (!verifyOnly && !exists(dest) && equal(identity(stage, work), saved)) renameSync(stage, dest);
  return equal(identity(dest, work), saved) ? saved : undefined;
}

export function fixture(root: string, placement: Placement, owners: Record<Host, string>) {
  const ledger = join(root, "home.jsonl");
  const append = (line: unknown) => appendFileSync(ledger, JSON.stringify(line) + "\n");
  const lines = () => readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map(s => JSON.parse(s));
  appendFileSync(ledger, "");
  for (const host of ["local", "linked"]) mkdirSync(join(root, host), { recursive: true, mode: 0o700 });
  const history = (id: string): Event[] => lines().filter(e => e.kind === "work" && e.work.id === id);
  function emit(work: Work, state: string, by: string, receipt?: Receipt): Result {
    const t = new Date().toISOString();
    append({ kind: "work", work, t, by, state, receipt });
    append({ kind: "msg", t, by, id: randomUUID(), from: "work/hub", cls: "fold", text: work.id + " " + state });
    return { state, receipt };
  }
  function current(work: Work) {
    return work.actor === placement.actor && work.mission === placement.mission && work.project === placement.project
      && work.target === placement.target && work.generation === placement.generation;
  }
  function request(actor: string, input: Input) {
    if (actor !== placement.actor || input.project !== placement.project) throw Error("unknown requester or project");
    const { id, operation, project, priority } = input;
    if (!equal(input, { id, operation, project, priority }) || typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id)
      || operation !== "scratch" || !Number.isInteger(priority) || priority < 0 || priority > 4) throw Error("invalid request");
    const payload = { ...placement, id, operation, priority };
    const work = { ...payload, digest: hash(payload) };
    const first = history(id)[0];
    if (first && !equal(first.work, work)) throw Error("request ID conflict");
    if (!first) emit(work, "awaiting owner", actor);
    return work;
  }
  function decide(owner: string, work: Work, approve: boolean) {
    const events = history(work.id);
    if (!equal(events[0]?.work, work) || !current(work) || owners[work.target] !== owner) throw Error("unauthorized decision");
    if (events.some(e => ["approved", "declined"].includes(e.state))) throw Error("already decided");
    emit(work, approve ? "approved" : "declined", owner);
  }
  const approved = (work: Work) => history(work.id).some(e =>
    e.state === "approved" && e.by === owners[work.target] && equal(e.work, work));
  const faults = { offline: false, wrongHost: false, loseReply: false };
  async function route(work: Work, action: (host: Host) => Result): Promise<Result> {
    if (faults.offline) return { state: "host offline" };
    const host = faults.wrongHost ? (work.target === "local" ? "linked" : "local") : work.target;
    const handle = (key: string): Result => {
      if (host !== work.target || key !== work.id) return { state: "wrong host" };
      if (!current(work) || !approved(work)) return { state: "placement or approval changed" };
      return action(host);
    };
    return host === "linked" ? linked(work.id, handle) : handle(work.id);
  }
  async function dispatch(id: string): Promise<Result> {
    const events = history(id);
    const work = events[0]?.work;
    if (!work) throw Error("unknown request");
    if (!approved(work)) return { state: events.at(-1)!.state };
    const result = await route(work, host => {
      if (history(id).at(-1)?.state !== "done") emit(work, "in progress", host);
      const receipt = scratch(join(root, host), work);
      return receipt ? { state: "done", receipt } : { state: "directory conflict" };
    });
    if (faults.loseReply) throw Error("lost reply");
    const last = history(id).at(-1)!;
    if (last.state === "done" && equal(last.receipt, result.receipt)) return result;
    return emit(work, result.state, result.receipt ? work.target : "home", result.receipt);
  }
  async function verify(actor: string, receipt: Receipt) {
    const work = history(receipt.id)[0]?.work;
    if (!work || actor !== work.actor) return false;
    const check = await route(work, host => ({
      state: "checked", receipt: scratch(join(root, host), work, true),
    }));
    return equal(receipt, check.receipt);
  }
  return { request, decide, dispatch, verify, history, lines, faults };
}
