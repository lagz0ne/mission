import { resource } from "@tinkered/core";

/**
 * How the tab shows. A hidden tab follows no agent and draws nothing (Done when 9): the feed stops when the tab
 * hides, and when it shows reads only what came after its cursor, as Paseo's own app catches up. A frame is when
 * the page draws; stream events wait for it.
 */
export type Screen = {
  visible(): boolean;
  watch(listener: () => void): () => void;
  frame(task: () => void): () => void;
};

/** The browser's tab. A test gives its own. */
export const screen = resource({
  label: "paseo.screen",
  factory: (): Screen => ({
    visible: () => document.visibilityState === "visible",
    watch: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    frame: (task) => {
      const id = requestAnimationFrame(task);
      return () => cancelAnimationFrame(id);
    },
  }),
});
