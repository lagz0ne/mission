// Both launchers hold the same per-mission flock. A process can lose that lock
// after dispatch but before even the first agent listing shows the new lead.
/** Only the port at the dispatch boundary can certify that createAgent was never called. */
export class BeforeCreate extends Error {}
/** A host whose Paseo cannot make an agent under an id and a key Mission chose, so a lost reply there could not be told
 *  from a second doer. Nothing was sent. */
export class OldHost extends BeforeCreate {}

export interface LaunchStore {
  read(path: string): string | null;
  create(path: string, text: string): void;
  /** the whole file at once: a reader, or a start after a crash, sees the old text or the new */
  replace(path: string, text: string): void;
  remove(path: string): void;
}

interface Registration {
  id: string;
  workspaceId: string | null;
  labels: Record<string, string>;
}

export function homeLaunch(store: LaunchStore, dir: string, m: { p: string; s: string }) {
  const key = `${m.p}/${m.s}`, file = `${dir}/${m.p}/.${m.s}.home-launch`;
  const record = (launch: string, workspace: string, gen: string) => JSON.stringify({ key, launch, workspace, gen }) + "\n";
  return {
    pending: () => store.read(file) !== null,
    message: `Home launch of ${key} is unconfirmed. Check mission status ${key} and the home daemon's creation records against ${file}. Do not start another lead. If registration appears, retry to reconcile. Only after proving no launch is possible, have an operator move the file aside under the mission lock.`,
    begin(workspace: string, gen: string): string {
      const launch = crypto.randomUUID();
      store.create(file, record(launch, workspace, gen));
      return launch;
    },
    refused(error: unknown, launch: string, workspace: string, gen: string): boolean {
      if (!(error instanceof BeforeCreate || (error instanceof Error && error.cause instanceof BeforeCreate))) return false;
      if (store.read(file) !== record(launch, workspace, gen)) return false;
      store.remove(file);
      return true;
    },
    // A matching generation alone could be an older closed lead. The random
    // launch label survives a lost reply, including on daemons choosing the id.
    confirm(agents: Registration[], id?: string): boolean {
      const text = store.read(file);
      if (text === null) return id === undefined;
      const matches = agents.filter(a => {
        const l = a.labels;
        return a.id && l.project === m.p && l.mission === m.s && l.role === "lead" &&
          l.launch && l.gen && a.workspaceId && record(l.launch, a.workspaceId, l.gen) === text;
      });
      if (matches.length !== 1 || (id !== undefined && matches[0]?.id !== id)) return false;
      store.remove(file);
      return true;
    },
  };
}
