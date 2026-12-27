import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import "@/style.css";
import { ownTextOf } from "@/inspect/tab";
import { type Pairing, PRIVATE_LOGIN } from "@/paseo/account-contract";
import { RemoteLogin } from "@/paseo/account-controls";
import { accountLogin } from "@/paseo/accounts.server";
import type { TermSeen } from "@/paseo/contract";
import { loginTerminal } from "@/paseo/login-terminal.server";
import { signInDialog } from "@/paseo/pair-dialog";
import { PairDialog } from "@/paseo/pairing";
import { cli } from "@/paseo/profile-cli.server";
import { SignIn } from "@/paseo/sign-in";

import { fakeBook, openAccounts } from "./accounts-place";
import { fakeLink, joining, pairNow, tabSide } from "./paseo-side";

const short = "https://claude.ai/oauth/authorize?" + "Fake_-".repeat(7) + "123";

const approval =
  "https://claude.ai/oauth/authorize?code=true&state=test&response_type=code&code_challenge=test";

const device = "FAKE-1234";
const typed = "fake-response";
const first = () => exits({ store: localStorage });

async function fixture() {
  let output: (event: TermSeen) => void = () => undefined;
  const send = (value: string) => output({ kind: "data", data: btoa(value) });
  const sent: string[] = [];
  const killed: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args, server) => {
      if (method === "killTerminal") killed.push(server ?? "here");
      const answers: Record<string, unknown> = {
        getLastServerInfoMessage: { serverId: server ?? "here" },
        getDaemonConfig: { config: { providers: {} } },
        getProvidersSnapshot: { entries: [] },
        listHosts: { hosts: [] },
        listProviderUsage: { providers: [] },
        fetchAgents: { entries: [], pageInfo: { nextCursor: null } },
      };
      return answers[method] ?? {};
    },
    term: (_id, listener, server, size) => {
      expect(size?.()?.cols).toBeGreaterThanOrEqual(256);
      output = listener;
      if (server) send("https://auth.openai.com/codex/device\r\n" + device + "\r\n");
      return () => {
        output = () => undefined;
      };
    },
    input: (_id, message) => {
      if (message.type === "input") sent.push(message.data);
    },
  });
  const run = async () => ({
    code: 0,
    out: JSON.stringify({ loggedIn: true, email: "ann@example.com" }),
  });
  const { live, server } = await joining(fake.link, {
    first,
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, feed: run, where: async (name: string) => name })),
      preset(
        loginTerminal,
        async () => async (host: string | undefined, title: string, args: string[]) => {
          expect(title).toBe(PRIVATE_LOGIN);
          expect(args.at(-1)).toBe(host ? "--device-auth" : "login");
          return { id: "private", dir: "/scratch" };
        },
      ),
      preset(accountLogin, async () => "yes" as const),
    ],
  });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let tab = live;
  const draw = () =>
    act(async () =>
      root.render(
        <ScopeProvider scope={tab}>
          <main className="mx-auto max-w-lg p-4">
            <h1 className="mb-6 text-xl font-bold">Accounts</h1>
            <section className="rounded-lg border p-4">
              <h2>Claude</h2>
              <SignIn
                profile={{
                  id: "claude",
                  label: "Claude",
                  base: "claude",
                  enabled: true,
                  status: "ready",
                  signedIn: "no",
                  custom: false,
                  how: "",
                  usage: { plan: "", windows: [], note: "" },
                }}
              />
              <h2>Codex</h2>
              <RemoteLogin server="away" id="codex" />
            </section>
          </main>
          <PairDialog />
        </ScopeProvider>,
      ),
    );
  await draw();
  return {
    send,
    sent,
    killed,
    tab,
    host,

    reload: async () => {
      await act(async () => root.render(null));
      tab = await createScope({
        capsules: [first(), memory.client({ peer: server }), ...tabSide()],
      }).ready;
      await draw();
    },
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      if (tab !== live) await tab.close();
      await live.close();
      sessionStorage.removeItem("accounts.pendingSignIn");
    },
  };
}

async function tap(label: string) {
  const button = () =>
    [...document.querySelectorAll<HTMLButtonElement>("[data-pair] button")].find(
      (b) => b.textContent === label,
    );
  await expect.poll(button).toBeTruthy();
  await act(async () => button()?.click());
}

