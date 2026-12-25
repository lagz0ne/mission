import { resource } from "@tinkered/core";

// A book of Accounts is read by hand, after a change, and every few seconds while something may still change; so are
// the moves that wait. A read waits for the slowest linked server, so it can take longer than the time between two.

/** The reads this tab started of each book, and of the moves: only the newest one's answer is kept, and whether that one still runs. */
export const readTurns = resource({
  label: "accounts.read.turns",
  factory: () => {
    const last = { logins: 0, old: 0, moves: 0 };
    const done = { logins: 0, old: 0, moves: 0 };
    return {
      start: (book: keyof typeof last) => {
        const mine = ++last[book];
        return {
          newest: () => mine === last[book],
          end: () => void (done[book] = Math.max(done[book], mine)),
        };
      },
      running: (book: keyof typeof last) => done[book] < last[book],
    };
  },
});
