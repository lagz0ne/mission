import { z } from "zod/mini";

import { word } from "./contract";

/** The parts of an ask panel key: "<project>/<slug> <leg> <since>". */
export type AskKey = { project: string; slug: string; leg: string; since: string };

/** Reads an ask key; a key that does not read gives none. */
export function readAskKey(raw: string): AskKey | undefined {
  const tokens = raw.split(" ");
  if (tokens.length !== 3) return undefined;
  const [where, leg, since] = tokens;
  if (!where || !leg || !since) return undefined;
  const parts = where.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
  if (!word.safeParse(parts[0]).success || !word.safeParse(parts[1]).success) return undefined;
  return { project: parts[0], slug: parts[1], leg, since };
}

const pinKey = z.tuple([z.string(), z.string(), z.string(), z.string(), z.string()]);

/** The parts of a pin panel key: its JSON [project, slug, lead, name, at]. */
export type PinKey = { project: string; slug: string; lead: string; name: string; at: string };

/** Reads a pin key; a key that does not read gives none. */
export function readPinKey(raw: string): PinKey | undefined {
  try {
    const got = pinKey.safeParse(JSON.parse(raw));
    if (!got.success) return undefined;
    const [project, slug, lead, name, at] = got.data;
    if (!word.safeParse(project).success || !word.safeParse(slug).success) return undefined;
    return { project, slug, lead, name, at };
  } catch {
    return undefined;
  }
}
