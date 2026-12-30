import { commands } from "vite-plus/test/browser/context";

import type {
  TerminalTouchCapabilities,
  TerminalTouchCloseResult,
  TerminalTouchEvents,
  TerminalTouchOpenResult,
  TerminalTouchRequest,
} from "./terminal-touch-contract";

export type CloseOptions = { requireEvidence?: boolean };

export type CleanupFailure = { stage: string; error: string };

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
  close: (options?: CloseOptions) => Promise<void>;
};

type SessionRequest = Exclude<TerminalTouchRequest, { action: "open" }>;

type SessionAction = SessionRequest extends infer R
  ? R extends { session: string }
    ? Omit<R, "session">
    : never
  : never;

type Cleanup = {
  closed: boolean;
  contextGone: boolean;
  pageClosed: boolean | null;
  distinctFromMain: boolean;
  mainStillPresent: boolean;
};

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const cleanupError = (failures: CleanupFailure[]) => {
  const error = new Error(
    "terminal touch cleanup failed:\n" + failures.map((failure) => `- ${failure.stage}: ${failure.error}`).join("\n"),
  ) as Error & { cleanupFailures: CleanupFailure[] };

  error.cleanupFailures = failures;

  return error;
};

export const cleanupFailuresOf = (error: unknown): CleanupFailure[] => {
  if (error && typeof error === "object" && Array.isArray((error as { cleanupFailures?: unknown }).cleanupFailures)) {
    return (error as { cleanupFailures: CleanupFailure[] }).cleanupFailures;
  }

  return [{ stage: "cleanup", error: errorMessage(error) }];
};

export const failureWithCleanup = (primary: unknown, cleanupFailures: CleanupFailure[]) => {
  if (cleanupFailures.length === 0) return primary instanceof Error ? primary : new Error(String(primary));

  const error = primary instanceof Error ? primary : new Error(String(primary));
  const existing = (error as { cleanupFailures?: CleanupFailure[] }).cleanupFailures;
  const merged = Array.isArray(existing) ? [...existing, ...cleanupFailures] : [...cleanupFailures];

  error.message = `${error.message}\n[cleanup failures]\n${merged.map((failure) => `- ${failure.stage}: ${failure.error}`).join("\n")}`;
  (error as Error & { cleanupFailures: CleanupFailure[] }).cleanupFailures = merged;

  return error;
};

const send = (request: TerminalTouchRequest) => {
  const command = (commands as unknown as { terminalTouch?: (request: TerminalTouchRequest) => Promise<unknown> })
    .terminalTouch;

  if (typeof command !== "function") throw new Error("terminalTouch browser command is not registered");

  return command(request);
};

const parseExits = (raw: string | null) => {
  if (!raw) return null;

  const parsed = JSON.parse(raw) as unknown;

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid touch exit counts");
  }

  return parsed as Record<string, unknown>;
};

const hasPositiveExitEvidence = (raw: string | null) => {
  try {
    const parsed = parseExits(raw);

    return parsed !== null && Object.keys(parsed).length > 0;
  } catch {
    return false;
  }
};

const mergeExitCounts = (raw: string) => {
  const incoming = parseExits(raw);

  if (!incoming) throw new Error("invalid touch exit counts");

  const current = JSON.parse(localStorage.getItem("tinker.exits") ?? "{}") as Record<string, number>;

  for (const [key, value] of Object.entries(incoming)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error("invalid touch exit count for " + key);
    }

    current[key] = (current[key] ?? 0) + value;
  }

  localStorage.setItem("tinker.exits", JSON.stringify(current));
};

const disposed = (result: Cleanup) =>
  result.closed && result.contextGone && result.distinctFromMain && result.mainStillPresent;

const cleanupOk = (result: Cleanup) => disposed(result) && result.pageClosed === true;

const openFailureOk = (result: Cleanup) => disposed(result) && (result.pageClosed === true || result.pageClosed === null);

const touchEvidenceOk = (touch: TerminalTouchEvents | null) =>
  touch !== null &&
  touch.touchstart > 0 &&
  touch.touchend > 0 &&
  touch.pointerdown > 0 &&
  touch.pointerType === "touch";

const cleanupFlags = (result: Cleanup) =>
  JSON.stringify({
    closed: result.closed,
    contextGone: result.contextGone,
    pageClosed: result.pageClosed,
    distinctFromMain: result.distinctFromMain,
    mainStillPresent: result.mainStillPresent,
  });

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

