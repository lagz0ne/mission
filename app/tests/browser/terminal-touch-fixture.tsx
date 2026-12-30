import { setUp } from "./terminal-fixture";

import "@/style.css";

type Fixture = {
  cols: number;
  caps: {
    hoverHover: boolean;
    hoverNone: boolean;
    pointerFine: boolean;
    pointerCoarse: boolean;
    pointerNone: boolean;
    maxTouchPoints: number;
    innerWidth: number;
    innerHeight: number;
  };
};

type TouchEvents = { touchstart: number; touchend: number; pointerdown: number; pointerType: string };

let term: Awaited<ReturnType<typeof setUp>> | null = null;
let originalOpen: typeof window.open | null = null;
let originalConfirm: typeof window.confirm | null = null;
let askReturn = false;
let openCalls: unknown[][] = [];
let askCalls: unknown[][] = [];
let screen: HTMLElement | null = null;
let fitCols = 0;
let drawCount = 0;
let touchEvents: TouchEvents = { touchstart: 0, touchend: 0, pointerdown: 0, pointerType: "" };

const shown = () => term?.host.querySelector(".xterm-rows")?.textContent ?? "";
const key = () => term?.host.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea") ?? null;
const rows = () => (screen ? Array.from(screen.querySelectorAll<HTMLElement>(".xterm-rows > div")) : []);

const until = async (check: () => boolean, timeout = 5000) => {
  const end = performance.now() + timeout;

  while (!check()) {
    if (performance.now() > end) throw new Error("terminal fixture timed out");

    await new Promise(requestAnimationFrame);
  }
};

const caps = () => ({
  hoverHover: matchMedia("(hover: hover)").matches,
  hoverNone: matchMedia("(hover: none)").matches,
  pointerFine: matchMedia("(pointer: fine)").matches,
  pointerCoarse: matchMedia("(pointer: coarse)").matches,
  pointerNone: matchMedia("(pointer: none)").matches,
  maxTouchPoints: navigator.maxTouchPoints,
  innerWidth: window.innerWidth,
  innerHeight: window.innerHeight,
});

const watchTouch = () => {
  touchEvents = { touchstart: 0, touchend: 0, pointerdown: 0, pointerType: "" };

  document.addEventListener(
    "touchstart",
    () => {
      touchEvents.touchstart += 1;
    },
    { capture: true },
  );

  document.addEventListener(
    "touchend",
    () => {
      touchEvents.touchend += 1;
    },
    { capture: true },
  );

  document.addEventListener(
    "pointerdown",
    (event) => {
      touchEvents.pointerdown += 1;
      touchEvents.pointerType = event.pointerType;
    },
    { capture: true },
  );
};

const installOpeners = () => {
  originalOpen = window.open;
  originalConfirm = window.confirm;
  openCalls = [];
  askCalls = [];
  askReturn = false;

  window.open = ((...args: Parameters<typeof window.open>) => {
    openCalls.push([...args]);
    return null;
  }) as typeof window.open;

  window.confirm = (message?: string) => {
    askCalls.push([message]);
    return askReturn;
  };
};

const mount = async (): Promise<Fixture> => {
  watchTouch();

  term = await setUp("/terminals/t1?space=w1", [], [], undefined, [], 390);

  installOpeners();

  await until(() => shown().includes("hello from"));

  screen = term.host.querySelector<HTMLElement>(".xterm-screen");

  if (!screen) throw new Error("missing xterm screen");

  fitCols = Number(JSON.parse(term.typed[0]!.slice(3)).cols);

  return { cols: fitCols, caps: caps() };
};

const draw = async (data: string) => {
  if (!term) throw new Error("terminal fixture not mounted");

  const end = "ready" + ++drawCount;

  term.screens.get("t1")!({ kind: "data", data: btoa("\x1b[2J\x1b[H" + data + "\r\n" + end) });

  await until(() => shown().includes(end));

  key()?.blur();

  term.typed.length = 0;
};

const cell = (column: number, row: number) => {
  const line = rows()[row];

  if (!line) throw new Error("missing terminal row " + row);

  const rect = line.getBoundingClientRect();

  return {
    x: rect.left + ((column + 0.5) * rect.width) / fitCols,
    y: rect.top + rect.height / 2,
  };
};

const restoreOpeners = () => {
  if (originalOpen) window.open = originalOpen;
  if (originalConfirm) window.confirm = originalConfirm;
};

const close = async () => {
  const current = term;

  term = null;

  if (!current) {
    restoreOpeners();

    return;
  }

  try {
    restoreOpeners();

    await current.close();
  } finally {
    restoreOpeners();
  }
};

const api = {
  mount,
  draw,
  cell,
  close,
  selectionCount: () => (screen ? screen.querySelectorAll(".xterm-selection > div").length : 0),
  activeElementIsKey: () => document.activeElement === key(),
  typed: () => [...(term?.typed ?? [])],
  openCalls: () => openCalls.map((args) => [...args]),
  askCalls: () => askCalls.map((args) => [...args]),
  setAskReturn: (value: boolean) => {
    askReturn = value;
  },
  clearAsk: () => {
    askCalls = [];
  },
  touchEvents: () => ({ ...touchEvents }),
};

(window as any).__terminalTouchFixture = api;
export type TerminalTouchFixture = typeof api;
