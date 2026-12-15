import { capsule, data, isEventFor, type Scope } from "@tinkered/core";

// The tab's scope as it runs, for an inspection: each cell written so far (its controller, so an inspection reads
// what it holds then) and the last operations run. Tinker's governance hooks see every write and every run, as
// devtools do (capsule skill: governance: true). A Map kept in place: no write per write, no render.

/** What the book keeps: each cell by its label, and the last runs, the newest last. */
export type Book = {
  cells: Map<string, Scope.DataController<unknown>>;
  runs: { label: string; at: number }[];
};

/** The book, made at the start, so no first write lands inside a resource's read (WriteInRead). */
export const book = data<Book | null>({ label: "inspect.book", initial: null });

/** How many runs the book keeps. */
const kept = 60;

const meta = {
  role: "state",
  explain: "What the tab's cells hold and what ran, for an inspection",
} as const;

/** Keeps the book in the tab: install it first, so it sees the writes of the start. */
export const inspectBook = capsule({
  label: "inspect.book",
  exports: { book },
  governance: true,
  hooks: {
    async start(event) {
      const cell = event.load(book, meta);
      if (cell.get() === null) cell.set({ cells: new Map(), runs: [] });
      await event.next();
    },
    write(event) {
      event.next();
      if (isEventFor(event, book)) return;

      const cell = event.load(book, meta);
      // a write before this start hook (a capsule installed before it) still makes the book here
      const now: Book = cell.get() ?? { cells: new Map(), runs: [] };
      if (now.cells.size === 0 && now.runs.length === 0) cell.set(now);
      const label = event.target.label;
      if (!now.cells.has(label)) now.cells.set(label, event.load(event.target, meta));
    },
    run(event) {
      // an inspection's own runs are not the tab's work
      if (event.target.label?.startsWith("inspect.")) return event.next();

      const cell = event.load(book, meta);
      // a run before this start hook (a capsule installed before it) still makes the book here
      const now: Book = cell.get() ?? { cells: new Map(), runs: [] };
      if (now.runs.length === 0) cell.set(now);

      now.runs.push({ label: event.target.label ?? "inline", at: Date.now() });
      if (now.runs.length > kept) now.runs.shift();

      return event.next();
    },
  },
});
