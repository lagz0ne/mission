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
import { PRIVATE_LOGIN } from "@/paseo/account-contract";
import { RemoteLogin } from "@/paseo/account-controls";
import { accountLogin } from "@/paseo/accounts.server";
import type { TermSeen } from "@/paseo/contract";
import { loginTerminal } from "@/paseo/login-terminal.server";
import { PairDialog } from "@/paseo/pairing";
import { cli } from "@/paseo/profile-cli.server";
import { SignIn } from "@/paseo/sign-in";

import { fakeLink, joining, tabSide } from "./paseo-side";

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
    await shot("waiting");
    made.send("\x1b]8;;" + approval.slice(0, 43));
    made.send(approval.slice(43) + "\x07printed\r\ntext\x1b]8;;\x07");
    await tap("Open the sign-in page");
    expect(open).toHaveBeenCalledWith(approval, "_blank", "noopener,noreferrer");

    await shot("claude");
    await page.getByLabelText("Paste the code").fill(typed);
    await expect.poll(() => field()?.value).toBe(typed);
    expect(made.sent).toEqual([]);
    expect(JSON.stringify(sessionStorage)).not.toContain(typed);
    expect(JSON.stringify(sessionStorage)).not.toContain(approval);

    await made.reload();
    await expect.poll(() => field()?.value).toBe(typed);
    await tap("Finish");
    expect(made.sent).toEqual([typed + "\r"]);
    await shot("checking");
    made.send("\r\nInvalid authorization code: private reason\r\n");
    await expect.poll(text).toContain("Get a new link");
    expect(text()).not.toContain("private reason");
    await shot("retry");

    await tap("Get a new link");
    await expect.poll(text).toContain("Getting the link");
    made.send("\x1b]8;;" + approval + "\x1b\\short\x1b]8;;\x07");
    await expect.poll(() => field()?.value).toBe("");
    await page.getByLabelText("Paste the code").fill("replacement");
    await tap("Finish");
    made.send("\r\nMISSION_LOGIN_OK\r\n");
    await expect.poll(text).toContain("Signed in as ann@example.com");
    await shot("done");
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
    await shot("codex");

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
