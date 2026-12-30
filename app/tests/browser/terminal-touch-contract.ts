/** Typed wire contract for the test-only disposable terminal touch command. */

export type TerminalTouchCapabilities = {
  hoverHover: boolean;
  hoverNone: boolean;
  pointerFine: boolean;
  pointerCoarse: boolean;
  pointerNone: boolean;
  maxTouchPoints: number;
  innerWidth: number;
  innerHeight: number;
};

export type TerminalTouchEvents = {
  touchstart: number;
  touchend: number;
  pointerdown: number;
  pointerType: string;
};

export type TerminalTouchCleanup = {
  closed: boolean;
  contextGone: boolean;
  pageClosed: boolean | null;
  distinctFromMain: boolean;
  mainStillPresent: boolean;
};

export type TerminalTouchOpenResult =
  | ({ ok: true; session: string; cols: number; caps: TerminalTouchCapabilities } & TerminalTouchCleanup)
  | ({ ok: false; error: string; exits: string | null } & TerminalTouchCleanup);

export type TerminalTouchCloseResult = {
  ok: boolean;
  error: string | null;
  exits: string | null;
  touch: TerminalTouchEvents | null;
} & TerminalTouchCleanup;

export type TerminalTouchRequest =
  | { action: "open" }
  | { action: "draw"; session: string; data: string }
  | { action: "tap"; session: string; col: number; row?: number }
  | { action: "select"; session: string }
  | { action: "move"; session: string; dy: number }
  | { action: "frame"; session: string }
  | { action: "selectionCount"; session: string }
  | { action: "openCalls"; session: string }
  | { action: "askCalls"; session: string }
  | { action: "setAskReturn"; session: string; value: boolean }
  | { action: "clearAsk"; session: string }
  | { action: "activeElementIsKey"; session: string }
  | { action: "typed"; session: string }
  | { action: "close"; session: string };
