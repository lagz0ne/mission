import { resource } from "@tinkered/core";

// A book of Accounts is read by hand, after a change, and every few seconds while something may still change; so are
// the moves that wait. A read waits for the slowest linked server, so it can take longer than the time between two.

type Book = "logins" | "overview" | "old" | "moves" | "strategy" | "roles";

/** The reads this tab started of each book, and of the moves: only the newest one's answer is kept, and whether that one still runs. */
export const readTurns = resource({
  label: "accounts.read.turns",
  factory: () => {
    const last = { logins: 0, overview: 0, old: 0, moves: 0, strategy: 0, roles: 0 };
    const done = { ...last };
    const waits = new Set<() => void>();
    const running = (book: Book) => done[book] < last[book];
    return {
      start: (book: Book) => {
        const mine = ++last[book];
        return {
          newest: () => mine === last[book],
          end: () => {
            done[book] = Math.max(done[book], mine);
            for (const wait of waits) wait();
          },
        };
      },
      running,
      /** When the newest read of a book is over; at once when none runs. */
      over: (book: Book) =>
        new Promise<void>((settled) => {
          const look = () => {
            if (running(book)) return;
            waits.delete(look);
            settled();
          };
          waits.add(look);
          look();
        }),
    };
  },
});
