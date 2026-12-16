import autoAnimate from "@formkit/auto-animate";
import { data, operation, resource } from "@tinkered/core";

import { agents } from "./chat";

// The agents' screen keeps the order its list had when it opened: Paseo sorts agents by their last update, so a live
// list would move a row to the top each time its agent works, under the human's finger (the human, 12-12: nothing
// shifts). A row changes in place; a new agent goes on top; the next open sorts again.

/** The agents' ids in the order the screen opened on; [] before it first opens. */
export const agentsHeld = data<readonly string[]>({ label: "paseo.agents.held", initial: [] });

/** The agents' screen opens: its rows keep the list's order now, until it opens again. */
export const holdAgents = operation({
  label: "paseo.agents.hold",
  depends: { list: agents.controller, held: agentsHeld.controller },
  run: ({ list, held }) => {
    const ids = list.get().map((one) => one.id);
    held.set(ids);
    return ids.length;
  },
});

/**
 * The rows come and go softly (the human, 12-16, of an agent that comes or goes: "highlight only"): a new row on top is
 * tinted a moment (style.css, agent-new), a gone one fades out before it leaves, and the rows below glide to their
 * place. FormKit's auto-animate, as the missions menu has it (src/chats/menu-groups.tsx); a phone set to reduce motion
 * gets none. Each list once.
 */
export const agentsGlide = resource({
  label: "paseo.agents.glide",
  depends: {},
  factory: () => {
    const watched = new WeakSet<HTMLElement>();
    return (element: HTMLElement | null) => {
      if (!element || watched.has(element)) return;

      watched.add(element);
      autoAnimate(element, { duration: 300, easing: "ease-out" });
    };
  },
});