const desktopCheck = (when: string, failures: CleanupFailure[]) => {
  try {
    assertDesktop(when);
  } catch (error) {
    failures.push({ stage: "desktop " + when, error: errorMessage(error) });
  }
};

const attemptExitMerge = (raw: string | null, failures: CleanupFailure[]) => {
  if (raw === null) {
    failures.push({ stage: "exit capture", error: "no exit counts returned" });

    return;
  }

  try {
    mergeExitCounts(raw);
  } catch (error) {
    failures.push({ stage: "exit merge", error: errorMessage(error) });
  }
};

const noteDisposal = (result: Cleanup, ok: (one: Cleanup) => boolean, failures: CleanupFailure[]) => {
  if (!ok(result)) failures.push({ stage: "disposal", error: cleanupFlags(result) });
};

const noteEvidence = (result: TerminalTouchCloseResult, failures: CleanupFailure[]) => {
  if (!touchEvidenceOk(result.touch)) {
    failures.push({ stage: "touch evidence", error: JSON.stringify(result.touch) });
  }

  if (!hasPositiveExitEvidence(result.exits)) {
    failures.push({ stage: "exit evidence", error: "missing positive exit counts" });
  }
};

const noteCloseResult = (
  result: TerminalTouchCloseResult,
  requireEvidence: boolean,
  failures: CleanupFailure[],
) => {
  noteDisposal(result, cleanupOk, failures);

  if (requireEvidence) noteEvidence(result, failures);

  if (!result.ok) {
    failures.push({ stage: "fixture close", error: result.error ?? "terminal touch fixture close failed" });
  }
};

const runClose = async (session: string, requireEvidence: boolean) => {
  const failures: CleanupFailure[] = [];
  let result: TerminalTouchCloseResult | null = null;

  try {
    result = (await send({ action: "close", session })) as TerminalTouchCloseResult;
  } catch (error) {
    failures.push({ stage: "close", error: errorMessage(error) });
  }

  if (result) attemptExitMerge(result.exits, failures);

  desktopCheck("after close", failures);

  if (result) noteCloseResult(result, requireEvidence, failures);

  return failures;
};

const createClose = (session: string) => {
  let closed = false;

  return async (options: CloseOptions = {}) => {
    if (closed) return;

    closed = true;

    const requireEvidence = options.requireEvidence !== false;
    const failures = await runClose(session, requireEvidence);

    if (failures.length > 0) throw cleanupError(failures);
  };
};

const disposeWithPrimary = async (primary: unknown, close: (options?: CloseOptions) => Promise<void>) => {
  const failures: CleanupFailure[] = [];

  try {
    await close({ requireEvidence: false });
  } catch (error) {
    failures.push(...cleanupFailuresOf(error));
  }

  throw failureWithCleanup(primary, failures);
};

const verifyOpened = (
  result: Extract<TerminalTouchOpenResult, { ok: true }>,
  verifyCaps?: (caps: TerminalTouchCapabilities) => void,
) => {
  if (!result.distinctFromMain || !result.mainStillPresent) {
    throw new Error("disposable terminal context is not distinct from the main desktop context");
  }

  assertDesktop("after open");
  verifyCaps?.(result.caps);
};

const buildView = (
  result: Extract<TerminalTouchOpenResult, { ok: true }>,
  close: (options?: CloseOptions) => Promise<void>,
): LinkView => {
  const session = result.session;
  const action = (request: SessionAction) => send({ ...request, session } as TerminalTouchRequest);

  return {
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
};

/** Mount the real terminal fixture in a disposable 390x844 touch BrowserContext. */
export async function openTerminalTouch(verifyCaps?: (caps: TerminalTouchCapabilities) => void) {
  assertDesktop("before open");

  let result: TerminalTouchOpenResult;

  try {
    result = (await send({ action: "open" })) as TerminalTouchOpenResult;
  } catch (error) {
    const failures: CleanupFailure[] = [];

    desktopCheck("after failed open", failures);

    throw failureWithCleanup(error, failures);
  }

  if (!result.ok) {
    const failures: CleanupFailure[] = [];

    attemptExitMerge(result.exits, failures);
    desktopCheck("after failed open", failures);
    noteDisposal(result, openFailureOk, failures);

    throw failureWithCleanup(result.error, failures);
  }

  const close = createClose(result.session);

  try {
    verifyOpened(result, verifyCaps);

    const view = buildView(result, close);

    return { view, caps: result.caps };
  } catch (error) {
    return disposeWithPrimary(error, close);
  }
}
