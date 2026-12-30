import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import type {
  TerminalTouchCapabilities,
  TerminalTouchCloseResult,
  TerminalTouchEvents,
  TerminalTouchOpenResult,
  TerminalTouchRequest,
} from "./terminal-touch-contract";

type Session = {
  disposable: any;
  page: any;
  cdp: any;
  browser: any;
  mainContext: any;
  closed: boolean;
};

type SessionOnly = Exclude<TerminalTouchRequest, { action: "open" | "close" }>;
type Handler = (session: Session, request: SessionOnly) => Promise<unknown>;

const sessions = new Map<string, Session>();
const htmlName = "terminal-touch-fixture.html";
const moduleName = "terminal-touch-fixture.tsx";

const errorOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const cleanupShape = (session: Session) => ({
  closed: session.closed,
  contextGone: !session.browser.contexts().includes(session.disposable),
  pageClosed: typeof session.page?.isClosed === "function" ? session.page.isClosed() : null,
  distinctFromMain: session.disposable !== session.mainContext,
  mainStillPresent: session.browser.contexts().includes(session.mainContext),
});

const readExits = async (page: any) => {
  await page.evaluate(() => Promise.resolve());
  return (await page.evaluate(() => localStorage.getItem("tinker.exits"))) as string | null;
};

const readTouch = async (page: any): Promise<TerminalTouchEvents> =>
  (await page.evaluate(() => (window as any).__terminalTouchFixture.touchEvents())) as TerminalTouchEvents;

const sessionOf = (id: string) => {
  const session = sessions.get(id);

  if (!session) throw new Error("unknown terminal touch session");

  return session;
};

const cellAt = async (session: Session, col: number, row: number) => {
  if (!Number.isFinite(col) || !Number.isFinite(row)) throw new Error("invalid terminal cell");

  const at = (await session.page.evaluate(
    (input: { col: number; row: number }) => (window as any).__terminalTouchFixture.cell(input.col, input.row),
    { col, row },
  )) as { x: number; y: number };

  if (!Number.isFinite(at?.x) || !Number.isFinite(at?.y)) throw new Error("invalid terminal cell position");

  return at;
};

const checkTouchEvidence = (evidence: TerminalTouchEvents) => {
  if (
    evidence.touchstart < 1 ||
    evidence.touchend < 1 ||
    evidence.pointerdown < 1 ||
    evidence.pointerType !== "touch"
  ) {
    throw new Error("real terminal touch events not observed: " + JSON.stringify(evidence));
  }
};

const touchGesture = async (
  session: Session,
  col: number,
  row: number,
  kind: "tap" | "hold" | "drag",
  dy = 0,
) => {
  const at = await cellAt(session, col, row);

  await session.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });

  if (kind === "hold") await new Promise((resolve) => setTimeout(resolve, 620));

  if (kind === "drag") {
    const to = { ...at, y: at.y + dy };

    await session.cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });

    if (dy === 7) await new Promise((resolve) => setTimeout(resolve, 620));
  }

  await session.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

  checkTouchEvidence(await readTouch(session.page));
};

const originOf = (context: any) => {
  try {
    return new URL(context.page.url()).origin;
  } catch {
    return null;
  }
};

const requireOrigin = (origin: string | null) => {
  if (!origin) throw new Error("unexpected browser test origin");
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(origin)) {
    throw new Error("unexpected browser test origin");
  }

  return origin;
};

const browserOf = (context: any) => {
  const mainContext = context.context;
  const browser = mainContext?.browser?.() ?? null;

  if (!browser) throw new Error("terminal touch fixture requires a Playwright browser context");

  return { mainContext, browser };
};

const fixturePaths = (root: string) => {
  if (!root || typeof root !== "string") throw new Error("missing browser project root");

  const htmlPath = resolve(root, "tests/browser", htmlName);
  const modulePath = resolve(root, "tests/browser", moduleName);

  if (!existsSync(htmlPath)) throw new Error("missing terminal touch fixture files");
  if (!existsSync(modulePath)) throw new Error("missing terminal touch fixture files");

  return { htmlPath, modulePath };
};

const newSession = (disposable: any, browser: any, mainContext: any) => {
  const session: Session = { disposable, page: null, cdp: null, browser, mainContext, closed: false };

  disposable.on("close", () => {
    session.closed = true;
  });

  return session;
};

const serveFixture = async (
  session: Session,
  disposable: any,
  origin: string,
  paths: { htmlPath: string; modulePath: string },
) => {
  session.page = await disposable.newPage();
  session.cdp = await disposable.newCDPSession(session.page);

  await session.page.goto(`${origin}/@fs${encodeURI(paths.htmlPath)}`, { waitUntil: "domcontentloaded" });

  const moduleUrl = `${origin}/@fs${encodeURI(paths.modulePath)}`;

  await session.page.evaluate(
    async (input: { moduleUrl: string; refreshUrl: string }) => {
      // Vitest's browser client transforms dynamic imports in app modules to
      // globalThis.__vitest_browser_runner__.wrapDynamicImport(...). This raw fixture page does not
      // load that client; install the pass-through its worker transform uses only when absent, so
      // real module errors still propagate.
      if (!(window as any).__vitest_browser_runner__) {
        (window as any).__vitest_browser_runner__ = {
          wrapDynamicImport: (factory: () => Promise<unknown>) => factory(),
        };
      }

      const refresh = await import(input.refreshUrl);

      refresh.injectIntoGlobalHook(window);
      (window as any).$RefreshReg$ = () => {};
      (window as any).$RefreshSig$ = () => (type: unknown) => type;

      await import(input.moduleUrl);
    },
    { moduleUrl, refreshUrl: "/@react-refresh" },
  );
  await session.page.waitForFunction(() => Boolean((window as any).__terminalTouchFixture));
};

