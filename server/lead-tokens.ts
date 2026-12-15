// The tokens of leads on other hosts (server/lead-mcp.ts serves them; the CLI reads them to know such a lead and where
// its checks run). A small module of its own, so a command that only reads the file loads no server.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** A mission as a lead names it: <project>/<slug>, no path in it. */
export const MISSION = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;

/** What a token names. name: the host's name in the config, for the ledger lines (else the start of its serverId). at:
 *  when it was made. */
export interface Lead { mission: string; agentId: string; serverId: string; name?: string; at: string }
export interface Tokens {
  /** a new token for this lead: it is given once; the file keeps only its hash. taken: the agent ids of this machine;
   *  an id among them, or one with the same first 7 signs (a ledger line names paseo-<id7>), is refused */
  mint(lead: Omit<Lead, "at">, opts?: { now?: Date; taken?: string[] }): string;
  find(token: string): Lead | null;
  /** a lead that matches has a token (the command line takes a remote caller only then) */
  has(match: (l: Lead) => boolean): Lead | null;
  /** the tokens of the leads that match go; gives how many */
  revoke(match: (l: Lead) => boolean): number;
}

/** Where the tokens of remote leads are kept: beside the ledgers, a file no project reads. */
export const leadTokensFile = (ledgerDir: string): string => `${ledgerDir}/.lead-tokens.json`;

const hash = (token: string): string => createHash("sha256").update(token).digest("hex");

/** The tokens of remote leads, in a file of this machine (mode 0600), by the hash of each token, as a server keeps the
 *  hash of an API token and never the token. */
export function tokenStore(file: string): Tokens {
  const read = (): Record<string, Lead> => {
    try {
      const v: unknown = JSON.parse(readFileSync(file, "utf8"));
      const leads = v !== null && typeof v === "object" && "leads" in v ? (v as { leads: unknown }).leads : null;
      return leads !== null && typeof leads === "object" ? (leads as Record<string, Lead>) : {};
    } catch { return {}; }
  };
  /** one change of the file at a time, across processes: a folder is the lock; one older than a minute was left behind */
  const locked = <T>(f: () => T): T => {
    const d = `${file}.lock`;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    for (let i = 0; ; i++) {
      try { mkdirSync(d); break; } catch {
        try { if (Date.now() - statSync(d).mtimeMs > 60_000) { rmdirSync(d); continue; } } catch { continue; }
        if (i > 200) throw new Error(`the token file is locked: ${d}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    try { return f(); } finally { try { rmdirSync(d); } catch { /* gone */ } }
  };
  const save = (leads: Record<string, Lead>): void => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ version: 1, leads }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  };
  return {
    mint: (lead, opts = {}) => {
      if (!MISSION.test(lead.mission) || lead.agentId === "" || lead.serverId === "") throw new Error("a lead token needs a mission <project>/<slug>, an agent id and a host");
      const clash = (opts.taken ?? []).find((id) => id.slice(0, 7) === lead.agentId.slice(0, 7));
      if (clash !== undefined) throw new Error(`the agent id ${lead.agentId} is, or reads in a ledger as, an agent of this machine (${clash.slice(0, 7)})`);
      const token = randomBytes(32).toString("base64url");
      locked(() => {
        const leads = read();
        leads[hash(token)] = { mission: lead.mission, agentId: lead.agentId, serverId: lead.serverId, ...(lead.name ? { name: lead.name } : {}), at: (opts.now ?? new Date()).toISOString() };
        save(leads);
      });
      return token;
    },
    find: (token) => (token === "" ? null : read()[hash(token)] ?? null),
    has: (match) => Object.values(read()).find(match) ?? null,
    revoke: (match) => locked(() => {
      const leads = read();
      let n = 0;
      for (const [k, l] of Object.entries(leads)) if (match(l)) { delete leads[k]; n++; }
      if (n > 0) save(leads);
      return n;
    }),
  };
}
