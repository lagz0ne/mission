import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { NotifyRow } from "@/paseo/screens";
import { push } from "@/push";
import { device, disablePush, enablePush, pushState, readPush, testPush } from "@/push/device";

// Notify this device, in Settings: the switch, on a fake browser (its push manager and its permission) and a server
// whose push calls keep what they are given. The browser's own push service is not in a test.

/** A VAPID public key as a server gives it: 65 bytes, base64url. */
const key = btoa(String.fromCharCode(4, ...Array.from({ length: 64 }, (_, i) => i)))
  .replaceAll("+", "-")
  .replaceAll("/", "_")
  .replaceAll("=", "");

type Options = {
  /** false: no push here (an iPhone tab, an old browser) */
  push?: boolean;
  permission?: NotificationPermission;
  /** what the human says when asked */
  answer?: NotificationPermission;
  /** subscribed already */
  held?: boolean;
  /** the push service says no */
  refuse?: boolean;
  /** the server sends no push */
  off?: boolean;
};

async function open(options: Options = {}) {
  const kept: string[] = [];
  const dropped: string[] = [];
  const left: string[] = [];
  const keys: number[] = [];
  const asked: string[] = [];
  const made = (endpoint: string) => ({
    endpoint,
    toJSON: () => ({ endpoint, keys: { p256dh: "p256", auth: "auth" } }),
    unsubscribe: async () => {
      left.push(endpoint);
      browser.held = null;
      return true;
    },
  });
  const browser: { held: ReturnType<typeof made> | null } = {
    held: options.held ? made("https://push.test/old") : null,
  };
  const manager = {
    getSubscription: async () => browser.held,
    subscribe: async (choice: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => {
      if (options.refuse) throw new Error("AbortError: push service not available");
      keys.push(choice.applicationServerKey.length);
      browser.held = made("https://push.test/new");
      return browser.held;
    },
  };

  const server = await createScope({
    capsules: [
      push.api({
        implement: {
          "push.key": operation({
            label: "push.test.key",
            input: push.api["push.key"].input,
            run: () => (options.off ? ({ kind: "off" } as const) : ({ kind: "on", key } as const)),
          }),
          "push.subscribe": operation({
            label: "push.test.subscribe",
            input: push.api["push.subscribe"].input,
            run: (_, { input }) => (kept.push(input.endpoint), { kind: "kept" } as const),
          }),
          "push.test": operation({
            label: "push.test.test",
            input: push.api["push.test"].input,
            run: () =>
              options.off
                ? ({ kind: "off" } as const)
                : ({ kind: "sent", sent: kept.length, dropped: 0 } as const),
          }),
          "push.unsubscribe": operation({
            label: "push.test.unsubscribe",
            input: push.api["push.unsubscribe"].input,
            run: (_, { input }) => (dropped.push(input.endpoint), { kind: "dropped" } as const),
          }),
        },
      }),
      memory.server({ services: [push.api] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      push.api({ remote: memory.client }),
    ],
    presets: [
      preset(device, () => ({
        manager: async () => (options.push === false ? null : manager),
        permission: () => options.permission ?? "default",
        ask: async () => (asked.push("asked"), options.answer ?? "granted"),
      })),
    ],
  }).ready;

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={tab}>
        <NotifyRow />
      </ScopeProvider>,
    ),
  );
  const toggle = () => {
    const found = host.querySelector<HTMLElement>('[role="switch"]');
    if (!found) throw new Error("no switch");
    return found;
  };

  return {
    tab,
    host,
    toggle,
    kept,
    dropped,
    left,
    keys,
    asked,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      await tab.close();
      await server.close();
    },
  };
}

test("off, the switch asks the human, subscribes with the server's key, and the server keeps the device; off again, it leaves", async () => {
  const page = await open();
  expect(await page.tab.run(readPush, {})).toEqual({ kind: "off" });
  expect(page.host.textContent).toContain("When a mission asks you, or a lead's turn ends.");
  expect(page.toggle().getAttribute("aria-checked")).toBe("false");

  await act(async () => page.toggle().click());
  await expect.poll(() => page.toggle().getAttribute("aria-checked")).toBe("true");
  expect(page.asked).toEqual(["asked"]);
  expect(page.keys).toEqual([65]);
  expect(page.kept).toEqual(["https://push.test/new"]);

  await act(async () => page.toggle().click());
  await expect.poll(() => page.toggle().getAttribute("aria-checked")).toBe("false");
  expect(page.dropped).toEqual(["https://push.test/new"]);
  expect(page.left).toEqual(["https://push.test/new"]);
  // nothing held: nothing to leave
  expect(await page.tab.run(disablePush, {})).toEqual({ kind: "none" });
  await page.close();
});

test("a device subscribed already shows on; subscribing again leaves the old subscription first", async () => {
  const page = await open({ held: true });
  expect(await page.tab.run(readPush, {})).toEqual({ kind: "on" });
  expect(page.toggle().getAttribute("aria-checked")).toBe("true");

  expect(await page.tab.run(enablePush, {})).toEqual({ kind: "on" });
  expect(page.left).toEqual(["https://push.test/old"]);
  expect(page.kept).toEqual(["https://push.test/new"]);
  await page.close();
});

test("no push here, blocked, a server with none, and a refused subscribe each say why", async () => {
  const none = await open({ push: false });
  expect(await none.tab.run(readPush, {})).toEqual({ kind: "unsupported" });
  expect(await none.tab.run(enablePush, {})).toEqual({ kind: "unsupported" });
  expect(none.host.textContent).toContain("add Mission to the Home Screen");
  expect(none.toggle().hasAttribute("data-disabled")).toBe(true);
  await none.close();

  const blocked = await open({ permission: "denied" });
  expect(await blocked.tab.run(readPush, {})).toEqual({ kind: "blocked" });
  expect(blocked.host.textContent).toContain("blocked for this site");
  await blocked.close();

  const said = await open({ answer: "denied" });
  expect(await said.tab.run(enablePush, {})).toEqual({ kind: "blocked" });
  expect(said.kept).toEqual([]);
  await said.close();

  const away = await open({ off: true });
  expect(await away.tab.run(enablePush, {})).toEqual({ kind: "away" });
  expect(await away.tab.run(testPush, {})).toEqual({ kind: "off" });
  expect(away.host.textContent).toContain("sends no notifications");
  await away.close();

  const refused = await open({ refuse: true });
  const answer = await refused.tab.run(enablePush, {});
  expect(answer).toMatchObject({ kind: "failed", error: expect.stringContaining("push service") });
  expect(refused.tab.resolve(pushState)).toBe("failed");
  expect(refused.host.textContent).toContain("Try again");
  await refused.close();
});

test("on, a test note goes to every device that is on, and the row says how many", async () => {
  const page = await open();
  await act(async () => page.toggle().click());
  await expect.poll(() => page.host.textContent).toContain("Send a test");
  expect(page.host.textContent).toContain("A note to every device that is on.");

  const send = [...page.host.querySelectorAll("button")].find((one) => one.textContent === "Send");
  if (!send) throw new Error("no Send");
  await act(async () => send.click());
  await expect.poll(() => page.host.textContent).toContain("Sent to 1 device.");
  await page.close();
});
