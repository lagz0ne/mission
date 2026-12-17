// Compatibility check between trusted installations, not remote attestation.
// Keep paths, process details and instruction text on the machine they came from.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { LINK_TOOLS } from "../shared/lead-tools.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";

const launch = z.enum(["managed", "unmanaged", "configuration", "skills"]);
export const peerReport = z.strictObject({ version: z.number(), launch, kit: z.string() });

export function launchState(home: string | undefined): z.infer<typeof launch> {
  if (!home || !existsSync(join(home, ".mission-daemon"))) return "unmanaged";
  const read = (file: string) => JSON.parse(readFileSync(join(home, file), "utf8"));
  try {
    const record = read(".mission-launch.json"), live = read("paseo.pid");
    if (record.version !== 1 || !Number.isSafeInteger(record.pid) || record.pid <= 0 ||
        !record.startedAt || record.pid !== live.pid || record.startedAt !== live.startedAt) return "unmanaged";
    // Paseo normalizes the unix:// URL to a path in its pid record.
    const cfg = read("config.json"), socket = join(home, "paseo.sock");
    if ((live.listen !== socket && live.listen !== "unix://" + socket) || cfg.daemon?.listen !== "unix://" + socket) return "configuration";
    const selection = cfg.agents?.skills?.selection;
    if (selection?.mode !== "custom" || !Array.isArray(selection.skills) || selection.skills.length) return "skills";
    return "managed";
  } catch { return "unmanaged"; }
}

export function kitDigest(skill: string, tools: string[], hooks: string[], methods: string[]): string {
  return createHash("sha256").update(JSON.stringify([skill, tools, [...hooks].sort(), methods])).digest("hex");
}

// The caller supplies the reference independently of either endpoint.
export const expectedKit = kitDigest(linkedLeadSkill, LINK_TOOLS.map(t => "mission_" + t.name),
  ["agent.open.before", "terminal.create.before", "agent.archive.after", "agent.turn.after"],
  ["mission.link", "mission.reply", "mission.check", "mission.mcp"]);

export function peerProblem(value: unknown): string {
  const result = peerReport.safeParse(value);
  if (!result.success || result.data.version !== 1) return "incompatible Mission peer protocol";
  const { launch, kit } = result.data;
  if (launch === "unmanaged") return "no matching Mission launch, use a fresh mission daemon start (schedule a stop first if already running)";
  if (launch === "configuration") return "Mission daemon socket configuration mismatch";
  if (launch === "skills") return "Mission requires personal skill sync off";
  return kit === expectedKit ? "" : "incompatible Mission lead skill, tools, hooks or RPCs";
}