const mountFixture = async (session: Session) =>
  (await session.page.evaluate(async () => (window as any).__terminalTouchFixture.mount())) as {
    cols: number;
    caps: TerminalTouchCapabilities;
  };

const exitsOrNull = async (page: any) => {
  try {
    return await readExits(page);
  } catch {
    return null;
  }
};

const closeQuietly = async (disposable: any) => {
  try {
    await disposable.close();
  } catch {
    // cleanupShape reports the observed state after the attempt
  }
};

const failOpen = async (
  disposable: any,
  session: Session,
  error: unknown,
): Promise<TerminalTouchOpenResult> => {
  let exits: string | null = null;

  if (session.page) exits = await exitsOrNull(session.page);

  await closeQuietly(disposable);

  return { ok: false, error: errorOf(error), exits, ...cleanupShape(session) };
};

const open = async (context: any, root: string): Promise<TerminalTouchOpenResult> => {
  const { mainContext, browser } = browserOf(context);
  const origin = requireOrigin(originOf(context));
  const paths = fixturePaths(root);
  const disposable = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } });
  const session = newSession(disposable, browser, mainContext);

  try {
    await serveFixture(session, disposable, origin, paths);

    const mounted = await mountFixture(session);
    const id = randomUUID();

    sessions.set(id, session);

    return { ok: true, session: id, cols: mounted.cols, caps: mounted.caps, ...cleanupShape(session) };
  } catch (error) {
    return failOpen(disposable, session, error);
  }
};

const captureClose = async (session: Session) => {
  let error: string | null = null;
  let exits: string | null = null;
  let touch: TerminalTouchEvents | null = null;

  try {
    await session.page.evaluate(async () => (window as any).__terminalTouchFixture.close());
  } catch (cause) {
    error = errorOf(cause);
  }

  try {
    exits = await readExits(session.page);
    touch = await readTouch(session.page);
  } catch (cause) {
    if (!error) error = errorOf(cause);
  }

  try {
    await session.disposable.close();
  } catch (cause) {
    if (!error) error = errorOf(cause);
  }

  return { error, exits, touch };
};

const closeSession = async (id: string): Promise<TerminalTouchCloseResult> => {
  const session = sessionOf(id);
  const captured = await captureClose(session);

  sessions.delete(id);

  return { ok: captured.error === null, ...captured, ...cleanupShape(session) };
};

const sendPage = (session: Session, method: string, ...args: unknown[]) =>
  session.page.evaluate(
    (input: { method: string; args: unknown[] }) => (window as any).__terminalTouchFixture[input.method](...input.args),
    { method, args },
  );

const handlers: Record<SessionOnly["action"], Handler> = {
  draw: async (session, request) => {
    const data = (request as Extract<SessionOnly, { action: "draw" }>).data;

    if (typeof data !== "string" || data.length > 8192) throw new Error("invalid terminal data");

    await sendPage(session, "draw", data);

    return null;
  },
  tap: async (session, request) => {
    const { col, row } = request as Extract<SessionOnly, { action: "tap" }>;

    await touchGesture(session, col, row ?? 0, "tap");

    return null;
  },
  select: async (session) => {
    await touchGesture(session, 4, 0, "hold");

    return null;
  },
  move: async (session, request) => {
    const { dy } = request as Extract<SessionOnly, { action: "move" }>;

    if (!Number.isFinite(dy)) throw new Error("invalid move distance");
    if (Math.abs(dy) > 2000) throw new Error("invalid move distance");

    await touchGesture(session, 4, 6, "drag", dy);

    return null;
  },
  frame: async (session) => {
    await session.page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

    return null;
  },
  selectionCount: (session) => sendPage(session, "selectionCount"),
  openCalls: (session) => sendPage(session, "openCalls"),
  askCalls: (session) => sendPage(session, "askCalls"),
  setAskReturn: async (session, request) => {
    const { value } = request as Extract<SessionOnly, { action: "setAskReturn" }>;

    if (typeof value !== "boolean") throw new Error("invalid ask return value");

    await sendPage(session, "setAskReturn", value);

    return null;
  },
  clearAsk: async (session) => {
    await sendPage(session, "clearAsk");

    return null;
  },
  activeElementIsKey: (session) => sendPage(session, "activeElementIsKey"),
  typed: (session) => sendPage(session, "typed"),
};

/** Test-only typed browser command for disposable terminal touch fixture contexts. */
export async function terminalTouchCommand(
  context: any,
  request: TerminalTouchRequest,
  root: string,
): Promise<unknown> {
  if (!request || typeof request !== "object") throw new Error("invalid terminal touch request");
  if (request.action === "open") return open(context, root);
  if (request.action === "close") return closeSession(request.session);

  const handler = handlers[request.action as SessionOnly["action"]];

  if (!handler) throw new Error("unknown terminal touch action");

  return handler(sessionOf(request.session), request as SessionOnly);
}
