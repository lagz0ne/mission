// The one way Mission changes a settings.json of Claude Code: under a lock, with a copy first, and a list of what it put where.
// bin/setup-lib.ts uses it on this machine; server/lead-shim.ts sends its text to a linked host. It is here because the plugin
// reaches it, and Paseo builds a plugin only from files in client/, server/ and shared/.
import type { spawnSync } from "node:child_process";

export interface Change {
  file: string; target: string; link: string | null; before: string | null; mode: number;
  copy: string | null; copySha: string | null; sha: string | null;
}
export interface Placement { events: string[]; made: boolean; removed?: string[] }
export interface HookList { again: string; files: Record<string, Placement>; undo?: { files: Change[]; list: HookList["files"] } }
export type Snapshot = Pick<Change, "target" | "link" | "mode"> & { text: string | null };
export type Edit = { next: string | null; entry?: Placement };
export type Result = { lines: string[]; code: number };

// Keep this function self-contained, with only built-in modules as arguments.
export function hookFiles(fs: typeof import("node:fs"), path: typeof import("node:path"), crypto: typeof import("node:crypto"), spawn: typeof spawnSync) {
  const digest = (text: string | null) => text === null ? null : crypto.createHash("sha256").update(text).digest("hex");
  const key = (file: string) => {
    const dir = path.dirname(file);
    return path.join(fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir), path.basename(file));
  };
  // flock on an inherited descriptor locks our open file until close, even if the process is killed.
  function locked(file: string | undefined, dry: boolean, run: () => Result): Result {
    if (dry || !file) return run();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file + ".lock", fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
    try {
      if (spawn("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", fd] }).status !== 0)
        return { code: 1, lines: ["NOT changed: cannot lock " + file + ". Check flock or retry when setup finishes."] };
      return run();
    } finally { fs.closeSync(fd); }
  }
  function readList(file: string): HookList | null {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    const entries = (x: any) => x && typeof x === "object" && !Array.isArray(x) &&
      Object.values(x).every((f: any) => Array.isArray(f?.events) && (f.removed === undefined || Array.isArray(f.removed)));
    if (v?.by !== "mission-setup" || !entries(v.files) || (v.undo !== undefined && !(Array.isArray(v.undo?.files) && entries(v.undo.list))))
      throw new Error("not a list of mission-setup");
    return v;
  }
  function snapshot(file: string): Snapshot {
    const s = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!s) return { target: key(file), link: null, text: null, mode: 0o600 };
    const link = s.isSymbolicLink() ? [s.dev, s.ino, s.ctimeMs, fs.readlinkSync(file)].join(":") : null;
    const target = fs.realpathSync(file), t = fs.lstatSync(target);
    if (!t.isFile()) throw new Error("not a file");
    const body = fs.readFileSync(target), text = body.toString("utf8");
    if (!body.equals(Buffer.from(text))) throw new Error("not UTF-8");
    return { target, link, text, mode: t.mode & 0o777 };
  }
  function writable(s: Snapshot) {
    if (s.text === null) return true;
    if (!(s.mode & 0o222)) return false;
    try { fs.accessSync(s.target, fs.constants.W_OK); return true; } catch { return false; }
  }
  function put(file: string, text: string | null, mode: number, check: () => void) {
    if (text === null) { check(); fs.unlinkSync(file); return; }
    const tmp = file + ".tmp-" + crypto.randomUUID();
    fs.writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
    try { fs.chmodSync(tmp, mode); check(); fs.renameSync(tmp, file); }
    finally { fs.rmSync(tmp, { force: true }); }
  }
  function save(file: string, list: HookList) {
    if (!Object.keys(list.files).length && !list.undo) { fs.rmSync(file, { force: true }); return; }
    put(file, JSON.stringify({ by: "mission-setup", ...list }, null, 2) + "\n", 0o600, () => {});
  }
  function replace(file: string, old: Snapshot, next: string | null, mode = old.mode) {
    put(old.target, next, mode, () => {
      const now = snapshot(file);
      if (now.target !== old.target || now.link !== old.link || now.mode !== old.mode || now.text !== old.text || !writable(now))
        throw new Error("changed before replacement");
    });
  }
  // Keep a removal apart from the current set of requested events. Disabling Stop is reversible.
  function removed(kept: Placement | undefined, present: string[], again: boolean) {
    if (again || !kept) return [];
    return [...new Set([...(kept.removed ?? []), ...kept.events])].filter(e => !present.includes(e));
  }
  // The list goes in before each rename. Recover every account before a new write can replace the undo list.
  // The old bytes also cover an undo interrupted after it restored the file.
  function placements(list: HookList | null): HookList["files"] {
    const files = { ...list?.files }, undo = list?.undo;
    if (!undo) return files;
    for (const change of undo.files) {
      try {
        const now = snapshot(change.file);
        if (now.target !== change.target || now.link !== change.link || digest(now.text) !== change.before) continue;
        const prior = undo.list[change.file];
        if (prior) files[change.file] = prior;
        else delete files[change.file];
      } catch { /* No proof of the old bytes. Leave the record alone. */ }
    }
    return files;
  }
  function batch(file: string | undefined, again: string, dry: boolean, remove: boolean) {
    const list = file ? readList(file) : null, before: HookList["files"] = {};
    for (const [name, entry] of Object.entries(placements(list))) before[key(name)] = entry;
    const files = { ...before }, changes: Change[] = [];
    const record = () => {
      if (!file || dry) return;
      const undo = changes.length ? { files: changes, list: before } : list?.undo;
      save(file, { again, files, undo });
    };
    function write(name: string, old: Snapshot, edit: Edit, at: string): string | null {
      const id = key(name), changed = old.text !== edit.next;
      let copy: string | null = null;
      if (changed && old.text !== null) {
        const stem = id + ".bak-" + at;
        copy = stem;
        for (let i = 2; fs.lstatSync(copy, { throwIfNoEntry: false }); i++) copy = stem + "-" + i;
        if (!dry) fs.writeFileSync(copy, old.text, { flag: "wx", mode: 0o600 });
      }
      if (dry) return copy;
      const copySha = copy === null ? null : digest(snapshot(copy).text);
      if (copySha !== (changed ? digest(old.text) : null)) throw new Error("copy changed");
      if (edit.entry) files[id] = edit.entry; else delete files[id];
      if (changed) changes.push({ file: id, target: old.target, link: old.link, mode: old.mode,
        before: digest(old.text), copy, copySha, sha: digest(edit.next) });
      try {
        record(); // The way back must exist even when we die at the very next rename.
        if (changed) replace(name, old, edit.next);
      } catch (e) {
        if (changed) changes.pop();
        if (before[id]) files[id] = before[id]!; else delete files[id];
        record();
        throw e;
      }
      return copy;
    }
    // A completed --remove is itself a rollback. It leaves no installed hooks to undo.
    function finish() { if (file && !dry && remove) save(file, { again, files }); }
    return { files, write, finish };
  }
  function restore(c: Change, dry: boolean) {
    const current = snapshot(c.file);
    if (current.target !== c.target || current.link !== c.link) throw new Error("different link or file");
    const original = c.copy === null ? null : snapshot(c.copy);
    if (original?.link || digest(original?.text ?? null) !== c.copySha || c.copySha !== c.before ||
        (c.copy !== null && original?.text === null)) throw new Error("bad copy");
    const hash = digest(current.text);
    if (hash === c.before) return; // Cut before the replacement or after undo restored this one.
    if (hash !== c.sha || !writable(current)) throw new Error("changed after setup");
    if (!dry) replace(c.file, current, original?.text ?? null, current.text === null ? c.mode : current.mode);
  }
  function accountSettings(paseoHomes: string[], claudeHome: string, home: string): string[] {
    const { realpathSync, readFileSync } = fs, { resolve, join } = path;
    const dirs: string[] = [], real = (d: string): string => { try { return realpathSync(d); } catch { return resolve(d); } };
    const providers = (config: any): void => {
      for (const group of [config?.agents?.providers, config?.providers]) {
        for (const provider of Object.values(group ?? {})) {
          const x = (provider as any)?.env?.CLAUDE_CONFIG_DIR;
          if (typeof x !== "string") continue;
          const d = x.trim().replace(/^(?:~|\$HOME)(?=\/|$)/, () => home);
          if (d.startsWith("/") && ![claudeHome, ...dirs].some((e) => real(e) === real(d))) dirs.push(resolve(d));
        }
      }
    };
    for (const h of new Set(paseoHomes)) {
      const f = join(h, "config.json");
      let text: string;
      try { text = readFileSync(f, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
      try { providers(JSON.parse(text)); } catch { throw new Error(`${f} is not JSON`); }
    }
    return dirs.map((d) => join(d, "settings.json"));
  }

  return { key, locked, accountSettings, readList, placements, snapshot, writable, removed, batch, restore, save };
}
