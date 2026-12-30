import { commands } from "vite-plus/test/browser/context";

import type {
  TerminalTouchCloseResult,
  TerminalTouchEvents,
  TerminalTouchOpenResult,
  TerminalTouchRequest,
} from "./terminal-touch-contract";

export type LinkView = {
  cols: number;
  draw: (data: string) => Promise<void>;
  tap: (col: number, row?: number) => Promise<void>;
  select: () => Promise<void>;
  move: (dy: number) => Promise<void>;
  frame: () => Promise<void>;
  selectionCount: () => Promise<number>;
  openCalls: () => Promise<readonly unknown[][]>;
  askCalls: () => Promise<readonly unknown[][]>;
  openCount: () => Promise<number>;
  askCount: () => Promise<number>;
  setAskReturn: (value: boolean) => Promise<void>;
  clearAsk: () => Promise<void>;
  activeElementIsKey: () => Promise<boolean>;
  typed: () => Promise<readonly string[]>;
  close: () => Promise<void>;
};

type SessionRequest = Exclude<TerminalTouchRequest, { action: "open" }>;

type SessionAction = SessionRequest extends infer R
  ? R extends { session: string }
    ? Omit<R, "session">
    : never
  : never;

const send = (request: TerminalTouchRequest) => {
  const command = (commands as unknown as { terminalTouch?: (request: TerminalTouchRequest) => Promise<unknown> })
    .terminalTouch;

  if (typeof command !== "function") throw new Error("terminalTouch browser command is not registered");

  return command(request);
};

const mergeExitCounts = (raw: string | null) => {
  if (!raw) return;

  const incoming = JSON.parse(raw) as Record<string, unknown>;
  const current = JSON.parse(localStorage.getItem("tinker.exits") ?? "{}") as Record<string, number>;

  for (const [key, value] of Object.entries(incoming)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error("invalid touch exit count for " + key);
    }

    current[key] = (current[key] ?? 0) + value;
  }

  localStorage.setItem("tinker.exits", JSON.stringify(current));
};

type Cleanup = {
  closed: boolean;
  contextGone: boolean;
  pageClosed: boolean | null;
  distinctFromMain: boolean;
  mainStillPresent: boolean;
};

const disposed = (result: Cleanup) =>
  result.closed && result.contextGone && result.distinctFromMain && result.mainStillPresent;

const cleanupOk = (result: Cleanup) => disposed(result) && result.pageClosed === true;

const openFailureOk = (result: Cleanup) => disposed(result) && (result.pageClosed === true || result.pageClosed === null);

const touchEvidenceOk = (touch: TerminalTouchEvents | null) =>
  touch !== null && touch.touchstart > 0 && touch.pointerdown > 0 && touch.pointerType === "touch";

const assertDesktop = (when: string) => {
  const caps = {
    hoverHover: matchMedia("(hover: hover)").matches,
    pointerFine: matchMedia("(pointer: fine)").matches,
    maxTouchPoints: navigator.maxTouchPoints,
  };

  if (!caps.hoverHover || !caps.pointerFine || caps.maxTouchPoints !== 0) {
    throw new Error("main desktop capabilities changed " + when + ": " + JSON.stringify(caps));
  }
};

const verifyClosed = (result: TerminalTouchCloseResult) => {
  if (!cleanupOk(result) || !touchEvidenceOk(result.touch)) {
    throw new Error("terminal touch fixture disposal or touch evidence failed: " + JSON.stringify(result));
  }

  if (!result.exits) throw new Error("terminal touch fixture returned no exit evidence");

  const exits = JSON.parse(result.exits) as Record<string, unknown>;

  if (Object.keys(exits).length === 0) throw new Error("terminal touch fixture returned empty exit evidence");

  if (!result.ok) throw new Error(result.error ?? "terminal touch fixture close failed");
};

/** Mount the real terminal fixture in a disposable 390x844 touch BrowserContext. */
export async function openTerminalTouch() {
  assertDesktop("before open");

  const result = (await send({ action: "open" })) as TerminalTouchOpenResult;

  if (!result.ok) {
    mergeExitCounts(result.exits);

    const suffix = openFailureOk(result) ? "" : " (disposal not proven)";

    throw new Error(result.error + suffix);
  }

  if (!result.distinctFromMain || !result.mainStillPresent) {
    const closed = (await send({ action: "close", session: result.session })) as TerminalTouchCloseResult;

    mergeExitCounts(closed.exits);
    assertDesktop("after close");

    if (!cleanupOk(closed)) throw new Error("disposable terminal context cleanup failed");

    throw new Error("disposable terminal context is not distinct from the main desktop context");
  }

  assertDesktop("after open");

  const session = result.session;
  const action = (request: SessionAction) => send({ ...request, session } as TerminalTouchRequest);
  let closed = false;

  const close = async () => {
    if (closed) return;

    closed = true;

    const closedResult = (await action({ action: "close" })) as TerminalTouchCloseResult;

    mergeExitCounts(closedResult.exits);
    assertDesktop("after close");

    verifyClosed(closedResult);
  };

  const view: LinkView = {
    cols: result.cols,
    draw: async (data) => {
      await action({ action: "draw", data });
    },
    tap: async (col, row = 0) => {
      await action({ action: "tap", col, row });
    },
    select: async () => {
      await action({ action: "select" });
    },
    move: async (dy) => {
      await action({ action: "move", dy });
    },
    frame: async () => {
      await action({ action: "frame" });
    },
    selectionCount: async () => (await action({ action: "selectionCount" })) as number,
    openCalls: async () => (await action({ action: "openCalls" })) as unknown[][],
    askCalls: async () => (await action({ action: "askCalls" })) as unknown[][],
    openCount: async () => ((await action({ action: "openCalls" })) as unknown[][]).length,
    askCount: async () => ((await action({ action: "askCalls" })) as unknown[][]).length,
    setAskReturn: async (value) => {
      await action({ action: "setAskReturn", value });
    },
    clearAsk: async () => {
      await action({ action: "clearAsk" });
    },
    activeElementIsKey: async () => (await action({ action: "activeElementIsKey" })) as boolean,
    typed: async () => (await action({ action: "typed" })) as string[],
    close,
  };

  return { view, caps: result.caps };
}
