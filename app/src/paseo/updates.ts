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

const item = z.object({
  name: z.string(),
  absent: z.optional(z.boolean()),
  installed: z.optional(z.string()),
  was: z.optional(z.string()),
  running: z.optional(z.string()),
  out: z.optional(z.string()),
  checked: z.optional(z.number()),
  previousCheck: z.optional(z.number()),
  ...problem,
});

const place = z.object({ id: z.string(), name: z.string(), items: z.array(item), ...problem });

const rollout = z.object({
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
  previous: z.string(),
  target: z.string(),
  installed: z.optional(z.string()),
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
