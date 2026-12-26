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
import { page } from "vite-plus/test/browser/context";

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

    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(56);
    expect(select.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(getComputedStyle(select).borderTopWidth).toBe("0px");
    expect(getComputedStyle(select).textAlignLast).toBe("right");
  }
};

for (const width of [390, 1400]) {
  test("Settings shares the Accounts column, titles and row targets at " + width, async () => {
    await page.viewport(width, 844);
    const { host, close } = await mount(SettingsScreen);
    try {
      const heading = box(host, "h1");
      expect(heading.left).toBe(width < 640 ? 16 : (width - 528) / 2);
      expect(host.querySelector("a[href='/accounts']")).toBeNull();

      for (const title of host.querySelectorAll("h1, h2")) {
        expect(getComputedStyle(title).fontSize).toBe("20px");
        expect(title.getBoundingClientRect().left).toBe(heading.left);
      }

      expect(box(host, "[data-settings-card]").width).toBe(Math.min(width - 32, 528));
      expect(host.querySelector("[data-add=host]")?.hasAttribute("open")).toBe(false);
      checkSelectors(host);
      expect(box(host, "[data-settings-row] button[title]").height).toBeGreaterThanOrEqual(44);
      expect(
        host
          .querySelector("[data-version]")
          ?.closest("[data-settings-row]")
          ?.querySelector("button")?.textContent,
      ).toBe("Update");

      expect(box(host, "[data-host] a").height).toBeGreaterThanOrEqual(56);
      expect(host.querySelector("[data-host]")?.textContent).not.toContain(address);
      expect(host.querySelector("[data-host] [role=switch], [data-host] button")).toBeNull();
    } finally {
      await close();
    }
  });
}

const box = (host: HTMLElement, selector: string) => {
  const element = host.querySelector(selector);
  if (!element) throw new Error("Missing " + selector);
  return element.getBoundingClientRect();
};

const checkFields = (host: HTMLElement, width: number) => {
  const height = 44;
  expect(box(host, "input[name=connection]").height).toBe(height);
  expect(box(host, "input[name=label]").height).toBe(height);
  expect(box(host, "input[placeholder=Folders]").height).toBe(height);
  expect(box(host, "[data-add=host] button[type=submit]").height).toBe(height);

  const field = box(host, "input[placeholder=Folders]");
  const label = box(host, "[data-settings-row]:has(> input[placeholder=Folders]) > :first-child");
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

      const name = box(host, "[data-host] a");
      const status = box(host, "[data-host-status]");
      expect(name.width).toBeGreaterThan(170);
      expect(status.top >= name.top && status.bottom <= name.bottom).toBe(true);
      host.querySelector<HTMLElement>("[data-add=host] summary")?.click();
      checkFields(host, width);
    } finally {
      await close();
    }
  });
}
