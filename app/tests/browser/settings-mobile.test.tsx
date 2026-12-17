import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { loadHosts } from "@/paseo/hosts";
import { HostsSection } from "@/paseo/hosts-screen";
import { kit } from "@/paseo/runtime";
import { SettingsScreen } from "@/paseo/screens";
import { shell } from "@/shell";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

const address = "relay://example.invalid:443/srv_abcdefghijklmnopqrstuvwxyz123456789";

function Settings() {
  return (
    <div className="mx-auto w-full max-w-2xl px-4">
      <HostsSection />
      <kit.SettingsSection title="Plugin">
        <kit.SettingsCard>
          <kit.SettingsInput
            label="Extra folders"
            hint="Folders outside the workspace available to this plugin."
            placeholder="Folders"
            onChangeText={() => undefined}
          />
          <kit.SettingsSelect
            label="Default folder"
            options={[{ label: address, value: "remote" }]}
            value="remote"
            onValueChange={() => undefined}
          />
        </kit.SettingsCard>
      </kit.SettingsSection>
    </div>
  );
}

const mount = async (component = Settings) => {
  const fake = fakeLink([], false, {
    call: async (method) =>
      method === "listHosts"
        ? {
            self: { serverId: "self", label: "Local" },
            hosts: [
              {
                registrationId: "remote",
                serverId: "box",
                label: "Remote development workspace",
                targetDescription: address,
                version: "0.21.0",
                enabled: true,
                status: "online",
              },
            ],
          }
        : { entries: [], providers: [] },
  });

  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [shell({ store: localStorage })],
  });
  const router = createRouter({
    routeTree: createRootRoute({ component }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });

  const host = document.createElement("main");
  host.className = "flex h-dvh flex-col";
  document.body.append(host);
  const view = createRoot(host);

  await live.run(loadHosts, { input: {} });
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  return {
    host,
    router,
    close: async () => {
      await act(async () => view.unmount());
      host.remove();
      await live.close();
    },
  };
};

test("Accounts in the Settings header moves keyboard focus without adding history", async () => {
  await page.viewport(320, 640);
  const { host, router, close } = await mount(SettingsScreen);
  try {
    await expect.poll(() => host.querySelector("[data-profiles]")).not.toBeNull();
    const action = host.querySelector<HTMLButtonElement>("header button");
    if (!action) throw new Error("Missing Accounts shortcut");
    expect(action.textContent).toContain("Accounts");
    expect(action.getBoundingClientRect().height).toBeGreaterThanOrEqual(40);

    const length = router.history.length;
    action.focus();
    await userEvent.keyboard("{Enter}");

    expect(document.activeElement).toBe(
      host.querySelector('[role="region"][aria-label="Accounts"]'),
    );
    expect(box(host, '[role="region"][aria-label="Accounts"]').top).toBeLessThan(350);
    expect(router.history.length).toBe(length);
  } finally {
    await close();
  }
});

const box = (host: HTMLElement, selector: string) => {
  const element = host.querySelector(selector);
  if (!element) throw new Error("Missing " + selector);
  return element.getBoundingClientRect();
};

const checkFields = (host: HTMLElement, width: number) => {
  expect(box(host, "input[name=connection]").height).toBeGreaterThanOrEqual(32);
  expect(box(host, "input[name=label]").height).toBeGreaterThanOrEqual(32);

  const field = box(host, "input[placeholder=Folders]");
  const label = box(host, "div:has(> input[placeholder=Folders]) > div:first-child");
  expect(field.width).toBeGreaterThan(200);
  expect(width < 640 ? field.top >= label.bottom : field.left >= label.right).toBe(true);
  expect(box(host, "select").right).toBeLessThanOrEqual(width - 16);
};

for (const width of [320, 390, 1024]) {
  test("Settings fits linked hosts and plugin controls at " + width + "px", async () => {
    await page.viewport(width, 844);
    const { host, close } = await mount();
    try {
      await expect.poll(() => host.textContent).toContain(address);
      expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth);

      const name = box(host, "[data-host] > div > div:first-child");
      const status = box(host, "[data-host-status]");
      expect(name.width).toBeGreaterThan(170);
      expect(width < 640 ? status.top >= name.bottom : status.left >= name.right).toBe(true);
      checkFields(host, width);
    } finally {
      await close();
    }
  });
}
