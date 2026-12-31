// Standalone loopback bridge. One process owns the queue and the per-login block markers.
import { createHash, X509Certificate } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  futimesSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { LAYER, locked, privateDir, PROXY, random, save, valid } from "./common.ts";
import { type Asked, recorder } from "./outcomes.ts";

// React Native contributes a different signal type to Request and fetch in the
// full project. This file runs in Bun, where both factories produce request signals.
declare const AbortSignal: {
  timeout(ms: number): Request["signal"];
  any(signals: (Request["signal"] | AbortController["signal"])[]): Request["signal"];
};

type Login = { name: string; provider: string };
type Route = { project: string; mission: string; role: string; login: string; models: string[] };
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
/** A row of what may be lost: limits, usage and alerts. A full disk must not take the answer or the record of a request. */
function append(d: string, file: string, row: object) {
  try {
    appendFileSync(join(d, file + ".jsonl"), JSON.stringify({ time: new Date().toISOString(), ...row }) + "\n", { mode: 0o600 });
  } catch {
    console.error(file + "-not-saved");
  }
}
const read = (path: string) => readFileSync(path, "utf8");
const block = (d: string, login: string) => join(d, "blocked", valid(login).toLowerCase());
const routePath = (d: string, agent: string) => join(d, "agents", valid(agent));
/* Whether a login may be used is kept beside that folder, in the kit itself:
 *   block-<login>                 b or c, blocked or clear. A clear that has begun and is not complete leaves b? or c?.
 *                                 Nothing else than a c alone means clear, also no file at all.
 *   pending-<login>.<owner>.<id>  one request at the proxy: w while it waits, then d for done, or 1 or 3 for a refusal
 *                                 with 401 or 403. Its layer has the file open as long as the request waits.
 * A login is in doubt with a c?, or with a note that is not d and has no waiting request in this layer.
 *
 * The order of a request: look, put the note there whole, look again, go on, write the answer into the open note.
 * The order of a clear: read the notes, say b?, remove the marker and the refusals and doubts that it read, get both
 * folders on the disk, say c?, get that on the disk, cut the ? off. The clear is complete with that cut, never before. So
 * - a clear removes only what was there when it read. The note of a request that waits or comes later stays, whole, and
 *   counts by its own answer. It is a doubt when nobody saw the answer or it could not be written.
 * - an error, or its death, at any moment before the cut leaves the login stopped, and nothing has to be written for that.
 *   Whether the clear still runs does not matter. The same command starts over.
 * - no request goes on across a clear that is not complete: it finds the login stopped when it looks again.
 * - a power cut right after the cut can leave the c? at most. Then the login is stopped, and the same command starts over. */
