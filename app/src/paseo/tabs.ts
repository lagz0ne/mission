import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

// A panel's tab, as Paseo's PluginTab keeps it: its title, its unsaved dot and its own state.
// It loads with the panels. Mission keeps it while the tab is open; a reload starts it again.

export type Tab = { id: string; title: string | null; modified: boolean; state: unknown };

/** Each panel's tab, by its id: the plugin, the panel and where it shows. */
export const tabs = data({
  label: "paseo.panel.tabs",
  mode: "keyed",
  key: (kept: Tab) => ({ id: kept.id }),
});

/** Keeps what a panel says of its tab, one part at a time: a title, its unsaved dot, its state. */
export const keepTab = operation({
  label: "paseo.panel.tab",
  input: z.object({
    id: z.string().check(z.minLength(1)),
    title: z.optional(z.nullable(z.string())),
    modified: z.optional(z.boolean()),
    state: z.optional(z.unknown()),
  }),
  depends: { tabs: tabs.controller },
  run: ({ tabs }, { input }) => {
    const now = tabs.of({ id: input.id }).get() ?? {
      id: input.id,
      title: null,
      modified: false,
      state: undefined,
    };

    tabs.set({ ...now, ...input });
    return { kind: "kept" as const };
  },
});
