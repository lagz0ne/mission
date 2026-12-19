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

const checkSelectors = (host: HTMLElement) => {
  for (const select of host.querySelectorAll("select")) {
    const row = select.closest("[data-settings-row]");
    if (!row) throw new Error("Missing settings row");

    expect(row.getBoundingClientRect().height).toBeLessThanOrEqual(52);
    expect(select.getBoundingClientRect().height).toBe(28);
    expect(getComputedStyle(select).borderTopWidth).toBe("0px");
    expect(getComputedStyle(select).textAlignLast).toBe("right");
  }
};

test("Accounts in the Settings header links to its own page", async () => {
  await page.viewport(320, 640);
  const { host, router, close } = await mount(SettingsScreen);
  try {
    expect(host.querySelector("[data-profiles]")).toBeNull();
    expect(host.querySelector("[aria-label^=Back]")).toBeNull();
    const heading = box(host, "header h1");
    expect(heading.left + heading.width / 2).toBeCloseTo(160, 0);
    expect(box(host, "[data-slot=switch]").width).toBe(24);

    const version = host.querySelector("[data-version]");
    expect(version?.closest("[data-settings-row]")?.querySelector("button")?.textContent).toBe(
      "Update",
    );
    expect(host.querySelector("[data-add=host]")?.hasAttribute("open")).toBe(false);
    checkSelectors(host);

    const update = host.querySelector<HTMLElement>("[data-settings-row] button[title]");
    if (!update) throw new Error("Missing Update");
    expect(update.getBoundingClientRect().height).toBe(28);
    expect(getComputedStyle(update, "::after").height).toBe("40px");

    const action = host.querySelector<HTMLAnchorElement>("header a[href='/accounts']");
    if (!action) throw new Error("Missing Accounts shortcut");
    expect(action.textContent).toContain("Accounts");
    expect(getComputedStyle(action).fontSize).toBe("12px");

    action.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => router.state.location.pathname).toBe("/accounts");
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
  const height = 28;
  expect(box(host, "input[name=connection]").height).toBe(height);
  expect(box(host, "input[name=label]").height).toBe(height);
  expect(box(host, "input[placeholder=Folders]").height).toBe(height);
  expect(box(host, "[data-add=host] button[type=submit]").height).toBe(height);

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
      host.querySelector<HTMLElement>("[data-add=host] summary")?.click();
      checkFields(host, width);
    } finally {
      await close();
    }
  });
}
