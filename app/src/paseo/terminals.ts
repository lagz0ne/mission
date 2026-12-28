import { data, operation, type Operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { PRIVATE_LOGIN } from "@/paseo/account-contract";
import { termsApi } from "@/terms/contract";

import { bridge } from "./bridge";
import type { TermInput, TermSeen } from "./contract";
import { encodeKey, heldData, holdTerminal, type KeyRoute, lone, routeKey } from "./term-keys";
import { termLinks } from "./term-links";
import { askPaste, noteTerminal, pastedText, termSend, termWaits } from "./term-send";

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
const ended = z.object({ terminalId: z.string(), success: z.literal(true) });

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

/**
 * The terminals a linked host listed (here and in src/terms/terms.ts), by id: that host's server id. Their screen, keys
 * and end go there (mission/bugee S7: home's "Terminal not found" is not theirs).
 */
export const farTerms = data<Readonly<Record<string, string>>>({
  label: "paseo.terminals.farTerms",
  initial: {},
});

/**
 * The host a terminal is on, by its server id: a far lead's (its row names the terminal it waits in), or one a host
 * listed (`farTerms`); none: this daemon's. Its screen, keys, ask and end go there (mission/bugee S7).
 */
export const termHost = operation({
  label: "paseo.terminals.host",
  input: z.object({ terminal: z.string(), server: z.optional(z.string()) }),
  depends: { far: bridge.live.farLeads.where({}), listed: farTerms.controller },
  run: ({ far, listed }, { input: { terminal, server } }) => {
    // the host its link names (a reload or a link from elsewhere keeps it), first
    if (server) return server;

    const lead = [...far.get()].find((one) => one.agent.terminal?.id === terminal);
    if (lead) return lead.server;

    const now = listed.get();
    return Object.hasOwn(now, terminal) ? now[terminal] : undefined;
  },
});

/** A terminal, and the host it is on (none: this daemon). */
const asked = z.object({ terminal: z.string(), server: z.optional(z.string()) });

/** How long an ask waits for the daemon's first word: then it cannot know, and lets the terminal go. */
const askFor = 3_000;

/**
 * A terminal's first word from the daemon that has it (with `server`, that host's), on a follow that ends with the
 * run's signal. "gone" only when Paseo there says it has no terminal by that id; a failed follow, a host out of reach,
 * or any other end, cannot know.
 */
const firstWord = operation({
  label: "paseo.terminals.first",
  input: asked,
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
  input: asked,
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

/**
 * What the daemon said of a lead's terminal, by "<workspace> <terminal>" (a host's: "<server> <workspace> <terminal>"):
 * an ask that cannot know does not undo a "gone".
 */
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

/** Terminals a host listed (`server`; none: this daemon's, nothing to note), kept as that host's in `farTerms`. */
const noteHosts = operation({
  label: "paseo.terminals.hosts",
  input: z.object({ server: z.optional(z.string()), ids: z.array(z.string()) }),
  depends: { hosts: farTerms.controller },
  run: ({ hosts }, { input: { server, ids } }) => {
    if (server === undefined) return 0;

    const named = ids.filter((id) => id !== "").map((id) => [id, server]);
    hosts.set({ ...hosts.get(), ...Object.fromEntries(named) });
    return named.length;
  },
});

/**
 * Reads a workspace's terminals into `terminalList`; with `waiting`, also what the daemon says of that terminal: when
 * the list does not have it (empty, as when it was the workspace's only one), the daemon is asked about it, after the
 * list is written. With `server`: the workspace is that host's, and its terminals are kept as that host's.
 */
export const loadTerminals = operation({
  label: "paseo.terminals.load",
  input: z.object({
    ...space.shape,
    waiting: z.optional(z.string()),
    server: z.optional(z.string()),
  }),
  depends: {
    call: bridge.api["daemon.call"],
    list: terminalList.controller,
    askTerminal,
    noteHeard,
    noteHosts,
  },
  run: async ({ call, list, askTerminal, noteHeard, noteHosts }, { input, signal }) => {
    const { server } = input;
    const answer = await call.run({
      input: {
        method: "listTerminals",
        args: [input.dir, null, { workspaceId: input.workspace }],
        server,
      },
    });
    const read = listed.safeParse(answer.kind === "done" ? answer.value : null);
    if (!read.success) {
      list.set({
        ...list.get(),
        error: answer.kind === "failed" ? answer.error : "Paseo gave no terminals",
      });
      return { kind: "failed" } as const;
    }

    const terms = read.data.terminals.filter((term) => term.name !== PRIVATE_LOGIN);
    const now = list.get();
    list.set({ ...now, terms: { ...now.terms, [input.workspace]: terms }, error: "" });
    const waiting = input.waiting ?? "";
    // a host's terminals: their screen, keys and end go there
    noteHosts.run({ input: { server, ids: [...terms.map((one) => one.id), waiting] } });
    // no wait, or the list has it: what was heard stays
    if (waiting === "" || terms.some((one) => one.id === waiting)) {
      return { kind: "read", count: terms.length } as const;
    }

    const said = await askTerminal.run({ input: { terminal: waiting, server }, signal });
    const key = `${server === undefined ? "" : `${server} `}${input.workspace} ${waiting}`;
    noteHeard.run({ input: { key, heard: said.kind } });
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
      list: (workspace: string, dir: string, terminal = "", server?: string) => {
        const key = `${terminal} ${workspace} ${dir} ${server ?? ""}`;
        const known = refs.get(key);
        if (known) return known;

        // the box goes: its ask stops, and lets the terminal's stream go
        const made = (box: HTMLElement | null) => {
          if (!box || dir === "") return undefined;
          const quit = new AbortController();
          void loadTerminals
            .run({
              input: { workspace, dir, waiting: terminal || undefined, server },
              signal: quit.signal,
            })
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

/**
 * Ends a terminal on the daemon that has it (`server`, else `termHost`): its process goes, and it leaves its
 * workspace's list (a host's is not listed here: every terminal's list reads it again when it shows).
 */
export const killTerminal = operation({
  label: "paseo.terminals.kill",
  input: z.object({ ...space.shape, terminal: z.string(), server: z.optional(z.string()) }),
  depends: { call: bridge.api["daemon.call"], loadTerminals, termHost, end: termsApi["terms.end"] },
  run: async ({ call, loadTerminals, termHost, end }, { input }) => {
    const server = termHost.run({ input: { terminal: input.terminal, server: input.server } });
    const answer = await call.run({
      input: { method: "killTerminal", args: [input.terminal], server },
    });
    if (answer.kind === "failed") return answer;

    // A resolved kill_terminal_response can still be a refusal. Keep its owner until confirmed.
    const receipt = ended.safeParse(answer.value);
    if (!receipt.success || receipt.data.terminalId !== input.terminal) {
      return { kind: "failed", error: "Paseo did not confirm the terminal ended" } as const;
    }

    await end.run({ input: { id: input.terminal } });
    if (server === undefined && input.workspace) await loadTerminals.run({ input });
    return { kind: "killed" } as const;
  },
});

/** A new size to a terminal, on the daemon that has it (`server`, else `termHost`); what is typed goes by term-send.ts. */
export const typeTerminal = operation({
  label: "paseo.terminals.type",
  input: z.object({
    terminal: z.string(),
    message: z.custom<TermInput>(),
    viewer: z.optional(z.string()),
    server: z.optional(z.string()),
  }),
  depends: { input: bridge.api["terminal.input"], termHost },
  run: async ({ input, termHost }, ctx) =>
    input.run({ input: { ...ctx.input, server: termHost.run({ input: ctx.input }) } }),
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

// xterm's device, cursor, mode, window and focus reports, plus OSC color and DCS status replies.
// onKey distinguishes a physical key that encodes to the same bytes as a report.
const report = /^(?:\??\d+;\d+R|0n|[?>][\d;]+c|\??\d+;\d+\$y|[468];\d+;\d+t|[IO])$/;

type Replay = {
  rows: number;
  cols: number;
  parts: Uint8Array[];
  grid?: { rows: number; cols: number };
};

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
    termHost,
    listKit,
    xterm: xtermModule,
    fit: fitModule,
    termLinks,
    routeKey,
    heldData,
    holdTerminal,
    encodeKey,
    termSend,
    askPaste,
    noteTerminal,
    pastedText,
    termWaits,
  },
  factory: async (deps) => {
    const { follow, typeTerminal, markTerminal, termHost, listKit, xterm, fit } = deps;
    const { routeKey, heldData, holdTerminal, encodeKey, termSend, askPaste, noteTerminal } = deps;
    const { pastedText, termWaits } = deps;

    // a Mac's keys, and an iPad's or iPhone's (an iPad says it is a Mac, with a touch screen)
    const agent = `${navigator.platform} ${navigator.userAgent}`;
    const ios =
      /iPad|iPhone|iPod/.test(agent) || (/Mac/.test(agent) && navigator.maxTouchPoints > 1);
    const mac = ios || /Mac/.test(navigator.platform);

    // each open terminal's screen: the key bar's keys and its paste go to it
    const screens = new Map<string, import("@xterm/xterm").Terminal>();
    // a box's ref is the same call for the same terminal (or list): a render does not open it again
    const refs = new Map<string, (box: HTMLElement | null) => (() => void) | undefined>();
    // the host each open terminal follows: its keys go there too
    const hosts = new Map<string, string | undefined>();
    const self = {
      /** The ref of a terminal's box (`server`: the host its link names): it opens there, and goes when the box does. */
      screen: (terminal: string, server?: string) => {
        const key = `screen ${terminal} ${server ?? ""}`;
        const known = refs.get(key);
        if (known) return known;

        const made = (box: HTMLElement | null) =>
          box ? self.open(box, terminal, server) : undefined;
        refs.set(key, made);
        return made;
      },
      /** The host an open terminal follows (none: this daemon). */
      host: (terminal: string) => hosts.get(terminal),
      /**
       * A key bar key's bytes, with Ctrl or Alt if the bar holds it (and then lets it go), as the screen reads keys
       * now (its cursor mode).
       */
      bytes: (terminal: string, key: { key: string; ctrl?: boolean }) => {
        const held = holdTerminal.run({ input: { terminal, change: "read" } });
        if (held.ctrl || held.alt) void holdTerminal.run({ input: { terminal, change: "clear" } });

        const appCursor = !!screens.get(terminal)?.modes.applicationCursorKeysMode;
        const input = { ...key, ctrl: held.ctrl || !!key.ctrl, alt: held.alt, appCursor };
        return encodeKey.run({ input }) ?? "";
      },
      /** Commit in the tap. Hide just this focus round trip from xterm: its blur handler empties
       * the textarea before its own delayed composition reader gets a chance to read it. */
      finishWord: (terminal: string, tapped?: "ctrl" | "alt") => {
        const word = termSend.word(terminal);
        if (tapped) word?.keys.touched.add(tapped);
        const field = screens.get(terminal)?.textarea;
        if (!word || word.committed || !field || field !== document.activeElement) return;

        const keep = (event: FocusEvent) => event.stopImmediatePropagation();
        field.addEventListener("blur", keep, true);
        field.addEventListener("focus", keep, true);
        try {
          field.blur();
          field.focus({ preventScroll: true });
        } finally {
          field.removeEventListener("blur", keep, true);
          field.removeEventListener("focus", keep, true);
        }
      },
      /** A key of the key bar, in its turn. */
      press: (terminal: string, key: { key: string; ctrl?: boolean }) => {
        const screen = screens.get(terminal);
        if (!screen) return;

        const word = termSend.word(terminal);
        if (word && key.key === "Enter") {
          word.enter("bar", self.bytes(terminal, key));
        } else {
          const data = self.bytes(terminal, key);
          if (data) termSend.type(terminal, hosts.get(terminal), { kind: "text", data });
        }
        self.finishWord(terminal);
      },
      /**
       * The clipboard's text, pasted. It has its place in the line from the tap on: what is typed after it waits for it.
       * With no text in it (a picture), or in a browser that will not read it (no permission, no https, its own Paste
       * button not pressed), a box opens that says so and takes a paste; what was typed after it does not go.
       */
      paste: (terminal: string) => {
        const screen = screens.get(terminal);
        if (!screen) return;

        // what is held is for a key: a pasted "c" is no ^C
        void holdTerminal.run({ input: { terminal, change: "clear" } });
        const read = self.clipboard();
        const get = async () => {
          const got = await read;
          if (screens.get(terminal) !== screen) {
            return { kind: "none", tell: () => undefined } as const;
          }
          if (got.text) return self.ready(terminal, screen, got.text);

          const tell = (more: string) =>
            void askPaste.run({ input: { terminal, why: got.why + more } });
          return { kind: "none", tell } as const;
        };
        termSend.type(terminal, hosts.get(terminal), { kind: "later", get });
        self.finishWord(terminal);
      },
      /** The clipboard's text, asked now, as a browser gives it only in a tap; or why there is none. */
      clipboard: async () => {
        let late: ReturnType<typeof setTimeout> | undefined;
        const silence = new Promise<undefined>((done) => {
          late = setTimeout(() => done(undefined), termWaits.clipboard);
        });
        try {
          const text = await Promise.race([navigator.clipboard.readText(), silence]);
          if (text === undefined) return { text: "", why: "The clipboard did not answer." };
          return { text, why: "The clipboard has no text." };
        } catch {
          return { text: "", why: "The browser did not give the clipboard." };
        } finally {
          clearTimeout(late);
        }
      },
      /** A pasted text as this screen takes it now; the page says how long it was, never what. */
      ready: (terminal: string, screen: import("@xterm/xterm").Terminal, text: string) => {
        const brackets = screen.modes.bracketedPasteMode;
        const pasted = pastedText.run({ input: { text, brackets } });
        if (pasted.kind === "text") {
          screen.scrollToBottom();
          return pasted;
        }

        const tell = (more: string) => {
          const note = {
            kind: more ? "failed" : "said",
            text: "Nothing to paste: only line ends or control signs." + more,
          } as const;
          void noteTerminal.run({ input: { terminal, note } }).catch(() => undefined);
        };
        return { kind: "none", tell } as const;
      },
      /** A text the browser pasted, to the terminal once, in its turn. */
      given: (terminal: string, text: string) => {
        const screen = screens.get(terminal);
        if (!screen) return;

        void holdTerminal.run({ input: { terminal, change: "clear" } });
        const get = async () => self.ready(terminal, screen, text);
        termSend.type(terminal, hosts.get(terminal), { kind: "later", get });
      },
      /** The cursor stands in the lower half of the screen: what lies over the upper half hides no prompt. */
      low: (terminal: string) => {
        const screen = screens.get(terminal);
        return !!screen && screen.buffer.active.cursorY >= screen.rows / 2;
      },
      /** The paste box shuts, and the terminal takes the keys again. */
      shutPaste: (terminal: string) => {
        void askPaste.run({ input: { terminal } });
        screens.get(terminal)?.focus();
      },
      /** The ref of a workspace's list: it reads the terminals when it shows. */
      list: (workspace: string, dir: string) => listKit.list(workspace, dir),
      open: (box: HTMLElement, terminal: string, given?: string) => {
        const quit = new AbortController();
        // on the daemon that has it, read once: its screen and its keys go to one host
        const server = termHost.run({ input: { terminal, server: given } });
        hosts.set(terminal, server);
        void markTerminal.run({ input: { terminal, state: "opening" } });
        const look = getComputedStyle(box);
        const screen = new xterm.Terminal({
          cursorBlink: true,
          // ⌥ is Alt, as Paseo has it: ⌥B, ⌥F and ⌥. reach the shell
          macOptionIsMeta: true,
          fontFamily: look.fontFamily,
          fontSize: 13,
          scrollback: 5000,
          theme: { background: look.backgroundColor, foreground: look.color, cursor: look.color },
        });
        const fitter = new fit.FitAddon();
        screen.loadAddon(fitter);

        if (screens.has(terminal)) termSend.close(terminal);
        screens.set(terminal, screen);
        const current = () => screens.get(terminal) === screen;
        // A stream can end while its last screen is still on the page. Retire only this view's input.
        const stopInput = () => {
          if (!current()) return;
          screens.delete(terminal);
          termSend.close(terminal);

          void holdTerminal.run({ input: { terminal, change: "clear" } });
          void askPaste.run({ input: { terminal } });
        };
        const send = (data: string) =>
          void (data && current() && termSend.type(terminal, server, { kind: "text", data }));
        const held = () => holdTerminal.run({ input: { terminal, change: "read" } });
        // the selection to the clipboard; with no Clipboard API, the browser's copy, which xterm fills
        const copy = async () => {
          try {
            await navigator.clipboard.writeText(screen.getSelection());
          } catch {
            document.execCommand("copy");
          }
        };
        // a key's route done: its bytes sent (what is held let go), or the selection copied
        const act = (route: KeyRoute) => {
          if (route.kind === "send" && route.disarm) {
            void holdTerminal.run({ input: { terminal, change: "clear" } });
          }

          if (route.kind === "send") send(route.data);
          if (route.kind === "copy") void copy();
        };
        const nativeEnter = () => {
          const word = termSend.word(terminal);
          if (!word) return false;

          word.enter("native", self.bytes(terminal, { key: "Enter" }));
          return true;
        };
        // Keep the same key's keypress and beforeinput out of the queue. Let the IME finish naturally.
        let nativeDown = false;
        const composingEnter = (event: KeyboardEvent) => {
          if (event.key !== "Enter") return false;
          if (event.type === "keydown") nativeDown = nativeEnter();
          if (!nativeDown) return false;

          if (event.type === "keyup") nativeDown = false;
          if (!event.isComposing) event.preventDefault();
          return true;
        };
        // A plain key proves the IME has moved on, even if it never sent compositionend.
        let abandoned = false;
        let flushing = false;
        const independentKey = (event: KeyboardEvent) => {
          if (event.keyCode === 229 || !event.key || lone.has(event.key)) return;
          if (termSend.cancel(terminal)) abandoned = true;
          if (!abandoned) return;

          // xterm flushes stale textarea text synchronously before firing onKey for the new key.
          flushing = true;
          queueMicrotask(() => { flushing = false; });
        };
        const independentInput = (event: Event) => {
          if (!current() || !(event instanceof InputEvent) || event.isComposing) return;
          if (event.inputType !== "insertText" || !event.data || /[\r\n]/.test(event.data)) return;
          if (termSend.cancel(terminal)) abandoned = true;
        };
        box.addEventListener("input", independentInput, { capture: true, signal: quit.signal });
        // a key the bar's Ctrl or Alt goes with, or a Mac's or a PC's own (term-keys.ts)
        screen.attachCustomKeyEventHandler((event) => {
          if (!current() || composingEnter(event)) return false;
          if (event.type !== "keydown" || event.isComposing) return true;

          independentKey(event);
          const route = routeKey.run({
            input: {
              key: event.key,
              ctrl: event.ctrlKey,
              alt: event.altKey,
              shift: event.shiftKey,
              meta: event.metaKey,
              mac,
              ios,
              selection: screen.hasSelection(),
              appCursor: screen.modes.applicationCursorKeysMode,
              held: held(),
            },
          });
          if (route.kind === "xterm") return true;
          if (route.kind !== "browser") event.preventDefault();
          act(route);
          return false;
        });
        // The browser's own paste (⌘V, Ctrl+V, a phone's menu), before xterm takes it: one way for each paste.
        const pasted = (event: ClipboardEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (!current()) return;
          const text = event.clipboardData?.getData("text/plain") ?? "";
          if (text) return self.given(terminal, text);

          const note = { kind: "said", text: "The clipboard has no text." } as const;
          void noteTerminal.run({ input: { terminal, note } }).catch(() => undefined);
        };
        box.addEventListener("paste", pasted, { capture: true, signal: quit.signal });
        // The next composition can start before xterm's textarea timer delivers this one.
        const startWord = () => {
          if (!current()) return;
          termSend.cancel(terminal);
          abandoned = false;
          const touched = new Set<"ctrl" | "alt">();

          const saved = held();
          const appCursor = screen.modes.applicationCursorKeysMode;
          if (saved.ctrl || saved.alt) {
            void holdTerminal.run({ input: { terminal, change: "clear" } });
          }

          termSend.start(terminal, server, {
            touched,
            encode: (data) => {
              try {
                return heldData.run({ input: { data, held: saved, appCursor } }).data;
              } catch {
                return data;
              }
            },
            restore: () => {
              for (const change of ["ctrl", "alt"] as const) {
                if (saved[change] && !touched.has(change) && !held()[change]) {
                  void holdTerminal.run({ input: { terminal, change } });
                }
              }
            },
          });
        };
        const updateWord = () => {
          if (!current()) return;
          const word = termSend.word(terminal);
          if (word) word.touch();
          else startWord();
        };
        let late = "";
        const finishWord = (event: CompositionEvent) => {
          if (!current()) return;
          if (abandoned) {
            abandoned = false;
            late = event.data;
            setTimeout(() => { late = ""; }, 0);
            return;
          }

          if (!event.data) {
            termSend.cancel(terminal);
            return;
          }

          const word = termSend.word(terminal);
          if (!word || word.committed) return;
          word.committed = true;
          word.touch();
        };
        box.addEventListener("compositionstart", startWord, { signal: quit.signal });
        box.addEventListener("compositionupdate", updateWord, { signal: quit.signal });
        box.addEventListener("compositionend", finishWord, { signal: quit.signal });

        // A nameless soft key comes as a line break of xterm's hidden field.
        const broken = (event: InputEvent) => {
          if (!event.cancelable || !current()) return;
          if (!["insertLineBreak", "insertParagraph"].includes(event.inputType)) return;

          event.preventDefault();
          if (nativeDown) return;
          if (event.isComposing && !termSend.word(terminal)) startWord();
          if (nativeEnter()) return;
          setTimeout(() => current() && screen.input("\r"), 0);
        };
        box.addEventListener("beforeinput", broken, { capture: true, signal: quit.signal });
        let keyData: string | undefined;
        screen.onKey(({ key }) => {
          flushing = false;
          keyData = key;
        });
        const isReply = (data: string) => {
          const fromKey = keyData === data;
          keyData = undefined;
          if (fromKey) return false;
          if (data.startsWith("\x1b[")) return report.test(data.slice(2));
          return (data.startsWith("\x1b]") || data.startsWith("\x1bP")) && data.endsWith("\x1b\\");
        };
        // what the soft keyboard types goes with the bar's Ctrl or Alt, if it holds one
        const keyboardData = (data: string) => {
          const now = held();
          if (!now.ctrl && !now.alt) return send(data);

          const appCursor = screen.modes.applicationCursorKeysMode;
          const typed = heldData.run({ input: { data, held: now, appCursor } });
          if (typed.done) void holdTerminal.run({ input: { terminal, change: "clear" } });
          send(typed.data);
        };
        const deliverData = (data: string) => {
          if (data && data === late) {
            send(data);
            return;
          }

          if (termSend.deliver(terminal, data)) return;

          if (data === "\r" && nativeEnter()) return;
          keyboardData(data);
        };
        screen.onData((data) => {
          if (!current()) return;

          if (isReply(data)) {
            termSend.reply(terminal, server, data);
            return;
          }

          if (flushing) return;
          deliverData(data);
        });
        // A view, unlike a terminal id, is unique even when two tabs share a server connection.
        const viewer = crypto.randomUUID();
        const { signal } = quit;
        let pending: ReturnType<typeof setTimeout> | undefined;
        let loaded = false;
        let painting = false;
        let previous: { rows: number; cols: number } | undefined;
        const visible = () => !document.hidden && box.clientWidth && box.clientHeight;
        const measure = () => (visible() ? fitter.proposeDimensions() : undefined);
        const resize = (intent: "claim" | "update") => {
          if (!previous || signal.aborted) return;
          const next = measure();
          if (!next) return;

          if (intent === "update" && next.rows === previous.rows && next.cols === previous.cols) {
            return;
          }

          previous = next;
          if (!painting) screen.resize(next.cols, next.rows);
          void typeTerminal.run({
            input: { terminal, server, viewer, message: { type: "resize", ...next, intent } },
          });
        };
        // A tap that opens the keyboard claims once, at the final height.
        let wantsClaim = false;
        const schedule = () => {
          if (!previous) {
            attach();
            return;
          }
          clearTimeout(pending);
          const { clientWidth, clientHeight } = box;
          pending = setTimeout(() => {
            // The layout can change before ResizeObserver gets its next turn.
            if (clientWidth !== box.clientWidth || clientHeight !== box.clientHeight) schedule();
            else {
              resize(wantsClaim ? "claim" : "update");
              wantsClaim = false;
            }
          }, 150);
        };
        const sized = new ResizeObserver(schedule);
        sized.observe(box);
        const claim = () => {
          wantsClaim = Boolean(previous);
          schedule();
        };
        // xterm can focus the window on first paint. Only a return after blur needs a new claim.
        window.addEventListener(
          "blur",
          () => {
            window.addEventListener("focus", claim, { signal, once: true });
          },
          { signal },
        );
        box.addEventListener("pointerdown", claim, { signal });
        document.fonts.addEventListener("loadingdone", schedule, { signal });
        document.addEventListener("visibilitychange", schedule, { signal });

        // A hidden or not-yet-laid-out box waits for the observer. Open xterm after its font
        // loads so its first cell measurement uses the same face as the replay.
        function attach() {
          if (!loaded || previous || signal.aborted || !visible()) return;

          if (!screen.element) {
            screen.open(box);
            deps.termLinks(screen, signal);
          }
          const grid = measure();
          if (!grid) return;

          previous = grid;
          screen.resize(grid.cols, grid.rows);
          void read(grid).catch((failed: unknown) => {
            stopInput();
            const state = failed instanceof Error ? failed.message : String(failed);
            if (!signal.aborted) void markTerminal.run({ input: { terminal, state } });
          });
        }
        const holdRows = () => {
          const rowsNode = screen.element?.querySelector(".xterm-rows");
          const old = rowsNode?.cloneNode(true);
          if (old instanceof HTMLElement) {
            old.style.position = "absolute";
            old.style.zIndex = "1";
            old.style.backgroundColor = look.backgroundColor;
            old.style.pointerEvents = "none";
            rowsNode?.before(old);
          }
          return old;
        };
        /** Apply the replay dimensions locally, without echoing the daemon's own size back to it. */
        const paintReplay = async (replay: Replay, first: boolean) => {
          const { rows, cols, parts } = replay;
          painting = true;
          // Drain earlier writes before changing the grid. xterm clears the DOM on
          // resize, so hold just the visible rows until the replacement is painted.
          await new Promise<void>((done) => {
            screen.write("", () => {
              if (signal.aborted) return done();

              const old = first ? null : holdRows();
              if (!first) screen.reset();
              screen.resize(cols, rows);
              // Keep xterm's time slicing between chunks, even with a full scrollback.
              for (const part of parts) screen.write(part);
              screen.write("", () => {
                painting = false;
                // A tap or keyboard change during replay has already resized the PTY.
                if (!signal.aborted && previous && previous !== replay.grid) {
                  screen.resize(previous.cols, previous.rows);
                }
                if (old instanceof HTMLElement && !signal.aborted) {
                  const painted = screen.onRender(() => {
                    painted.dispose();
                    old.remove();
                  });
                  screen.refresh(0, screen.rows - 1);
                }
                done();
              });
            });
          });
        };

        const read = async (grid: { cols: number; rows: number }) => {
          const stream = await follow.run({
            input: { terminal, server, view: { id: viewer, ...grid } },
            signal,
          });
          let replay: Replay | undefined;
          let first = true;

          const output = (seen: TermSeen) => {
            if (seen.kind === "begin") {
              replay = {
                rows: seen.rows || screen.rows,
                cols: seen.cols || screen.cols,
                parts: [],
                // The opening replay can be in flight when the header or keyboard changes the fit.
                grid: first ? grid : previous,
              };
            }
            if (seen.kind === "data") {
              const bytes = Uint8Array.from(atob(seen.data), (one) => one.charCodeAt(0));
              if (replay) {
                replay.parts.push(bytes);
              } else screen.write(bytes);
            }
          };

          const finish = async (seen: Extract<TermSeen, { kind: "ready" | "end" }>) => {
            if (replay && (seen.kind === "ready" || replay.parts.length)) {
              await paintReplay(replay, first);
              if (signal.aborted) return;
            }

            replay = undefined;
            if (seen.kind === "end") {
              void markTerminal.run({ input: { terminal, state: seen.error ?? "exited" } });
            } else {
              void markTerminal.run({ input: { terminal, state: "live" } });
              if (first) screen.focus();
              first = false;
            }
          };

          for await (const seen of stream) {
            if (signal.aborted) return;
            if (seen.kind === "end") {
              stopInput();
              return finish(seen);
            }
            if (seen.kind === "ready") await finish(seen);
            else output(seen);
          }

          if (signal.aborted) return;
          stopInput();
          return finish({ kind: "end", error: null });
        };
        void document.fonts
          .load(`13px ${look.fontFamily}`)
          .catch(() => undefined)
          .then(() => {
            loaded = true;
            attach();
          });

        return () => {
          quit.abort();
          stopInput();
          clearTimeout(pending);
          sized.disconnect();
          screen.dispose();
        };
      },
    };
    return self;
  },
});
