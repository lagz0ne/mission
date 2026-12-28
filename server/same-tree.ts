// Do two agents work in one checkout? As `mission doer adopt` asks it (src/mission/doer-cmds.ts sharesTree): two spellings of a
// folder are one, and so is a folder in the other's; a worktree of its own inside it is another. On this machine, or by a
// terminal on the host they are on. The rotation keeper asks before it moves a doer (server/doer-heal.ts).
import { capsule, createScope, operation, resource } from "@tinkered/core";
import { host, hostOf, paseo } from "mission-core/deps.ts";
import { sharesTree } from "mission-core/doer-cmds.ts";
import { siteHere, siteOn } from "mission-core/site.ts";
import type { Host, PaseoLink, PaseoPort, PortAgent } from "mission-core/types.ts";

import { disk } from "./disk.ts";
import { linkOf } from "./send-app.ts";

export type HostTerm = NonNullable<Host["termOn"]>;
type Ask = { x: PortAgent; others: readonly PortAgent[]; port: PaseoPort; far: { id: string; name: string } | null };

const shares = operation({
  label: "sameTree.shares",
  depends: { siteHere, siteOn, sharesTree },
  run: async (d, { input: { x, others, port, far } }: { input: Ask }): Promise<PortAgent | undefined> => {
    const on = far === null ? await d.siteHere.run({ input: { P: port } }) : d.siteOn.run({ input: { P: port, serverId: far.id, name: far.name, cwd: x.cwd ?? "", workspaceId: x.workspaceId ?? "" } });
    try { return await d.sharesTree.run({ input: { on, x, others } }); } finally { await on.close(); }
  },
});
const sameTree = capsule({ label: "same-tree", config: { host, paseo }, exports: { shares } });

/** The one of others that works in the checkout of x; undefined: none. A host that does not answer fails. far: the host they are on; null: here. */
export async function sharesCheckout(o: Ask, termOn?: HostTerm): Promise<PortAgent | undefined> {
  const backend = resource({ label: "sameTree.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, ...(termOn ? { termOn } : {}) }) });
  const link = resource({ label: "sameTree.paseo", factory: (): PaseoLink => ({ open: async () => o.port }) });
  const p = sameTree({ host: hostOf({ backend }), paseo: linkOf({ o: link }) });
  const live = await createScope({ capsules: [p] }).ready;
  try { return await live.run(p.shares, { input: o }); } finally { await live.close(); }
}
