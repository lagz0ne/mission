// A made-up machine that says of what kind its accounts are, as a real one does: a lead moves only between accounts whose kind is
// known (src/mission/accounts.ts planMoves). A port that says it itself keeps its own word.
import { keepAccounts, type KeepAccounts } from "../server/rotation.ts";

export const KINDS: Record<string, string> = Object.fromEntries(["claude-a", "claude-b", "claude-c", "claude-longterm", "claude-t", "claude-u", "claude-x"].map((id) => [id, "claude"]));
export const keepKnown = (o: KeepAccounts): ReturnType<typeof keepAccounts> => keepAccounts({ ...o, ports: async () => {
  const r = await o.ports();
  return { ...r, ports: r.ports.map((x) => ("port" in x ? { ...x, port: { providerBases: async () => KINDS, ...x.port } } : x)) };
} });
