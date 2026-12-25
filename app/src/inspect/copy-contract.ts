import { z } from "zod/mini";

// The view of a tab, written down as a list of lines (copy.ts), for the server to draw (draw.server.ts). Each line
// names its element by a number and the one it goes in, in the page's order; so lines that change or take out an element
// can follow the first ones later (a live view), in the same list.

/** One line: an element with its attributes and where it is scrolled, or a text. */
export const copyLine = z.union([
  z.object({
    op: z.literal("add"),
    id: z.number(),
    in: z.number(),
    tag: z.string().check(z.regex(/^[a-zA-Z][\w.:-]{0,60}$/)),
    /** its namespace, when it is not HTML's */
    ns: z.optional(z.enum(["svg", "math"])),
    attrs: z.record(z.string(), z.string()),
    scroll: z.optional(z.tuple([z.number(), z.number()])),
  }),
  z.object({ op: z.literal("text"), id: z.number(), in: z.number(), text: z.string() }),
]);

export type CopyLine = z.infer<typeof copyLine>;

const side = z.number().check(z.gte(1), z.lte(5000));

/** The view it was written from: its size and scale, a finger or a mouse, light or dark; clip: a part of it. */
export const copyView = z.object({
  width: side,
  height: side,
  scale: z.number().check(z.gte(0.25), z.lte(4)),
  touch: z.boolean(),
  dark: z.boolean(),
  clip: z.optional(z.object({ x: z.number(), y: z.number(), width: side, height: side })),
});

export type CopyView = z.infer<typeof copyView>;

/** The most lines and characters a copy may have; one piece of it is far smaller. */
export const copyMost = { lines: 30_000, size: 6_000_000 };
