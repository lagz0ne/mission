// What the tab asks of the plugin: one call for all it shows.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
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

// Reverse inspection of the panel (server/inspect.ts, client/inspect.ts): the plugin pushes an ask to each open panel,
// the panel answers once by a call. Read only: the panel runs nothing it is sent.

/** What a panel can be asked: where it is, what it holds, what it shows. */
export const panelWhat = z.enum(["where", "state", "screen"]);
/** One ask pushed to a panel (server/inspect.ts). Here, not there: Paseo 0.22.3 keeps every server/ module, even a type
 *  import, out of the plugin's client bundle. */
export type PanelAsk = { id: string; what: z.infer<typeof panelWhat>; filter: string };

/** The asks for one panel, pushed while it is open. */
export const panelAsks = defineSubscription({
  name: "mission.inspect.asks",
  input: z.object({ panel: z.string().min(1).max(100) }),
  event: z.object({ id: z.string().max(100), what: panelWhat, filter: z.string().max(400) }),
});

/** A panel's answer to an ask. late: the plugin stopped waiting for it. */
export const panelAnswer = defineRpc({
  name: "mission.inspect.answer",
  input: z.object({ panel: z.string().max(100), id: z.string().max(100), body: z.unknown() }),
  output: z.object({ kind: z.enum(["taken", "late"]) }),
});
