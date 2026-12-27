import { data } from "@tinkered/core";
import { z } from "zod/mini";

// The last successful release check and the start of a failure survive independently.
const issue = z.object({
  stage: z.enum(["inspect", "lookup", "registry", "server", "providers", "settings", "directory"]),
  reason: z.enum(["timeout", "unavailable", "denied", "failed", "invalid", "mismatch", "offline"]),
  elapsedMs: z.number(),
});

export type UpdateIssue = z.infer<typeof issue>;

// Previous snapshots contain these labels. Discard any other diagnostic on read.
const labels = new Set([
  "Check interrupted",
  "Check failed",
  "Offline",
  "Couldn’t read server",
  "Couldn’t read harnesses",
  "Couldn’t list linked servers",
]);

const problem = {
  error: z.optional(z.catch(z.string().check(z.refine((s) => labels.has(s))), "Check failed")),
  failed: z.optional(z.number()),
  issue: z.optional(issue),
};

// Provider version fields can contain diagnostics. Apply the same rule to saved checks.
export const versionNumber = z
  .string()
  .check(z.regex(/^\d+\.\d+\.\d+(?:-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i));

export const reportedVersion = z.catch(z.optional(versionNumber), undefined);

const item = z.object({
  name: z.string(),
  absent: z.optional(z.boolean()),
  installed: reportedVersion,
  was: reportedVersion,
  running: reportedVersion,
  out: z.catch(z.optional(z.union([versionNumber, z.literal("New version")])), undefined),
  checked: z.optional(z.number()),
  previousCheck: z.optional(z.number()),
  ...problem,
});

const place = z.object({ id: z.string(), name: z.string(), items: z.array(item), ...problem });

// Only these sentences may travel in a saved roll, to the sheet or to the log.
const reason = z.enum([
  "Link not confirmed",
  "Provider updates unavailable",
  "Background checks unavailable",
  "Queue checks unavailable",
  "Couldn’t read agents",
  "Couldn’t read a queue",
  "Couldn’t confirm versions",
]);

export type RollReason = z.infer<typeof reason>;

const failure = z.enum([
  "Couldn’t start update",
  "Permission denied",
  "Installer locked",
  "Package manager required",
  "Updater failed",
  "Lost update status",
  "Update timed out",
  "Couldn’t read version",
  "Version unchanged",
  "Couldn’t verify models",
]);

export type RollFailure = z.infer<typeof failure>;

const rollout = z.object({
  reason: z.catch(z.optional(z.union([reason, failure])), undefined),
  server: z.string(),
  tool: z.enum(["claude", "codex"]),
  state: z.enum([
    "preview",
    "wait",
    "idle",
    "busy",
    "unknown",
    "release",
    "updating",
    "updated",
    "untested",
    "failed",
    "held",
  ]),
  // A bad saved version must not erase a stop on the other servers.
  previous: z.catch(versionNumber, ""),
  target: z.catch(versionNumber, ""),
  installed: reportedVersion,
  at: z.optional(z.number()),
});

export type Roll = z.infer<typeof rollout>;

export const toolNames = { claude: "Claude Code", codex: "Codex" };
export type Tool = Roll["tool"];

export const updateBook = z.object({
  home: z.optional(z.string()),
  rolls: z.optional(z.array(rollout)),
  attempt: z.number(),
  places: z.array(place),
  checking: z.boolean(),
  ...problem,
});

export type UpdateBook = z.infer<typeof updateBook>;
export type UpdatePlace = z.infer<typeof place>;
export type UpdateItem = z.infer<typeof item>;

export const updates = data<UpdateBook>({
  label: "paseo.updates",
  initial: { attempt: 0, checking: false, places: [] },
});
