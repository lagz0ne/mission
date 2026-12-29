// The plugin and the first-doer keeper ask the same operation as the command.
import { capsule, createScope, operation } from "@tinkered/core";
import { cfg, host, hostOf } from "mission-core/deps.ts";
import { rolePick, type RoleRequest, type Selection } from "mission-core/role-pick.ts";
import type { Config } from "./core/config.ts";
import { disk } from "./disk.ts";

const select = operation({ label: "start-role.select", depends: { rolePick },
  run: (d, { input }: { input: RoleRequest }): Promise<Selection | null> => d.rolePick.run({ input }) });
const starts = capsule({ label: "start-role", config: { cfg, host }, exports: { rolePick: select } });
export async function selectRole(c: Config, input: RoleRequest): Promise<Selection | null> {
  if (!c.roleStarts) return null;
  const installed = starts({ cfg: { ...c, cacheDir: "" }, host: hostOf({ backend: disk }) });
  const scope = await createScope({ capsules: [installed] }).ready;
  try { return await scope.run(installed.rolePick, { input }); }
  finally { await scope.close(); }
}
