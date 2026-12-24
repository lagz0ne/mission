import { operation } from "@tinkered/core";

import { bridge } from "./bridge";
import { paseoApi, type MissionUses } from "./contract";

export const readUses = operation({
  label: "missions.uses.read",
  input: paseoApi["missions.uses"].input,
  depends: { read: bridge.api["missions.uses"] },
  run: async ({ read }, { input }): Promise<MissionUses> =>
    read.run({ input }).catch(() => ({
      project: input.project,
      missions: [],
      unreachable: [],
      tools: [],
      error: "Couldn’t read this mission.",
    })),
});
