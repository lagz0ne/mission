import { operation } from "@tinkered/core";

import type { Account } from "./one-fixtures";

type Plan = {
  accounts: Account[];
  source: Account;
  action: "Move" | "Remove" | "Sign in again";
  target?: string;
};

// A single destination for every mission. No account, settings or agent calls.
export const plan = operation({
  label: "accounts.preview.missions",
  run: (_, { input }: { input: Plan }) => {
    const { source, accounts, action, target } = input;
    const missions = new Set(source.work.map((w) => w.mission).filter(Boolean));
    const peers = accounts.filter((a) =>
      source.service ? a.vendor === source.vendor : !a.service,
    );
    // A doer can be running on a different account from its lead.
    const busy = peers.some((a) => a.work.some((w) => missions.has(w.mission) && w.running));
    const destinations = peers.filter(
      (a) => a.key !== source.key && !a.issue && (a.service || (a.left ?? 0) > 0),
    );
    const destination = destinations.find((a) => a.key === target);
    const blocked = () => {
      if (action === "Sign in again") return "Sign-in is off in this sample.";
      if (action === "Remove" && source.work.some((w) => !w.mission))
        return "Other work still uses this account.";
      if (missions.size && !destinations.length)
        return source.service
          ? "Add another " + source.vendor + " account first."
          : "No other account can take these missions.";
      return "";
    };
    const count = missions.size + (missions.size === 1 ? " mission" : " missions");
    const result = () => {
      if (target === undefined) return "";
      if (missions.size && !destination) return "Choose another account.";
      const move = destination
        ? "Would move " + count + " to " + destination.vendor + ", " + destination.name
        : "";
      if (action === "Move") return move + ".";
      return (
        (move ? move + ", then remove " : "Would remove ") +
        source.vendor +
        ", " +
        source.name +
        " everywhere."
      );
    };
    return { action, destinations, busy, message: blocked() || result() };
  },
});
