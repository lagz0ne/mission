// The app's list of hosts while a read, a remove, an add and a turn cross on the wire (app/src/paseo/hosts.ts). The ops run
// as shipped: each stops at its await until the answer lands, and the others go on.
// Bounds: 1 host at the start, 1 added; each op once.
// Leaves out: answers that fail; a second read; answers out of order. Paseo's daemon (0.22.3) lists from memory and answers
// at once, on one socket, so an answer lands in the order asked. Let `land` take any answer and pageIsTrue fails: a read
// answered before a remove, landing after it, brings the removed host back.
import { addHost, dropHost, loadHosts, turnHost } from "../../app/src/paseo/hosts.ts";
import { wired } from "../op.ts";

type Host = { registrationId: string; status: string };
/** A call as the app asked it: the daemon does what its arguments say, not what the model thinks was meant. */
type Call =
  | { method: "listHosts"; args: [] }
  | { method: "addHost"; args: [{ connection: string }] }
  | { method: "updateHost"; args: [string, { enabled: boolean }] }
  | { method: "removeHost"; args: [string] };
type Asked = { call: Call; answer: unknown; served: boolean; settle: (answer: unknown) => void };

let daemon: Host[] = [{ registrationId: "h1", status: "online" }];
let list = { state: "idle", self: "", hosts: [] as Host[], error: "" };
let wire: Asked[] = [];
let did: string[] = [];

const given = {
  list: { get: () => list, set: (next: typeof list): void => { list = next; } },
  call: { run: ({ input }: { input: Call }) => new Promise((settle) => { wire = [...wire, { call: input, answer: null, served: false, settle }]; }) },
};
const read = wired<object, unknown>(loadHosts, given), drop = wired<object, unknown>(dropHost, given);
const connect = wired<object, unknown>(addHost, given), turn = wired<object, unknown>(turnHost, given);

const once = (what: string): boolean => { if (did.includes(what)) return false; did = [...did, what].sort(); return true; };
export const load = (): void => { if (once("load")) void read({}); };
export const remove = (): void => { if (once("remove")) void drop({ registration: "h1" }); };
export const add = (): void => { if (once("add")) void connect({ connection: "ssh://h2", label: "" }); };
export const turnOff = (): void => { if (once("turn") && daemon.some((h) => h.registrationId === "h1")) void turn({ registration: "h1", on: false }); };

/** The daemon does the oldest call it has not done. */
export const serve = (): void => {
  const at = wire.findIndex((x) => !x.served), asked = wire[at];
  if (asked === undefined) return;
  const { call } = asked;
  const answer = (): unknown => {
    switch (call.method) {
      case "listHosts": return { kind: "done", value: { self: { label: "me" }, hosts: daemon } };
      case "removeHost": {
        const [id] = call.args;
        daemon = daemon.filter((h) => h.registrationId !== id);
        return { kind: "done", value: null };
      }
      case "addHost": {
        const added = { registrationId: call.args[0].connection.slice("ssh://".length), status: "online" };
        daemon = [...daemon, added];
        return { kind: "done", value: added };
      }
      case "updateHost": {
        const [id, { enabled }] = call.args, turned = { registrationId: id, status: enabled ? "online" : "disabled" };
        if (!daemon.some((h) => h.registrationId === id)) return { kind: "failed", error: "gone" };
        daemon = daemon.map((h) => (h.registrationId === id ? turned : h));
        return { kind: "done", value: turned };
      }
    }
  };
  const said = answer();
  wire = wire.map((x, i) => (i === at ? { ...x, served: true, answer: said } : x));
};

/** The oldest answer lands in the app. */
export const land = (): void => {
  const [first, ...rest] = wire;
  if (first === undefined || !first.served) return;
  wire = rest;
  first.settle(first.answer);
};

const shown = (hosts: readonly Host[]): string => hosts.map((h) => h.registrationId + h.status).sort().join();

/** Rule: a read whose answer landed is over: the list does not stay loading. */
export const readEnds = (): boolean => !did.includes("load") || wire.some((x) => x.call.method === "listHosts") || list.state === "done";

/** Rule: once the list was read and no answer is out, it is the daemon's own. */
export const pageIsTrue = (): boolean => list.state !== "done" || wire.length > 0 || shown(list.hosts) === shown(daemon);