async function shot(step: string) {
  if (!import.meta.env.VITE_SHOT) return;
  for (const width of [390, 1400]) {
    await page.viewport(width, width === 390 ? 844 : 900);
    for (const theme of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", theme === "dark");
      await document.fonts.ready;
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished),
      );
      await page.screenshot({
        path: "../../.shots/sign-" + step + "-" + width + "-" + theme + ".png",
      });
    }
  }
}

test("Accounts keeps the link and typed code through reload, sends only on Finish, retries and cancels", async () => {
  const made = await fixture();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const field = () => document.querySelector<HTMLInputElement>("#approval-code");
  const text = () => document.querySelector("[data-pair]")?.textContent;
  try {
    await act(async () => made.host.querySelector("button")?.click());
    await expect.poll(text).toContain("Getting the link");
    made.send("\x1b]8;;" + short.slice(0, 43));
    made.send(short.slice(43) + "\x07" + short + "\x1b]8;;\x07\r\nPaste code here if prompted > ");
    await tap("Open the sign-in page");
    expect(open).toHaveBeenCalledWith(short, "_blank", "noopener,noreferrer");

    expect(field()?.type).toBe("text");
    expect(made.tab.run(ownTextOf, { input: { element: field()! } })).toBe("");
    await page.getByLabelText("Paste the code").fill(typed);
    await expect.poll(() => field()?.value).toBe(typed);
    expect(made.sent).toEqual([]);
    expect(JSON.stringify(sessionStorage)).not.toContain(typed);
    expect(JSON.stringify(sessionStorage)).not.toContain(short);

    await made.reload();
    await expect.poll(() => field()?.value).toBe(typed);
    await tap("Finish");
    expect(made.sent).toEqual([typed + "\r"]);
    made.send("\r\nInvalid authorization code: private reason\r\n");
    await expect.poll(text).toContain("Get a new link");
    expect(text()).not.toContain("private reason");

    await tap("Get a new link");
    await expect.poll(text).toContain("Getting the link");
    made.send("\x1b]8;;" + approval + "\x1b\\short\x1b]8;;\x07");
    await expect.poll(() => field()?.value).toBe("");
    await page.getByLabelText("Paste the code").fill("replacement");
    await tap("Finish");
    made.send("\r\nMISSION_LOGIN_OK\r\n");
    await expect.poll(text).toContain("Signed in as ann@example.com");
    await tap("Done");
    expect(sessionStorage.getItem("accounts.pendingSignIn")).toBeNull();

    await act(async () => made.host.querySelector("button")?.click());
    await tap("Cancel");
    await expect.poll(() => made.killed.length).toBe(3);
  } finally {
    open.mockRestore();
    await made.close();
    document.documentElement.classList.remove("dark");
    await page.viewport(1024, 768);
  }
}, 30000);

test("a linked Codex device sign-in shows its code but leaves it out of inspection and waits by itself", async () => {
  const made = await fixture();
  try {
    await act(async () => made.host.querySelectorAll("button")[1]?.click());
    const field = () => document.querySelector<HTMLInputElement>("[aria-label='Device code']");
    await expect.poll(() => field()?.value).toBe(device);
    expect(document.querySelector("[aria-label='Copy code']")).toBeTruthy();
    expect(made.tab.run(ownTextOf, { input: { element: field()! } })).toBe("");
    expect(JSON.stringify(sessionStorage)).not.toContain(device);
    await page.viewport(390, 844);
    const dialog = document.querySelector<HTMLElement>("[data-pair]")!;
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);

    made.send("\r\nMISSION_LOGIN_OK\r\n");
    await expect
      .poll(() => document.querySelector("[data-pair]")?.textContent)
      .toContain("Signed in");
    expect(made.sent).toEqual([]);
    expect(made.killed).toEqual(["away"]);
    await tap("Done");
  } finally {
    await made.close();
    document.documentElement.classList.remove("dark");
    await page.viewport(1024, 768);
  }
}, 20000);

