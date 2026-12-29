import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { word } from "./contract";

/** The parts of an ask panel key: "<project>/<slug> <leg> <since>". */
export type AskKey = { project: string; slug: string; leg: string; since: string };

/** The three words of an ask key, all present. */
const askTokensOf = operation({
  label: "board.questionKey.askTokens",
  input: z.string(),
  run: (_, { input }) => {
    const tokens = input.split(" ");
    if (tokens.length !== 3) return undefined;

    const [where, leg, since] = tokens;
    if (!where || !leg || !since) return undefined;

    return { where, leg, since };
  },
});

/** The project and slug of an ask key, both plain names; none when they do not read. */
const askPartsOf = operation({
  label: "board.questionKey.askParts",
  input: z.string(),
  run: (_, { input }) => {
    const parts = input.split("/");
    if (parts.length !== 2) return undefined;

    const [project, slug] = parts;
    if (!project || !slug) return undefined;
    if (!word.safeParse(project).success) return undefined;
    if (!word.safeParse(slug).success) return undefined;

    return { project, slug };
  },
});

/** Reads an ask key; a key that does not read gives none. */
export const readAskKey = operation({
  label: "board.questionKey.ask",
  input: z.string(),
  depends: { tokensOf: askTokensOf, partsOf: askPartsOf },
  run: ({ tokensOf, partsOf }, { input }) => {
    const tokens = tokensOf.run({ input });
    if (!tokens) return undefined;

    const parts = partsOf.run({ input: tokens.where });
    if (!parts) return undefined;

    return { project: parts.project, slug: parts.slug, leg: tokens.leg, since: tokens.since };
  },
});

const pinKey = z.tuple([z.string(), z.string(), z.string(), z.string(), z.string()]);

/** The parts of a pin panel key: its JSON [project, slug, lead, name, at]. */
export type PinKey = { project: string; slug: string; lead: string; name: string; at: string };

/** Reads a pin key; a key that does not read gives none. */
export const readPinKey = operation({
  label: "board.questionKey.pin",
  input: z.string(),
  run: (_, { input }) => {
    try {
      const got = pinKey.safeParse(JSON.parse(input));
      if (!got.success) return undefined;

      const [project, slug, lead, name, at] = got.data;
      if (!word.safeParse(project).success || !word.safeParse(slug).success) return undefined;

      return { project, slug, lead, name, at };
    } catch {
      return undefined;
    }
  },
});
