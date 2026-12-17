import { data, operation, type Operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import type { TermInput } from "./contract";

// Paseo's terminals, as Paseo's app has them (the human, 12-14: "Just be terminal like paseo provided, sudo is just a
// case"): each workspace's terminals, a new one, one open whole on the screen, live, with the keys a phone lacks. The
// daemon runs them; the page reads and writes through Mission's server (terminal.follow, terminal.input). xterm.js, as
// Paseo's own client draws them, loads only when a terminal opens.

/** A terminal as the daemon lists it. */
const term = z.object({
  id: z.string(),
  name: z.string(),
  title: z.optional(z.string()),
  workspaceId: z.optional(z.string()),
});

/** A terminal of a workspace. */
export type Term = z.infer<typeof term>;

/** The daemon's answers: a list, a new one (or why not). */
const listed = z.object({ terminals: z.array(term) });

// a new terminal's id, or the daemon's words for why there is none
const made = z.catch(
  z.pipe(
    z.object({ terminal: z.nullable(term), error: z.nullable(z.string()) }),
    z.transform((one) => ({
      id: one.terminal?.id ?? "",
      error: one.error || "Paseo made no terminal",
    })),
  ),
  { id: "", error: "Paseo made no terminal" },
);

/** What the daemon said, asked of a terminal: it has none by that id, it has it, or the ask could not know. */
export type Heard = "gone" | "here" | "unknown";

/**
 * Each workspace's terminals, as last read; the last error of each, "" for none. `heard`: by "<workspace> <terminal>",
 * what the daemon said when asked of that terminal for a lead's wait (`askTerminal`); an ask that cannot know does not
 * undo a "gone". A list without it is not enough: Paseo answers [] with no error when it has no terminal manager or its
 * list fails.
 */
export const terminalList = data<{
  terms: Record<string, readonly Term[]>;
  error: string;
  heard: Record<string, Heard>;
}>({
  label: "paseo.terminals",
  initial: { terms: {}, error: "", heard: {} },
});

/** A workspace by its id and its folder: the daemon lists and makes terminals by both. */
const space = z.object({ workspace: z.string(), dir: z.string() });

// Paseo's words when it has no terminal by that id ("Terminal not found"); its other errors (no terminal manager, no
// stream slot) say nothing of the terminal
const notFound = /^Terminal (\S+ )?not found$/;

/** How long an ask waits for the daemon's first word: then it cannot know, and lets the terminal go. */
const askFor = 3_000;

/**
 * A terminal's first word from the daemon, on a follow that ends with the run's signal. "gone" only when Paseo says it
 * has no terminal by that id; a failed follow, or any other end, cannot know.
 */
const firstWord = operation({
  label: "paseo.terminals.first",
  input: z.object({ terminal: z.string() }),
  depends: { follow: bridge.api["terminal.follow"] },
  run: async ({ follow }, { input, signal }) => {
    try {
      const stream = await follow.run({ input, signal });
      for await (const seen of stream) {
        if (seen.kind !== "end") return { kind: "here" } as const;
        if (seen.error !== null && notFound.test(seen.error)) return { kind: "gone" } as const;
        return { kind: "unknown", error: seen.error ?? "exited" } as const;
      }
      return { kind: "unknown", error: "Paseo said nothing" } as const;
    } catch (failed: unknown) {
      return {
        kind: "unknown",
        error: failed instanceof Error ? failed.message : String(failed),
      } as const;
    }
  },
});

/**
 * Whether the daemon has a terminal, asked once: its stream opens and is let go at its first word, after `askFor`, or
 * when the run's signal ends (the box that asked went).
 */
export const askTerminal = operation({
  label: "paseo.terminals.ask",
  input: z.object({ terminal: z.string() }),
  depends: { firstWord },
  run: async ({ firstWord }, { input, clock, signal }) => {
    const quit = new AbortController();
    const stop = AbortSignal.any([quit.signal, signal]);
    const late = clock.sleep(askFor, stop).then(
      () => ({ kind: "unknown", error: "Paseo did not answer in time" }) as const,
      () => ({ kind: "unknown", error: "the ask was let go" }) as const,
    );
    try {
      return await Promise.race([firstWord.run({ input, signal: stop }), late]);
    } finally {
      quit.abort();
    }
  },
});

/** What the daemon said of a lead's terminal, by "<workspace> <terminal>": an ask that cannot know does not undo a "gone". */
const noteHeard = operation({
  label: "paseo.terminals.heard",
  depends: { list: terminalList.controller },
  run: ({ list }, { input: { key, heard } }: Operation.Ctx<{ key: string; heard: Heard }>) => {
    const now = list.get();
    const kept = heard === "unknown" && now.heard[key] === "gone" ? "gone" : heard;
    list.set({ ...now, heard: { ...now.heard, [key]: kept } });
    return kept;
  },
});

/**
 * Reads a workspace's terminals into `terminalList`; with `waiting`, also what the daemon says of that terminal: when
 * the list does not have it (empty, as when it was the workspace's only one), the daemon is asked about it, after the
 * list is written.
 */
export const loadTerminals = operation({
  label: "paseo.terminals.load",
  input: z.object({ ...space.shape, waiting: z.optional(z.string()) }),
  depends: {
    call: bridge.api["daemon.call"],
    list: terminalList.controller,
    askTerminal,
    noteHeard,
  },
  run: async ({ call, list, askTerminal, noteHeard }, { input, signal }) => {
    const answer = await call.run({
      input: { method: "listTerminals", args: [input.dir, null, { workspaceId: input.workspace }] },
    });
    const read = listed.safeParse(answer.kind === "done" ? answer.value : null);
    if (!read.success) {
      list.set({
        ...list.get(),
        error: answer.kind === "failed" ? answer.error : "Paseo gave no terminals",
      });
      return { kind: "failed" } as const;
    }

    const terms = read.data.terminals;
    const now = list.get();
    list.set({ ...now, terms: { ...now.terms, [input.workspace]: terms }, error: "" });
    const waiting = input.waiting ?? "";
    // no wait, or the list has it: what was heard stays
    if (waiting === "" || terms.some((one) => one.id === waiting)) {
      return { kind: "read", count: terms.length } as const;
    }

    const asked = await askTerminal.run({ input: { terminal: waiting }, signal });
    noteHeard.run({ input: { key: `${input.workspace} ${waiting}`, heard: asked.kind } });
    return { kind: "read", count: terms.length } as const;
  },
});

/**
 * A workspace's terminals read when a box shows, with no xterm: a lead's wait (permits.tsx) knows its terminal still
 * lives. The ref is the same call for the same terminal, workspace and folder: a render does not read again.
 */
export const listKit = resource({
  label: "paseo.terminals.listKit",
  depends: { loadTerminals },
  factory: ({ loadTerminals }) => {
    const refs = new Map<string, (box: HTMLElement | null) => (() => void) | undefined>();
    return {
      list: (workspace: string, dir: string, terminal = "") => {
        const key = `${terminal} ${workspace} ${dir}`;
        const known = refs.get(key);
        if (known) return known;

        // the box goes: its ask stops, and lets the terminal's stream go
        const made = (box: HTMLElement | null) => {
          if (!box || dir === "") return undefined;
          const quit = new AbortController();
          void loadTerminals
            .run({ input: { workspace, dir, waiting: terminal || undefined }, signal: quit.signal })
            .catch(() => undefined);
          return () => quit.abort();
        };
        refs.set(key, made);
        return made;
      },
    };
  },
});

/** A new terminal in a workspace, its shell in the workspace's folder: its id to open, or why not. */
export const newTerminal = operation({
  label: "paseo.terminals.new",
  input: z.object({ ...space.shape, name: z.string() }),
  depends: { call: bridge.api["daemon.call"], loadTerminals },
  run: async ({ call, loadTerminals }, { input }) => {
    const answer = await call.run({
      input: {
        method: "createTerminal",
        args: [input.dir, input.name, null, { workspaceId: input.workspace }],
      },
    });
    if (answer.kind === "failed") return answer;

    const read = made.parse(answer.value);
    if (read.id === "") return { kind: "failed", error: read.error } as const;

    await loadTerminals.run({ input });
    return { kind: "made", id: read.id } as const;
  },
});

/** Ends a terminal: its process goes, and it leaves the list. */
export const killTerminal = operation({
  label: "paseo.terminals.kill",
  input: z.object({ ...space.shape, terminal: z.string() }),
  depends: { call: bridge.api["daemon.call"], loadTerminals },
  run: async ({ call, loadTerminals }, { input }) => {
    const answer = await call.run({ input: { method: "killTerminal", args: [input.terminal] } });
    if (answer.kind === "failed") return answer;

    await loadTerminals.run({ input });
    return { kind: "killed" } as const;
  },
});

/** Keys or a new size to a terminal; a failure says why. */
export const typeTerminal = operation({
  label: "paseo.terminals.type",
  input: z.object({ terminal: z.string(), message: z.custom<TermInput>() }),
  depends: { input: bridge.api["terminal.input"] },
  run: async ({ input }, ctx) => input.run({ input: ctx.input }),
});

/** xterm.js, as Paseo's client draws a terminal: loaded when one opens. */
const xtermModule = resource({
  label: "module:@xterm/xterm",
  factory: async () => {
    const { Terminal } = await import("@xterm/xterm");
    return { Terminal };
  },
});

/** xterm's fit: the terminal takes the rows and columns its box holds. */
const fitModule = resource({
  label: "module:@xterm/addon-fit",
  factory: async () => {
    const { FitAddon } = await import("@xterm/addon-fit");
    return { FitAddon };
  },
});

/** Each open terminal's state: "opening", "live", or why it ended. */
export const terminalState = data<Record<string, string>>({
  label: "paseo.terminals.state",
  initial: {},
});

/** A terminal's state, for its screen. */
export const markTerminal = operation({
  label: "paseo.terminals.mark",
  input: z.object({ terminal: z.string(), state: z.string() }),
  depends: { states: terminalState.controller },
  run: ({ states }, { input }) => {
    states.set({ ...states.get(), [input.terminal]: input.state });
    return input.state;
  },
});

/**
 * A terminal drawn in a box: its screen as the daemon replays it, then live; keys go to it, and its size when the box
 * changes; its state goes to `terminalState`. `open` gives the call that lets it go.
 */
export const terminalKit = resource({
  label: "paseo.terminals.kit",
  depends: {
    follow: bridge.api["terminal.follow"],
    typeTerminal,
    markTerminal,
    listKit,
    xterm: xtermModule,
    fit: fitModule,
  },
  factory: async ({ follow, typeTerminal, markTerminal, listKit, xterm, fit }) => {
    // a box's ref is the same call for the same terminal (or list): a render does not open it again
    const refs = new Map<string, (box: HTMLElement | null) => (() => void) | undefined>();
    const self = {
      /** The ref of a terminal's box: it opens there, and goes when the box does. */
      screen: (terminal: string) => {
        const known = refs.get(`screen ${terminal}`);
        if (known) return known;

        const made = (box: HTMLElement | null) => (box ? self.open(box, terminal) : undefined);
        refs.set(`screen ${terminal}`, made);
        return made;
      },
      /** The ref of a workspace's list: it reads the terminals when it shows. */
      list: (workspace: string, dir: string) => listKit.list(workspace, dir),
      open: (box: HTMLElement, terminal: string) => {
        const quit = new AbortController();
        void markTerminal.run({ input: { terminal, state: "opening" } });
        const look = getComputedStyle(box);
        const screen = new xterm.Terminal({
          cursorBlink: true,
          fontFamily: look.fontFamily,
          fontSize: 13,
          scrollback: 5000,
          theme: { background: look.backgroundColor, foreground: look.color, cursor: look.color },
        });
        const fitter = new fit.FitAddon();
        screen.loadAddon(fitter);
        screen.open(box);
        fitter.fit();

        screen.onData(
          (keys) =>
            void typeTerminal.run({ input: { terminal, message: { type: "input", data: keys } } }),
        );
        screen.onResize(
          ({ rows, cols }) =>
            void typeTerminal.run({ input: { terminal, message: { type: "resize", rows, cols } } }),
        );
        const sized = new ResizeObserver(() => fitter.fit());
        sized.observe(box);

        void follow
          .run({ input: { terminal }, signal: quit.signal })
          .then(async (stream) => {
            for await (const seen of stream) {
              if (seen.kind === "begin") screen.reset();
              if (seen.kind === "data") {
                screen.write(Uint8Array.from(atob(seen.data), (one) => one.charCodeAt(0)));
              }
              // the screen is the daemon's again: it takes this box's size, and the keys
              if (seen.kind === "ready") {
                void markTerminal.run({ input: { terminal, state: "live" } });
                void typeTerminal.run({
                  input: {
                    terminal,
                    message: { type: "resize", rows: screen.rows, cols: screen.cols },
                  },
                });
                screen.focus();
              }
              if (seen.kind === "end") {
                void markTerminal.run({ input: { terminal, state: seen.error ?? "exited" } });
              }
            }
          })
          .catch((failed: unknown) => {
            const state = failed instanceof Error ? failed.message : String(failed);
            if (!quit.signal.aborted) void markTerminal.run({ input: { terminal, state } });
          });

        return () => {
          quit.abort();
          sized.disconnect();
          screen.dispose();
        };
      },
    };
    return self;
  },
});
