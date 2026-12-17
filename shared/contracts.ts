// What the tab asks of the plugin: one call for all it shows.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const missionView = defineRpc({
  name: "mission.view",
  input: z.object({
    /** the folder of the workspace of the tab: it names the project when none is picked */
    cwd: z.string().max(4096).optional(),
    /** a project of the config file; "" is all projects */
    project: z.string().max(200).optional(),
    /** <project>/<slug> */
    mission: z.string().max(400).optional(),
  }),
  output: z.object({
    projects: z.array(z.string()),
    /** null: all projects */
    project: z.string().nullable(),
    /** what "mission board" prints */
    board: z.string(),
    hosts: z.array(z.string()).optional(),
    /** what the board said on stderr (Paseo gave no leads), or "" */
    note: z.string(),
    /** <project>/<slug> of each mission with a ledger, the newest ledger first */
    missions: z.array(z.string()),
    mission: z.string().nullable(),
    /** what "mission road" prints for that mission, or "" */
    road: z.string(),
  }),
});
export type MissionView = z.infer<typeof missionView.output>;
export type MissionViewInput = z.infer<typeof missionView.input>;