test("the account and machine stay in view above the keyboard and the main button follows the code", async () => {
  const book = fakeBook();
  const account = book.logins.find((row) => row.key === "claude-old")!;
  account.name = "jo@example.com";
  const studio = { server: "away", serverName: "Studio" };
  Object.assign(account.places[0]!, studio, { signInLabel: account.name });
  Object.assign(book.logins.find((row) => row.key === "claude-ann")!.places[0]!, studio);
  // Same address at home alone must not warn on Studio.
  book.logins.find((row) => row.key === "claude-work")!.places[0]!.signInLabel = account.name;

  book.servers.push({ server: "away", name: "Studio", note: "" });
  const codex = book.logins.find((row) => row.harness === "codex")!;
  Object.assign(codex.places[0]!, { server: "away", serverName: "Studio", signedIn: false });

  const waiting: Pairing = { phase: "waiting", attempt: "fake", message: "Getting the link…" };
  let next: Pairing = waiting;
  const asks: string[] = [];
  pairNow.answer = (input) => {
    asks.push(input.action);
    return next;
  };

  const one = await openAccounts({ book });
  const box = () => document.querySelector<HTMLElement>("[data-pair]")!;
  const button = (text: string) =>
    [...box().querySelectorAll("button")].find((b) => b.textContent === text)!;

  const go = async (key: string, name: string) => {
    await one.atAccount(key, name);
    const sign = () =>
      [...one.main().querySelectorAll<HTMLElement>("button[data-row]")].find((row) =>
        row.textContent?.startsWith("Sign in again"),
      );
    await expect.poll(sign).toBeTruthy();
    await one.tap(sign()!, "bottom");
    await expect.poll(box).toBeTruthy();
  };
  try {
    await page.viewport(390, 844);
    await one.atList();
    await go("claude-old", "jo@example.com");
    expect(box().textContent).toContain("Sign in to jo@example.com on Studio");
    expect(button("Cancel").classList.contains("border-transparent")).toBe(true);

    await shot("waiting");

    next = { ...waiting, url: short };
    const field = page.getByLabelText("Paste the code");
    await expect.poll(() => button("Finish")).toBeTruthy();
    expect(button("Finish").disabled).toBe(true);
    expect(button("Open the sign-in page").classList.contains("bg-primary")).toBe(true);

    expect(box().textContent).toContain("Use jo@example.com");
    expect(button("Copy the link")).toBeTruthy();
    expect(box().textContent).toContain("private window");
    await shot("claude");
    await page.viewport(390, 844);
    await field.fill("   ");
    expect(button("Finish").disabled).toBe(true);

    await field.fill(typed);
    expect(button("Finish").disabled).toBe(false);
    expect(button("Finish").classList.contains("bg-primary")).toBe(true);
    expect(button("Open the sign-in page").classList.contains("bg-primary")).toBe(false);

    document.documentElement.style.setProperty("--app-h", "390px");
    await expect.poll(() => box().getBoundingClientRect().bottom).toBeLessThanOrEqual(390);
    expect(box().getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
    expect(box().scrollHeight).toBeLessThanOrEqual(box().clientHeight);

    document.documentElement.style.removeProperty("--app-h");
    await shot("filled");

    next = { ...waiting, message: "Checking sign-in…" };
    await tap("Finish");
    await shot("checking");

    next = { phase: "failed", message: "Claude gave no sign-in link." };
    await expect.poll(() => button("Get a new link")).toBeTruthy();
    expect(button("Get a new link").classList.contains("bg-primary")).toBe(true);

    await shot("retry");
    next = { ...waiting, url: short };
    await tap("Get a new link");
    await field.fill(typed);

    const updated = structuredClone(book);
    updated.logins.find((row) => row.key === account.key)!.places[0]!.signedIn = true;
    one.loginsNow.book = updated;
    next = { phase: "finished", message: "Signed in as ann@example.com", email: "ann@example.com" };
    await tap("Finish");
    await expect.poll(() => button("Sign in again")).toBeTruthy();
    expect(box().textContent).toContain("Signed in as ann@example.com");
    expect(box().textContent).toContain("another profile on this server");
    await shot("duplicate");

    next = { ...waiting, url: short };
    await tap("Sign in again");
    await field.fill(typed);
    next = { phase: "unconfirmed", message: "Couldn't confirm the sign-in.", attempt: "fake" };
    await tap("Finish");
    await expect.poll(() => button("Check again")).toBeTruthy();
    expect(box().textContent).toContain("Couldn't confirm the sign-in.");
    await shot("unconfirmed");

    next = { phase: "finished", message: "Signed in as jo@example.com", email: "jo@example.com" };
    await tap("Check again");
    await expect.poll(() => button("Done")).toBeTruthy();
    await expect.poll(() => one.main().textContent).not.toContain("Sign in again");

    expect(asks.at(-1)).toBe("check");
    expect(button("Sign in again")).toBeUndefined();
    await shot("done");
    await tap("Done");
    await expect.poll(box).toBeNull();

    next = { ...waiting, url: "https://auth.openai.com/codex/device", code: device };
    await go(codex.key, codex.name);
    await expect.poll(() => box().textContent).toContain("Sign in to ann@example.com on Studio");
    await expect.poll(() => box().textContent).toContain("Waiting for approval");

    await shot("codex");
    await tap("Cancel");
  } finally {
    document.documentElement.style.removeProperty("--app-h");
    sessionStorage.removeItem("accounts.pendingSignIn");
    delete pairNow.answer;
    await one.close();
    await page.viewport(1024, 768);
  }
}, 40000);

test("a late reconnect cannot replace the code the person finished typing", async () => {
  const waiting: Pairing = {
    phase: "waiting",
    message: "Getting the link…",
    attempt: "demo",
    url: short,
  };
  const late = Promise.withResolvers<Pairing>();
  let reconnect = false;
  let polls = 0;
  const submitted: string[] = [];

  pairNow.answer = (req) => {
    if (req.action === "poll" && ++polls === 1) throw Error("offline");
    if (req.action === "resume") {
      reconnect = true;
      return late.promise;
    }
    if (req.action === "finish") submitted.push(req.value ?? "");
    return waiting;
  };
  const one = await openAccounts();
  try {
    await one.atList();
    const flow = one.tab.resolve(signInDialog);
    flow.start({ id: "claude" });
    const field = page.getByLabelText("Paste the code");
    await field.fill("partial");
    await expect.poll(() => reconnect, { timeout: 5500 }).toBe(true);
    await field.fill(typed);

    late.resolve({ ...waiting, draft: "partial", revision: 1 });
    await expect.poll(() => polls).toBeGreaterThan(1);
    expect.soft(flow.draft()).toBe(typed);
    expect(document.querySelector<HTMLInputElement>("#approval-code")?.value).toBe(typed);
    await tap("Finish");
    await expect.poll(() => submitted).toEqual([typed]);
  } finally {
    late.resolve(waiting);
    delete pairNow.answer;
    sessionStorage.removeItem("accounts.pendingSignIn");
    await one.close();
  }
}, 15000);

for (const shared of [false, true]) {
  test("a late start after Cancel only ends the abandoned attempt, shared=" + shared, async () => {
    const late = Promise.withResolvers<Pairing>();
    const waiting: Pairing = {
      phase: "waiting",
      message: "Getting the link…",
      attempt: "now",
      url: short,
    };

    const canceled: string[] = [];
    let starts = 0;
    pairNow.answer = (req) => {
      if (req.action === "start" && ++starts === 1) return late.promise;
      if (req.action === "cancel") canceled.push(req.attempt);
      return waiting;
    };
    const one = await openAccounts();
    try {
      await one.atList();
      const flow = one.tab.resolve(signInDialog);
      const first = { id: "claude", server: "away" };
      flow.start(first);

      await expect.poll(() => starts).toBe(1);
      await tap("Cancel");

      flow.start(shared ? first : { id: "claude" });
      await expect.poll(() => flow.link()).toBe(short);
      late.resolve({ ...waiting, attempt: shared ? "now" : "left" });

      await page.getByLabelText("Paste the code").fill(typed);
      await tap("Cancel");

      await expect.poll(() => canceled).toEqual(shared ? ["now"] : ["left", "now"]);
    } finally {
      late.resolve(waiting);
      delete pairNow.answer;
      sessionStorage.removeItem("accounts.pendingSignIn");
      await one.close();
    }
  });
}

test("an unchecked linked login can be checked on its own page without signing in", async () => {
  const book = fakeBook();
  book.servers.push({ server: "away", name: "Studio", note: "" });
  const row = book.logins.find((one) => one.harness === "codex")!;
  row.name = "Codex on Studio";
  row.room = { source: "none", left: null, at: "", resetsAt: "" };

  Object.assign(row.places[0]!, {
    server: "away",
    serverName: "Studio",
    signInLabel: undefined,
    leads: 0,
    unchecked: true,
  });
  const one = await openAccounts({ book });
  try {
    await one.atList();
    expect(one.main().textContent).toContain("Not checked yet");
    await one.tap(one.rowOf("Not checked yet"), "left");
    await expect.poll(() => one.main().textContent).toContain("Signed in on");

    const check = one.rows().find((el) => el.textContent === "Check")!;
    expect(check).toBeTruthy();

    Object.assign(row.places[0]!, { signedIn: true, unchecked: undefined });
    await one.tap(check, "left");
    await expect
      .poll(() => one.loginsNow.asked)
      .toContainEqual({ fresh: true, check: { server: "away", provider: "codex" } });
    await expect.poll(() => one.rows().some((el) => el.textContent === "Check")).toBe(false);
  } finally {
    await one.close();
  }
});