const statePath = (d: string, login: string) => join(d, "block-" + valid(login).toLowerCase());
type Note = { file: string; waits: boolean; text: string };
const missing = (error: unknown) => ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code!);
/** What this gives, or the other value when the file or the process is not there. Any other error stays one. */
function orElse<T, U>(other: U, get: () => T) {
  try {
    return get();
  } catch (error) {
    if (missing(error)) return other;
    throw error;
  }
}
/** Over what is there, in one short write: a cut leaves the old text or the new one. */
function put(fd: number, text: string) {
  writeSync(fd, text, 0);
  ftruncateSync(fd, text.length);
  // A done that a power cut takes back leaves a doubt, never a use.
  if (text !== "d") fsyncSync(fd);
}
/** New and removed names are on the disk too. */
function syncFolder(d: string) {
  const fd = openSync(d, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
/** The state, or nothing when it says nothing sure. It must be writable too, or nobody could block the login. */
function stateOf(d: string, login: string) {
  const fd = orElse(null, () => openSync(statePath(d, login), "r+"));
  if (fd === null) return "";
  try {
    const text = readFileSync(fd, "utf8");
    return text === "c" ? "c" : text === "b" || text === "b?" ? "b" : "";
  } finally {
    closeSync(fd);
  }
}
function setState(d: string, login: string, state: "b" | "c") {
  const fd = openSync(statePath(d, login), constants.O_RDWR | constants.O_CREAT, 0o600);
  try {
    put(fd, state);
  } finally {
    closeSync(fd);
  }
}
/** When this process began, or nothing when it is gone. With its number that names it, also when the number is used again. */
const born = (pid: number | string) =>
  orElse("", () => {
    const stat = read("/proc/" + pid + "/stat"),
      fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return ["Z", "X"].includes(fields[0]!) ? "" : fields[19]!;
  });
/** Whether the layer that made this note still has it open for writing. It closes it only after the answer is written or
 * lost. The same layer also reads notes, and one that is only read says nothing of a request. */
function waiting(d: string, file: string) {
  const [, pid, began] = /\.(\d+)-(\d+)\.[0-9a-f]{64}$/.exec(file) ?? [];
  if (!pid || born(pid) !== began) return false;
  return orElse(false, () => {
    const note = statSync(join(d, file)),
      fds = "/proc/" + pid + "/fd";
    return readdirSync(fds).some((n) =>
      orElse(false, () => {
        const { ino, dev } = statSync(join(fds, n));
        if (ino !== note.ino || dev !== note.dev) return false;
        // The number can be another file by now, so its rights and its file come from one reading.
        const info = read("/proc/" + pid + "/fdinfo/" + n),
          of = /^ino:\s*(\d+)/m.exec(info)?.[1];
        return (parseInt(/^flags:\s*(\d+)/m.exec(info)![1]!, 8) & 3) !== constants.O_RDONLY && (!of || Number(of) === ino);
      }),
    );
  });
}
/** The notes of this login. The text is read after the look at the request, so a request that is over has its last one. */
function notesOf(d: string, login: string, look = false) {
  const start = "pending-" + valid(login).toLowerCase() + ".";
  return readdirSync(d)
    .filter((file) => file.startsWith(start))
    .flatMap((file) => orElse([], (): Note[] => [{ file, waits: look && waiting(d, file), text: read(join(d, file)) }]));
}
const refusal = (n: Note) => n.text === "1" || n.text === "3";
/** Whether this login has a marker in the folder. An error means that nobody knows: the folder is gone, or this account
 * cannot list it or look inside. A plain check of the marker would call that absent. */
function marked(d: string, login: string) {
  const marker = block(d, login);
  lstatSync(marker, { throwIfNoEntry: false });
  return readdirSync(dirname(marker)).includes(basename(marker));
}
/** True for a clear login, false for a blocked one. An error means that nobody knows. `mine` are the notes of this layer
 * whose requests wait or ended well. */
function look(d: string, login: string, mine: Set<string>) {
  const notes = notesOf(d, login);
  if (notes.some(refusal) || marked(d, login)) return false;
  const state = stateOf(d, login);
  if (state === "b") return false;
  if (!state || notes.some((n) => n.text !== "d" && !mine.has(n.file))) throw Error("Unknown block state.");
  return true;
}
/** Lets one request of a clear login go on: its note, open for writing. Null for a blocked login. An error means that
 * nobody knows, or that the request could not be noted. */
function admit(d: string, login: string, mine: Set<string>, owner: string) {
  if (!look(d, login, mine)) return null;
  const id = random(),
    file = "pending-" + valid(login).toLowerCase() + "." + owner + "." + id,
    fresh = join(d, "note-" + id),
    fd = openSync(fresh, "wx+", 0o600);
  try {
    put(fd, "w");
    renameSync(fresh, join(d, file));
    syncFolder(d);
    mine.add(file);
    if (!look(d, login, mine)) throw Error("The block state changed.");
    return { file, fd };
  } catch (error) {
    // It did not go on, so it is done. A note that cannot even say so stays a doubt.
    mine.delete(file);
    try {
      put(fd, "d");
      for (const name of [fresh, join(d, file)]) rmSync(name, { force: true });
    } finally {
      closeSync(fd);
    }
    throw error;
  }
}
/** Whether a refusal of this login is the first since the last clear. In doubt it is. */
function isNews(d: string, login: string) {
  try {
    return !notesOf(d, login).some(refusal) && stateOf(d, login) !== "b";
  } catch {
    return true;
  }
}
/** Moves what a note or a marker says into the state. Under the operator's lock, and from what is on the disk by then:
 * so it never undoes a clear. */
function settle(d: string, login: string) {
  const refused = notesOf(d, login).filter(refusal);
  if (!refused.length && !marked(d, login)) return;
  setState(d, login, "b");
  syncFolder(d);
  try {
    if (refused[0]) writeFileSync(block(d, login), "40" + refused[0].text, { mode: 0o600, flag: "wx" });
  } catch {
    /* It is there already, or the folder is not in order. The state says it. */
  }
  for (const { file } of refused) rmSync(join(d, file), { force: true });
}
/** Only the operator clears, under the lock. See the order above. */
export function clearBlock(d: string, login: string) {
  const known = [...loginsOf(d)].some((l) => l.toLowerCase() === valid(login).toLowerCase());
  const marker = marked(d, login),
    notes = notesOf(d, login, true);
  if (!known && !marker) throw Error("No login " + login + ".");
  if (!marker && stateOf(d, login) === "c" && notes.every((n) => n.text === "d"))
    throw Error("No block for " + login + ".");
  // Open from here on: after the folders are on the disk, nothing in them is needed any more.
  const state = openSync(statePath(d, login), constants.O_RDWR | constants.O_CREAT, 0o600);
  try {
    put(state, "b?");
    rmSync(block(d, login), { force: true });
    syncFolder(dirname(block(d, login)));
    for (const n of notes) if (n.text !== "w" || !n.waits) rmSync(join(d, n.file), { force: true });
    syncFolder(d);
    writeSync(state, "c", 0);
    fsyncSync(state);
    try {
      ftruncateSync(state, 1);
    } catch (error) {
      // Only the file tells whether the clear is complete, and so does the answer.
      if (stateOf(d, login) !== "c") throw error;
    }
  } finally {
    try {
      closeSync(state);
    } catch {
      /* It closes anyway, and what counts is in the file. */
    }
  }
}
const keyPath = (d: string, key: string) => join(d, "keys", digest(key));
// Named by the hash of the ticket, not by the agent: what acts on one ticket can never touch the next one of that name.
const ticketPath = (d: string, hash: string) => join(d, "tickets", hash);
const hashed = /^[a-f0-9]{64}$/;
function checkLogins(logins: Login[]) {
  if (!Array.isArray(logins) || !logins.length || logins.some((l) => l.provider !== "codex"))
    throw Error("Codex only. Claude logins are refused.");
  const names = logins.map((l) => valid(l.name));
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw Error("Each login needs a distinct prefix.");
  return new Set(names);
}
export const loginsOf = (d: string) => checkLogins(JSON.parse(read(join(d, "logins.json"))));
export function setup(d: string, logins: Login[]) {
  checkLogins(logins);
  privateDir(d);
  // Only a login that is new here starts clear. For one that was here before, a lost state stays unknown.
  const before = existsSync(join(d, "logins.json")) ? [...loginsOf(d)].map((l) => l.toLowerCase()) : [];
  for (const sub of ["agents", "keys", "tickets", "blocked", "auth", "stage"]) privateDir(join(d, sub));
  for (const key of ["internal", "management"]) {
    const file = join(d, key);
    if (!existsSync(file)) writeFileSync(file, random(), { mode: 0o600, flag: "wx" });
  }
  for (const { name } of logins)
    if (!before.includes(name.toLowerCase()) && !existsSync(statePath(d, name))) setState(d, name, "c");
  save(join(d, "logins.json"), JSON.stringify(logins));
}
function checked(d: string, r: Route) {
  if (!["manager", "lead", "reviewer", "doer"].includes(r.role)) throw Error("Unknown role.");
  if (r.login !== "" && !loginsOf(d).has(r.login)) throw Error("Unknown Codex login.");
  if (
    !Array.isArray(r.models) ||
    !r.models.length ||
    r.models.some((m) => typeof m !== "string" || !/^(gpt-|codex-)[a-zA-Z0-9._-]+$/.test(m))
  )
    throw Error("Expected an explicit list of Codex models.");
  return { project: valid(r.project), mission: valid(r.mission), role: r.role, login: r.login, models: r.models };
}
export function setRoute(d: string, agent: string, route: Route) {
  const path = routePath(d, agent);
  const prior = existsSync(path) ? JSON.parse(read(path)) : null;
  const current = checked(d, route);
  if (prior && (prior.role !== current.role || prior.project !== current.project || prior.mission !== current.mission))
    throw Error("End the old agent key before changing its assignment.");
  save(path, JSON.stringify({ ...current, id: prior?.id ?? random() }));
}
/** One ticket of one assignment, as it was when it was checked. Nothing below looks the agent's name up again. */
type Granted = { agent: string; id: string; ticket: string };
/** A file of ours, or null when there is none. One that cannot be read is an error: it may still be there. */
function found<T>(path: string) {
  try {
    return JSON.parse(read(path)) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
/** The assignment of this ticket, or null when they are not valid together. The route is read once, and what is returned is
 * what was checked. The ticket is looked for after that. It was made before `g` was read, and it never comes back once
 * it is gone. So a ticket that is there now was also there at the moment of the route: that is the moment they share.
 * The other way round, the operator could end the ticket and then change the login in between. */
function live(d: string, g: Granted) {
  const route = found<Route & { id: string }>(routePath(d, g.agent));
  if (!g.id || route?.id !== g.id) return null;
  const saved = found<Granted>(ticketPath(d, g.ticket));
  return saved?.agent === g.agent && saved.id === g.id ? route : null;
}
/** What a ticket opens, or null. A session key opens nothing. */
export function verify(d: string, ticket: string | null): Granted | null {
  const hash = digest(ticket ?? ""),
    saved = found<Granted>(ticketPath(d, hash));
  if (!saved) return null;
  const g = { agent: saved.agent, id: saved.id, ticket: hash };
  return live(d, g) ? g : null;
}
// Only the caller receives the plaintext. Each process of an agent has a key of its own: Paseo starts a second
// app-server to list the models, and that one must not end the key of the turn that runs.
export function issue(d: string, g: Granted) {
  const key = g.agent + "." + random();
  save(keyPath(d, key), JSON.stringify(g));
  return key;
}
export const expire = (d: string, key: string) => rmSync(keyPath(d, key), { force: true });
/** Ends a ticket. That one step ends its sessions too: a session works only while its ticket is there. */
export function release(d: string, { ticket }: Pick<Granted, "ticket">) {
  rmSync(ticketPath(d, ticket), { force: true });
  sweep(d);
}
/** Removes the files of sessions whose ticket is gone. They are dead already, so a failure here changes nothing. */
function sweep(d: string) {
  try {
    for (const f of readdirSync(join(d, "keys")).filter((f) => hashed.test(f))) {
      // A concurrent builder can close its own session while we walk the directory.
      const g = found<Granted>(join(d, "keys", f));
      if (g && !found(ticketPath(d, String(g.ticket)))) rmSync(join(d, "keys", f), { force: true });
    }
  } catch {
    console.error("old-sessions-not-removed");
  }
}
function revoke(d: string, agent: string) {
  const own = readdirSync(join(d, "tickets")).filter((f) => hashed.test(f) && found<Granted>(ticketPath(d, f))?.agent === agent);
  for (const ticket of own) rmSync(ticketPath(d, ticket), { force: true });
  return own.length > 0;
}
/** The place of the next grant in the order of all grants of this kit. It always goes up: past the last one when the clock
 * stands still or goes back, and past an earlier kit when this one is new. The operator's lock makes it one at a time. */
function next(d: string) {
  const path = join(d, "order"),
    last = found<unknown>(path) ?? 0;
  if (typeof last !== "number" || !Number.isSafeInteger(last) || last < 0) throw Error("The file order is damaged. No grant was made.");
  const order = Math.max(last + 1, Date.now());
  save(path, String(order));
  return order;
}
// What the builder's launcher holds for one assignment. The operator hands it over once. Only its hash stays here,
// in a file of its own: a builder that gives it up never writes a route. It takes the place of the one before, whose
// sessions end.
export function grant(d: string, agent: string, port = LAYER) {
  const { id } = JSON.parse(read(routePath(d, agent)));
  const ticket = agent + "." + random(),
    ca = read(join(d, "layer-ca.pem")),
    order = next(d);
  revoke(d, agent);
  save(ticketPath(d, digest(ticket)), JSON.stringify({ agent, id }));
  sweep(d);
  return { agent, owner: statSync(d).uid, port, ca, ticket, order };
}
// Without its route no key or ticket works, also when the same name gets a route again: that one has a new id.
// One that was cut short after the route went is run again: it ends what is left.
export function end(d: string, agent: string) {
  let known = true;
  try {
    rmSync(routePath(d, agent));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    known = false;
  }
  if (!revoke(d, agent) && !known) throw Error("No assignment " + agent + ".");
  sweep(d);
}
function bearer(headers: Headers) {
  if (
    [
      "x-api-key",
      "api-key",
      "x-goog-api-key",
      "proxy-authorization",
      "x-auth-token",
      "cookie",
      "x-management-key",
      "x-local-password",
    ].some((k) => headers.has(k))
  )
    return null;
  return /^Bearer ([a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.[a-f0-9]{64})$/i.exec(headers.get("authorization") ?? "")?.[1] ?? null;
}
/** The route of this session and its profile, at one moment when the session, its ticket and the assignment were all
 * valid. Whatever cannot be read or does not agree gives null. */
function lookup(d: string, key: string | null) {
  if (!key) return null;
  try {
    const g = JSON.parse(read(keyPath(d, key))) as Granted,
      route = live(d, g);
    // As with the ticket: a session that is still there was there at the moment of the route.
    return route && found(keyPath(d, key)) ? { ...checked(d, route), profile: g.agent } : null;
  } catch {
    return null;
  }
}
// All that a builder can ask of the services. Routes, blocks, logins and counts have no call here.
function builderCall(d: string, call: string, token: string | null, stateFor: (login: string) => object) {
  const done = () => new Response(null, { status: 204 });
  if (call === "close") {
    if (!token || !found(keyPath(d, token))) return local(401, "unauthorized");
    expire(d, token);
    return done();
  }
  const g = verify(d, token);
  if (!g) return local(401, "unauthorized");
  if (call === "end") {
    release(d, g);
    return done();
  }
  if (call === "check") {
    // The assignment of this ticket only. Whoever has the name now is none of its business.
    const route = live(d, g);
    if (!route) return local(401, "unauthorized");
    // Its login can be off the list by now. That is a state, and no reason to give no answer.
    const { login: _, ...assignment } = checked(d, { ...route, login: "" });
    return Response.json({ ...assignment, ...stateFor(route.login) }, { headers: { "cache-control": "no-store" } });
  }
  const key = issue(d, g);
  // The operator can end or replace the grant while the key is written. The key is dead then: say so.
  if (live(d, g)) return Response.json({ key }, { headers: { "cache-control": "no-store" } });
  expire(d, key);
  return local(401, "unauthorized");
}
const local = (code: number, mark: string) =>
  Response.json({ error: { type: mark, message: "Mission " + mark } }, { status: code, headers: { "x-mission": mark } });
const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const limitField =
  /^(?:retry-after|x-codex-(?:primary|secondary)-(?:used-percent|reset-at|reset-after-seconds|window-minutes)|x-ratelimit-(?:limit|remaining|reset)-(?:requests|tokens))$/;
const trace = /(?:^|-)([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;

/* full-<login> in the kit holds the moment, in ms, until which the provider said that this login takes no more. Without the
 * file nothing of that kind was said. Only an answer with a trace counts, as the provider gave that one. It is full
 * - with a window of its limits at 100 %, until the reset of that window;
 * - with a 429, until the latest reset in it, or for an hour when it has none.
 * The next such word takes the place of the one before. A good answer with all its windows below 100 % ends it, and so does
 * the time. An answer that says nothing about limits changes nothing. No request is refused for it. */
const HOUR = 3_600_000,
  // How far a clock is set back without a word on it.
  SLACK = 5 * 60_000;
const fullPath = (d: string, login: string) => join(d, "full-" + valid(login).toLowerCase());
/** That moment, or 0, and when it was heard: that is the time of the file. */
type Word = { until: number; heard: number };
/** An error means that nobody knows. */
function readFull(d: string, login: string): Word {
  const path = fullPath(d, login),
    text = orElse("", () => read(path) || "empty");
  if (!text) return { until: 0, heard: 0 };
  if (!/^\d{13}$/.test(text)) throw Error("Unknown full state.");
  return { until: Number(text), heard: statSync(path).mtimeMs };
}
/** Whole, and on the disk with its name. */
function saveFull(d: string, login: string, { until, heard }: Word) {
  const path = fullPath(d, login);
  if (!until) {
    rmSync(path, { force: true });
    return syncFolder(d);
  }
  const fresh = join(d, "note-" + random());
  try {
    const fd = openSync(fresh, "wx", 0o600);
    try {
      writeFileSync(fd, String(until));
      futimesSync(fd, heard / 1000, heard / 1000);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(fresh, path);
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
  syncFolder(d);
}
type Field = (name: string) => unknown;
const numeric = (v: unknown) => (typeof v === "number" || (typeof v === "string" && /^\d{1,15}(?:\.\d+)?$/.test(v)) ? Number(v) : NaN);
/** A reset that the provider gave, as a moment in seconds or as seconds from now. 0 when it is none, is over or makes no sense. */
function resetOf(at: unknown, after: unknown) {
  const now = Date.now(),
    t = Math.ceil(Number.isNaN(numeric(at)) ? now + numeric(after) * 1000 : numeric(at) * 1000);
  return t > now && t < now + 366 * 24 * HOUR ? t : 0;
}
/** The windows of an answer: whether it has any, whether all are below 100 %, and the latest reset of those that are not. */
function windowsOf(field: Field) {
  const all = ["primary", "secondary"]
    .map((w) => "x-codex-" + w + "-")
    .map((w) => ({ used: numeric(field(w + "used-percent")), reset: resetOf(field(w + "reset-at"), field(w + "reset-after-seconds")) }))
    .filter((w) => !Number.isNaN(w.used));
  return { free: all.length > 0 && all.every((w) => w.used < 100), until: Math.max(0, ...all.filter((w) => w.used >= 100).map((w) => w.reset)) };
}
function fullness(d: string) {
  // What the disk does not have yet.
  const unsaved = new Map<string, Word>(),
    // The last answer of each login that said something. What comes late from an earlier one does not count.
    last = new Map<string, object>();
  const flush = () => {
    for (const [login, word] of unsaved)
      try {
        saveFull(d, login, word);
        unsaved.delete(login);
      } catch {
        console.error("full-not-saved");
      }
  };
  const known = (login: string) => {
    const { until, heard } = unsaved.get(login) ?? readFull(d, login),
      now = Date.now(),
      lasted = until - heard;
    if (heard <= now + SLACK) return until;
    // Heard later than now: the clock was ahead, or it went back. Most resets were counted from that clock, by us or by
    // the proxy, so only how long it lasted means anything. A short one is taken for over, as nobody knows how old it is.
    // A long one lasts that long from now at most. When that is too short, the next 429 says it again.
    const right = lasted > HOUR + SLACK ? Math.min(until, now + lasted) : 0;
    unsaved.set(login, { until: right, heard: now });
    return right;
  };
  const set = (login: string, until: number) => {
    try {
      if (known(login) === until) return flush();
    } catch {
      /* This word takes its place. */
    }
    unsaved.set(login, { until, heard: Date.now() });
    flush();
  };
  return {
    /** Until when it is full, or 0. An error means that nobody knows. */
    until(login: string) {
      try {
        const until = known(login);
        return until > Date.now() ? until : 0;
      } finally {
        flush();
      }
    },
    /** Takes the headers of a traced answer. The proxy takes the windows out of a 429, and puts a retry-after of its own in.
     * So it gives what takes the rest of a 429: its body, and later the provider's own headers from the queue. */
    heard(login: string, status: number, headers: Headers) {
      const me = {},
        { free, until } = windowsOf((name) => headers.get(name)),
        full = status === 429;
      if (!full && !until && !(free && status >= 200 && status < 300)) return;
      last.set(login, me);
      let given = until;
      const more = (reset: number) => {
        if (reset <= given || last.get(login) !== me) return;
        given = reset;
        set(login, reset);
      };
      if (until || !full) set(login, until);
      else {
        let before = 0;
        try {
          before = known(login);
        } catch {
          /* This word takes its place. */
        }
        set(login, Math.max(before, Date.now() + HOUR));
      }
      if (!full) return;
      let text = "";
      return {
        body(part: string) {
          if (text.length > 65536) return;
          text += part;
          try {
            const error = JSON.parse(text)?.error;
            more(resetOf(error?.resets_at, error?.resets_in_seconds));
          } catch {
            /* Not whole yet, or no JSON. */
          }
        },
        queue(limits: Record<string, number>) {
          more(windowsOf((name) => limits[name]).until || (given ? 0 : resetOf(undefined, limits["retry-after"])));
        },
      };
    },
  };
}

// The queue contains upstream secrets. Keep only correlated numeric limit fields.
function queueReader(d: string, base: string, tls: BunFetchRequestInitTLS) {
  type Told = ((limits: Record<string, number>) => void) | undefined;
  const waiting = new Map<string, { login: string; until: number; told: Told }>();
  // A single pop can cover streams that have yet to finish. Bound the sanitized
  // look-ahead by both time and count. Never keep a queue row or its source.
  type Reading = Record<string, number> | "unknown";
  const early = new Map<string, { limits: Reading; until: number }>();
  const auth = "Bearer " + read(join(d, "management"));
  let running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (waiting.size) {
        try {
          const res = await fetch(base + "/v0/management/usage-queue?count=128", {
            headers: { Authorization: auth },
            redirect: "error",
            tls,
            signal: AbortSignal.timeout(2500),
          });
          if (res.ok)
            for (const row of (await res.json()) as { trace_id: string; response_headers?: Record<string, string[]> }[]) {
              const id = row.trace_id,
                item = waiting.get(id);
              if (typeof id !== "string" || id.length !== 36 || !trace.test(id)) continue;
              const limits: Record<string, number> = {};
              for (const [key, values] of Object.entries(row.response_headers ?? {})) {
                const k = key.toLowerCase(),
                  v = values?.[0];
                if (limitField.test(k) && typeof v === "string" && /^\d{1,15}(?:\.\d+)?$/.test(v)) limits[k] = Number(v);
              }
              const reading = Object.keys(limits).length ? limits : "unknown";
              if (item) {
                append(d, "limits", { login: item.login, trace: id, limits: reading });
                if (reading !== "unknown") item.told?.(reading);
                waiting.delete(id);
              } else {
                for (const [key, entry] of early) {
                  if (early.size < 256 && entry.until > Date.now()) break;
                  early.delete(key);
                }
                early.set(id, { limits: reading, until: Date.now() + 60000 });
              }
            }
        } catch {
          /* A missing record never proves a limit. */
        }
        for (const [id, item] of waiting)
          if (Date.now() >= item.until) {
            append(d, "limits", { login: item.login, trace: id, limits: "unknown" });
            waiting.delete(id);
          }
        if (waiting.size) await Bun.sleep(300);
      }
    } finally {
      running = false;
    }
  }
  return (login: string, id: string | undefined, told?: Told) => {
    if (!id) return append(d, "limits", { login, limits: "unknown" });
    const found = early.get(id);
    early.delete(id);
    if (found && found.until > Date.now()) {
      append(d, "limits", { login, trace: id, limits: found.limits });
      if (found.limits !== "unknown") told?.(found.limits);
      return;
    }
    waiting.set(id, { login, until: Date.now() + 6000, told });
    void drain().catch(() => console.error("Cannot record limits."));
  };
}

export class CertificateError extends Error {}

function validity(service: "layer" | "proxy", { from, end }: { from: number; end: number }) {
  const now = Date.now();
  if (now < from) return service + "-certificate-not-yet-valid";
  if (now >= end) return service + "-certificate-expired";
  return "";
}

// Only fixed names and parsed dates reach the service journal.
export function certificates(d: string, service: "layer" | "proxy") {
  const load = (suffix: string) => {
    const name = service + suffix + ".pem";
    try {
      const pem = read(join(d, name));
      const cert = new X509Certificate(pem);
      const from = Date.parse(cert.validFrom);
      const end = Date.parse(cert.validTo);
      if (!Number.isFinite(from) || from >= end) throw new Error();
      console.error(name + " expires " + new Date(end).toISOString());
      return { pem, cert, from, end };
    } catch {
      throw new CertificateError("Missing or invalid certificate: " + name);
    }
  };
  const leaf = load(""),
    ca = load("-ca");
  const dates = { from: Math.max(leaf.from, ca.from), end: Math.min(leaf.end, ca.end) };
  const error = validity(service, dates);
  if (error) throw new CertificateError(error);
  return { leaf: leaf.pem, ca: ca.pem, pinned: leaf.cert.raw, ...dates };
}

// Allow the proxy to return an HTTP refusal until it starts streaming. After
// that its 15 s SSE comments count as progress even when the model is quiet.
export function start(d: string, port = LAYER, upstream = PROXY, deadlines = { firstMs: 600_000, idleMs: 60_000 }) {
  loginsOf(d);
  const base = "https://127.0.0.1:" + upstream,
    auth = "Bearer " + read(join(d, "internal"));
  const layer = certificates(d, "layer"),
    proxy = certificates(d, "proxy");
  const tls = {
    ca: proxy.ca,
    rejectUnauthorized: true,
    checkServerIdentity: (_host: string, peer: import("node:tls").PeerCertificate) =>
      proxy.pinned.equals(peer.raw) ? undefined : Error("Unexpected proxy certificate."),
  };
  const limits = queueReader(d, base, tls);
  // Notes of requests that have no answer yet. A new layer has none: what it finds then belongs to nobody.
  const mine = new Set<string>(),
    owner = process.pid + "-" + born(process.pid);
  const settled = async (login: string) => {
    try {
      if (!isNews(d, login) && !notesOf(d, login).some(refusal)) return;
      await locked(d, () => settle(d, login), 2);
    } catch {
      console.error("block-not-saved");
    }
  };
  const fulls = fullness(d);
  /** Whether a new builder can start on this login, as far as the layer knows. */
  const stateFor = (login: string) => {
    if (!login) return { state: "no-route" };
    try {
      // No request can use a login that is not on the list, and the operator gives the profile another one in the same way.
      if (!loginsOf(d).has(login)) return { state: "no-route" };
      if (!look(d, login, mine)) return { state: "blocked" };
      const until = fulls.until(login);
      return until ? { state: "full", until: new Date(until).toISOString() } : { state: "ready" };
    } catch {
      return { state: "unknown" };
    }
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    tls: { key: read(join(d, "layer.key")), cert: layer.leaf },
    idleTimeout: 30,
    maxRequestBodySize: 32 * 1024 * 1024,
    error: () => local(500, "layer-error"),
    async fetch(req, server) {
      const url = new URL(req.url);
      const call = /^\/builder\/(launch|close|end|check)$/.exec(url.pathname)?.[1];
      if (call && req.method === "POST" && !url.search) return builderCall(d, call, bearer(req.headers), stateFor);
      if (req.method !== "POST" || url.pathname !== "/v1/responses" || req.headers.has("upgrade") || url.search)
        return local(404, "http-responses-only");
      const key = bearer(req.headers);
      // Read no body for a stranger.
      const before = lookup(d, key);
      if (!before) return local(401, "unauthorized");
      // From here on each request gets one outcome.
      const denied = ({ profile, login, project, mission, role }: Asked, code: number, mark: string) => {
        records.reject({ profile, login, project, mission, role }, mark);
        return local(code, mark);
      };
      let body;
      try {
        body = (await req.json()) as { model: string; stream: boolean; reasoning?: { effort?: string } };
      } catch {
        // The caller left before its request was here: there is none.
        return req.signal.aborted ? local(400, "bad-request") : denied(before, 400, "bad-request");
      }
      if (!body || body.stream !== true) return denied(before, 400, "stream-required");
      // The body can take long, and the operator can change things meanwhile. The request is let in here, at the moment
      // that lookup finds. The login, the block and the counts all use the route of that moment, and nothing waits
      // between here and the proxy. What the operator does later is for the next request.
      const route = lookup(d, key);
      if (!route) return denied(before, 401, "unauthorized");
      const { profile, login, project, mission, role } = route;
      if (!login) return denied(route, 503, "no-route");
      const model = body.model;
      if (!route.models.includes(model)) return denied(route, 403, "model-denied");
      const level = body.reasoning?.effort;
      const effort =
        typeof level === "string" && ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(level)
          ? level
          : null;
      const headers = new Headers({ authorization: auth, "content-type": "application/json", accept: "text/event-stream" });
      for (const k of [
        "user-agent",
        "originator",
        "session-id",
        "thread-id",
        "openai-beta",
        "x-client-request-id",
        "x-codex-turn-metadata",
        "x-codex-window-id",
      ]) {
        const value = req.headers.get(k);
        if (value) headers.set(k, value);
      }
      let note: ReturnType<typeof admit>;
      try {
        note = admit(d, login, mine, owner);
      } catch {
        console.error("block-state-unknown");
        return denied(route, 503, "block-state-unknown");
      }
      if (!note) {
        await settled(login);
        return denied(route, 403, "blocked");
      }
      const { file, fd } = note;
      /** The request has its answer. This goes into the open note, so it needs no right on any folder. */
      const answered = (text: "d" | "1" | "3") => {
        try {
          put(fd, text);
          mine.delete(file);
          if (text === "d") rmSync(join(d, file), { force: true });
        } catch {
          // An end that went well can be a doubt after a restart at most. A refusal that cannot be noted is one now.
          if (text !== "d") mine.delete(file);
        } finally {
          try {
            closeSync(fd);
          } catch {
            /* It closes anyway. What it says was written before. */
          }
        }
      };
      // Without a record it does not go on.
      let ended: ReturnType<typeof records.forward>;
      try {
        ended = records.forward({ profile, login, project, mission, role, model });
      } catch {
        answered("d");
        console.error("outcome-not-saved");
        return local(503, "outcome-not-saved");
      }
      server.timeout(req, 0);
      const timeout = new AbortController();
      const abort = () => timeout.abort();
      const failed = (code: number, mark: string) => {
        ended("failed", mark);
        return local(code, mark);
      };
      const failedStart = () => {
        if (req.signal.aborted && !timeout.signal.aborted) ended("cancelled");
        const error = validity("proxy", proxy);
        if (error) {
          console.error(error);
          return failed(503, error);
        }
        if (!timeout.signal.aborted) return failed(503, "proxy-down");
        console.error("proxy-first-byte-timeout");
        return failed(504, "proxy-first-byte-timeout");
      };
      const firstTimer = setTimeout(abort, deadlines.firstMs);
      let response;
      try {
        response = await fetch(base + "/v1/responses", {
          method: "POST",
          tls,
          headers,
          signal: AbortSignal.any([req.signal, timeout.signal]),
          timeout: false,
          redirect: "error",
          body: JSON.stringify({ ...body, model: login + "/" + model }),
        });
      } catch {
        answered("d");
        clearTimeout(firstTimer);
        return failedStart();
      }
      const { status } = response;
      const id = trace.exec(response.headers.get("x-cpa-trace-id") ?? "")?.[1];
      // The proxy names a trace once it has picked a login. Without one it refused the layer itself, and no login is to blame.
      const refused = (status === 401 || status === 403) && !!id;
      let news = false;
      if (refused) {
        news = isNews(d, login);
        answered(status === 401 ? "1" : "3");
        await settled(login);
      } else answered("d");
      // Without a trace it is the proxy's own word: it rests a login by rules of its own. That says nothing about the login.
      const word = id ? fulls.heard(login, status, response.headers) : undefined;
      if (!response.ok) {
        // No trace: the proxy had no login for it (not there, or resting after an error), so the provider never saw it.
        const reason = !id ? "proxy-refused" : refused ? "refused" : status === 429 ? "rate-limited" : "http-error";
        ended("failed", reason, status);
      }
      const out = new Headers();
      for (const [k, v] of response.headers)
        if (limitField.test(k) || k === "content-type" || k === "x-cpa-trace-id") out.set(k, v);
      if (status === 401 || status === 403) {
        if (!id) {
          clearTimeout(firstTimer);
          await response.body?.cancel();
          return local(502, "proxy-refused");
        }
        if (news) append(d, "alerts", { login, status, event: "blocked" });
        out.set("x-mission", "blocked");
      }
      if (status === 429) out.set("x-mission", "full");
      if (!response.body) {
        clearTimeout(firstTimer);
        ended("failed", "stream-cut", status);
        limits(login, id, word?.queue);
        return new Response(response.body, { status, headers: out });
      }

      // Forward bytes immediately. Only unfinished SSE lines are held for counting.
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      // Wait for one chunk before committing the HTTP status. Headers alone
      // do not prove that the proxy can deliver the start of the answer.
      let first;
      try {
        first = await reader.read();
        timeout.signal.throwIfAborted();
      } catch {
        limits(login, id, word?.queue);
        return failedStart();
      } finally {
        clearTimeout(firstTimer);
      }
      let tail = "",
        completed = false;
      const inspect = (line: string) => {
        if (!response.ok || completed || !line.startsWith("data:")) return;
        let event;
        try {
          event = JSON.parse(line.slice(5));
        } catch {
          return;
        }
        // The proxy turns the provider's response.failed, and a break of its stream, into an error event.
        if (event?.type === "response.failed" || event?.type === "error") ended("failed", "response-failed", status);
        if (event?.type !== "response.completed" && event?.type !== "response.incomplete") return;
        completed = true;
        ended(event.type === "response.completed" ? "completed" : "incomplete", undefined, status);
        const u = event.response?.usage;
        append(d, "usage", {
          login,
          project,
          mission,
          role,
          model,
          effort,
          trace: id,
          input: count(u?.input_tokens),
          output: count(u?.output_tokens),
          cached: count(u?.input_tokens_details?.cached_tokens),
        });
      };
      let pending: typeof first | undefined = first;
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            const timer = setTimeout(abort, deadlines.idleMs);
            try {
              const chunk = pending ?? (await reader.read());
              pending = undefined;
              timeout.signal.throwIfAborted();
              if (chunk.done) {
                inspect(tail + decoder.decode());
                ended("failed", "stream-cut", status);
                limits(login, id, word?.queue);
                controller.close();
                return;
              }
              controller.enqueue(chunk.value);
              const text = decoder.decode(chunk.value, { stream: true });
              word?.body(text);
              const lines = (tail + text).split("\n");
              tail = lines.pop() ?? "";
              for (const line of lines) inspect(line);
            } catch {
              if (timeout.signal.aborted) ended("failed", "proxy-idle-timeout", status);
              else if (req.signal.aborted) ended("cancelled", undefined, status);
              else ended("failed", "stream-cut", status);
              limits(login, id, word?.queue);
              if (timeout.signal.aborted) {
                // The status is already on the wire. End the SSE stream with a
                // distinct error and keep the same fixed mark in the journal.
                console.error("proxy-idle-timeout");
                if (response.ok) {
                  const error = { code: "proxy-idle-timeout", message: "Mission proxy-idle-timeout" };
                  const event = { type: "response.failed", response: { status: "failed", error } };
                  controller.enqueue(
                    new TextEncoder().encode("\n\nevent: response.failed\ndata: " + JSON.stringify(event) + "\n\n"),
                  );
                  controller.close();
                  return;
                }
              }
              controller.error(new Error("Stream interrupted."));
            } finally {
              clearTimeout(timer);
            }
          },
          cancel() {
            ended("cancelled", undefined, status);
            return reader.cancel();
          },
        }),
        { status, headers: out },
      );
    },
  });
  // The port is ours, so no other layer has requests, and this one has had no turn to take any. Records that are still open
  // are closed. Notes of before that are done, or were never put in place, can go.
  const records = recorder(d);
  try {
    for (const f of readdirSync(d)) if (/^note-[0-9a-f]{64}$/.test(f) || (f.startsWith("pending-") && read(join(d, f)) === "d")) rmSync(join(d, f), { force: true });
  } catch {
    /* They do no harm. */
  }
  return server;
}
