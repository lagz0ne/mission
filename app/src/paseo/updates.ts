import { data } from "@tinkered/core";
import { z } from "zod/mini";

// The last successful release check and the start of a failure survive independently.
const problem = { error: z.optional(z.string()), failed: z.optional(z.number()) };

const item = z.object({
  name: z.string(),
  absent: z.optional(z.boolean()),
  installed: z.optional(z.string()),
  running: z.optional(z.string()),
  out: z.optional(z.string()),
  checked: z.optional(z.number()),
  ...problem,
});

const place = z.object({ id: z.string(), name: z.string(), items: z.array(item), ...problem });

export const updateBook = z.object({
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
