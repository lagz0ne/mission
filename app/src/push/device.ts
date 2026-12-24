import { data, operation, resource } from "@tinkered/core";

import { subscription } from "./contract";
import { push } from "./index";

// This device and push: the service worker's push manager subscribes with the server's public key, and the server
// keeps the subscription. A browser asks the human before a site may show notifications; an iPhone lets only an app
// added to the Home Screen subscribe.

/** A subscription as the browser holds it. */
type Held = { endpoint: string; toJSON(): unknown; unsubscribe(): Promise<boolean> };

/** What the page needs of the browser: the worker's push manager (null: no push here), and the permission. */
type Device = {
  manager(): Promise<{
    getSubscription(): Promise<Held | null>;
    subscribe(options: {
      userVisibleOnly: boolean;
      applicationServerKey: Uint8Array<ArrayBuffer>;
    }): Promise<Held>;
  } | null>;
  permission(): NotificationPermission;
  ask(): Promise<NotificationPermission>;
};

/** The browser's own; a test presets its fake. */
export const device = resource({
  label: "push.device",
  factory: (): Device => ({
    manager: async () => {
      if (!["PushManager", "Notification"].every((name) => name in window)) return null;

      const workers = navigator.serviceWorker;
      const there = await workers?.getRegistration();
      // None yet: the page registers it after its load (cmds/browser.tsx), and a first open at Settings, or one after
      // its Update button, reads before that. A second register of the same worker gives the same one.
      const registration =
        there ??
        (import.meta.env.PROD
          ? await workers?.register("/sw.js").catch(() => undefined)
          : undefined);

      return registration?.pushManager ?? null;
    },
    permission: () => Notification.permission,
    ask: () => Notification.requestPermission(),
  }),
});

/**
 * Push on this device: not read yet, no push here, blocked by the human, off, on, a server that sends none, or a
 * subscribe the push service refused.
 */
export const pushState = data<
  "unknown" | "unsupported" | "blocked" | "off" | "on" | "away" | "failed"
>({
  label: "push.state",
  initial: "unknown",
});

/** Reads whether this device can get push, and whether it is subscribed. */
export const readPush = operation({
  label: "push.device.read",
  depends: { device, state: pushState.controller },
  run: async ({ device, state }) => {
    const manager = await device.manager();
    if (manager === null) {
      state.set("unsupported");
      return { kind: "unsupported" } as const;
    }
    if (device.permission() === "denied") {
      state.set("blocked");
      return { kind: "blocked" } as const;
    }

    const held = await manager.getSubscription();
    state.set(held ? "on" : "off");
    return held ? ({ kind: "on" } as const) : ({ kind: "off" } as const);
  },
});

/** Subscribes this device: the human's yes, the server's key, the push service's subscription, kept by the server. */
export const enablePush = operation({
  label: "push.device.enable",
  depends: {
    device,
    state: pushState.controller,
    key: push.api["push.key"],
    keep: push.api["push.subscribe"],
  },
  run: async ({ device, state, key, keep }) => {
    const manager = await device.manager();
    if (manager === null) {
      state.set("unsupported");
      return { kind: "unsupported" } as const;
    }
    if ((await device.ask()) !== "granted") {
      state.set("blocked");
      return { kind: "blocked" } as const;
    }

    const server = await key.run({ input: {} });
    if (server.kind === "off") {
      state.set("away");
      return { kind: "away" } as const;
    }

    // A subscription made with another key (the server made a new pair) is refused: leave it first.
    await (await manager.getSubscription())?.unsubscribe();
    const applicationServerKey = Uint8Array.from(
      atob(server.key.replaceAll("-", "+").replaceAll("_", "/")),
      (sign) => sign.charCodeAt(0),
    );
    const made = await manager.subscribe({ userVisibleOnly: true, applicationServerKey }).then(
      (held) => subscription.parse(held.toJSON()),
      (failed: unknown) => String(failed),
    );
    if (typeof made === "string") {
      state.set("failed");
      return { kind: "failed", error: made } as const;
    }

    await keep.run({ input: made });
    state.set("on");
    return { kind: "on" } as const;
  },
});

/** Sends a test note to every subscribed device, this one with them. */
export const testPush = operation({
  label: "push.device.test",
  depends: { test: push.api["push.test"] },
  run: ({ test }) => test.run({ input: {} }),
});

/** This device leaves: the server drops it, then the push service. */
export const disablePush = operation({
  label: "push.device.disable",
  depends: { device, state: pushState.controller, drop: push.api["push.unsubscribe"] },
  run: async ({ device, state, drop }) => {
    const held = await (await device.manager())?.getSubscription();
    if (!held) {
      state.set("off");
      return { kind: "none" } as const;
    }

    await drop.run({ input: { endpoint: held.endpoint } });
    await held.unsubscribe();
    state.set("off");
    return { kind: "off" } as const;
  },
});
