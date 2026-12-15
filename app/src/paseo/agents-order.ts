import { data, operation } from "@tinkered/core";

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
