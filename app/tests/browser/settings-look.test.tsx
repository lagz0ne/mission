import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import "@/style.css";

const address = "relay://example.invalid:443/srv_abcdefghijklmnopqrstuvwxyz123456789";

// The two places inside the same shell. All names, plugins and hosts are fixtures.
const samplePlugin = `(function (require) {
  var h = require("react").createElement;
  var ui = require("@getpaseo/plugin/client/ui");
  return { default: function(ctx) {
    ctx.addSettingsScreen({ id: "display", title: "Display", icon: "Folder", Component: function() {
      return h(ui.SettingsSection, {title:"Folders"}, h(ui.SettingsCard, null,
        h(ui.SettingsSwitch, {label:"Show hidden folders", value:true, onValueChange:function(){} })));
    } });
    return function () {};
  } };
})`;

for (const width of [390, 1400]) {
  test("Settings and Accounts at " + width + ": a plugin, a server and Back", async () => {
    await page.viewport(width, width === 390 ? 844 : 900);
    document.documentElement.dataset.onePlace = "1";

    const { routeTree } = await import("@/routes");
    const { Rail, PhonePlaces } = await import("@/shell/rail");
    const { Outlet } = await import("@tanstack/react-router");
    const { openMission, memoryStore, mission, click } = await import("./mission-screen");
    const { daemon } = await import("./genui-mount");
    const { loginsNow } = await import("./paseo-side");
    const { toggleTheme } = await import("@/shell/state");

    const frame = routeTree.options.component;
    const before = loginsNow.book;
    const wasDark = document.documentElement.classList.contains("dark");
    document.documentElement.classList.add("dark");

    routeTree.update({
      component: () => (
        <div data-frame className="group/frame flex h-dvh flex-col bg-background text-foreground">
          <div className="flex min-h-0 flex-1">
            <Rail />
            <main className="flex min-w-0 flex-1 flex-col overflow-x-clip">
              <Outlet />
            </main>
          </div>
          <PhonePlaces />
        </div>
      ),
    });

    const stamp = new Date(Date.now() - 120000).toISOString();
    loginsNow.book = {
      kind: "read",
      home: "home",
      servers: [{ server: "home", name: "Loft", note: "" }],
      note: "",
      logins: ["claude", "codex"].map((harness, i) => ({
        key: harness,
        name: i ? "work@example.com" : "ann@example.com",
        harness,
        status: "notchecked",
        kind: "subscription",
        places: [
          {
            server: "home",
            serverName: "Loft",
            provider: harness,
            signInLabel: i ? "work@example.com" : "ann@example.com",
            enabled: true,
            signedIn: true,
            leads: 1,
            chats: 0,
          },
        ],
        room: { source: "usage", left: i ? 41 : 72, at: stamp, resetsAt: "" },
      })),
    };

    const description =
      "Browse folders outside the current workspace and choose which files to show in the project tree.";
    const longName = "Studio workbench for the editorial teams";
    const hosts = ["Studio", "Garden", longName].map((label, i) => ({
      label,
      registrationId: "link" + i,
      serverId: i === 2 ? null : "place" + i,
      status: ["online", "offline", "disabled"][i],
      enabled: i !== 2,
      targetDescription: address,
      version: "0.22.3",
    }));

    const store = memoryStore();
    const { element, router, tab, server, close } = await openMission("/accounts", {
      store,
      fill: true,
      missions: [mission("Orders", [])],
      calls: { listHosts: () => ({ self: { label: "Loft", serverId: "home" }, hosts }) },
      onHosts: { place0: { spaces: [], entries: [] } },
      daemon: {
        ...daemon,
        catalog: async () => [
          {
            id: "notes",
            clientBundle:
              '(function () { return { default: function () { throw new Error("Notes needs a folder to save to.") } } })',
            clientBundleHash: "notes",
            version: "1.0.0",
          },
          {
            id: "folders",
            clientBundle: samplePlugin,
            clientBundleHash: "folders",
            version: "1.0.0",
          },
        ],
        plugins: async () =>
          ["Folders", "Search", "Notes"].map((name, i) => ({
            id: name.toLowerCase(),
            name,
            path: "/p/" + name,
            enabled: true,
            status: "running" as const,
            description: [description, "Find text in files.", "Keep project notes."][i]!,
          })),
      },
    });

    try {
      // On a cold open the router may still be bringing in the frame. Resolve main
      // in the existing readiness assertion instead of keeping an early null.
      await expect
        .poll(() => element.querySelector("main")?.textContent)
        .toContain("ann@example.com");
      const main = element.querySelector("main")!;
      const find = (s: string) => main.querySelector<HTMLElement>(s);
      const shot = async (name: string) => {
        await document.fonts.ready;
        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        );
        expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
        if (import.meta.env.VITE_SHOT) {
          const dialog = document.querySelector("[role=dialog]");
          if (dialog) {
            await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
          }
          await page.screenshot({ path: "../../.shots/look-" + name + "-" + width + ".png" });
        }
      };

      const both = async (name: string) => {
        await shot(name + "-dark");
        await act(async () => {
          await tab.run(toggleTheme);
        });
        await shot(name + "-light");
        await act(async () => {
          await tab.run(toggleTheme);
        });
      };

      const inset = find("h1")!.getBoundingClientRect().left;
      await both("accounts");

      const { updates } = await import("@/paseo/updates");
      server.controller(updates).set({
        attempt: 1,
        checking: false,
        places: [
          { id: "home", name: "Loft", items: [{ name: "Paseo server", running: "0.22.3" }] },
        ],
      });
      await router.navigate({ to: "/settings" });
      await expect.poll(() => find("[data-plugin=folders]")).toBeTruthy();
      await expect.poll(() => find("[data-host=link0]")).toBeTruthy();

      expect(find("h1")?.getBoundingClientRect().left).toBe(inset);
      expect(main.textContent).toContain("Enable only those you trust.");
      expect(find("[data-host=link1]")?.textContent).toContain("Offline");
      expect(find("[data-host=link2]")?.textContent).toContain("Off");
      expect(find("[data-plugin=search] [role=switch]")).toBeNull();

      const scroll = () => find(".overflow-y-auto")!;
      // The second viewport inherits the first one's position. A wheel takes over from Back.
      scroll().dispatchEvent(new WheelEvent("wheel"));
      scroll().scrollTop = 0;
      await expect.poll(() => main.textContent).toContain("This server · Paseo 0.22.3");
      await both("settings");
      expect(scroll().scrollTop).toBe(0);
      scroll().scrollTop = scroll().scrollHeight;
      await both("servers");

      const row = find("[data-host=link2] a")!;
      expect(longName).toHaveLength(40);
      expect(row.getBoundingClientRect().height).toBe(56);
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);

      const top = scroll().scrollTop;
      expect(top).toBeGreaterThan(0);
      await click(find("[data-host=link2] a"));
      await expect.poll(() => find("h1")?.textContent).toBe(longName);
      expect(main.textContent).toContain(address);
      expect(find("[aria-label='Connect to " + longName + "']")).toBeTruthy();
      expect(find("[data-host-agents]")).toBeNull();
      await both("server");

      router.history.back();
      await expect.poll(() => find("h1")?.textContent).toBe("Settings");
      await expect.poll(() => scroll().scrollTop).toBe(top);

      const toggle = () => find("[aria-label='Run Folders in Mission']");
      expect(toggle()?.getAttribute("aria-checked")).toBe("false");
      const details = () => click(find("[data-plugin=folders] [data-row]"));
      const button = find("[data-plugin=folders] [data-row]")!;
      const edge = button.getBoundingClientRect();
      const hit = document.elementFromPoint(edge.right - 2, edge.top + edge.height / 2);
      expect(button.contains(hit)).toBe(true);
      if (!(hit instanceof HTMLElement)) throw new Error("Missing plugin target");
      await click(hit);
      await expect
        .poll(() => document.querySelector("[role=dialog]")?.textContent)
        .toContain(description);
      await click(document.querySelector("[data-slot=dialog-close]"));
      expect(toggle()?.getAttribute("aria-checked")).toBe("false");

      await click(toggle());
      await expect.poll(() => toggle()?.getAttribute("aria-checked")).toBe("true");
      await details();

      const display = () => document.querySelector<HTMLElement>("[role=dialog] a");
      await expect.poll(() => display()?.textContent).toBe("Display");
      await click(display());
      await expect.poll(() => find("h1")?.textContent).toBe("Display");
      expect(find("[aria-label='Show hidden folders']")).toBeTruthy();
      await both("plugin");

      await click(find("[aria-label='Back to settings']"));
      await expect.poll(() => scroll()?.scrollTop).toBe(top);

      await click(toggle());
      await expect.poll(() => toggle()?.getAttribute("aria-checked")).toBe("false");

      await click(find("[aria-label='Run Notes in Mission']"));
      const notes = find("[data-plugin=notes] [data-row]")!;
      await expect.poll(() => notes.textContent).toContain("Couldn’t start");
      expect(notes.getBoundingClientRect().height).toBe(56);

      await click(notes);
      const message = () => document.querySelector("[role=dialog] [role=alert]")?.textContent;
      await expect.poll(message).toContain("Notes needs a folder");
      await shot("failure");
      await click(document.querySelector("[data-slot=dialog-close]"));

      const add = find("[data-add=host] summary")!;
      await click(add);
      const field = find("[name=connection]")!;
      await userEvent.fill(field, "example.invalid:6767");
      await click(find("[data-add=host] button[type=submit]"));

      const error = () => find("[data-add=host] [role=alert]");
      await expect.poll(() => error()?.textContent).toContain("ssh://");
      expect(error()!.getBoundingClientRect().top).toBeGreaterThan(
        field.getBoundingClientRect().bottom,
      );
      scroll().scrollTop = scroll().scrollHeight;
      await shot("add-error");

      expect(add.textContent).toBe("Add a server");
      expect(find("form[aria-label='Add a server']")).toBeTruthy();
      expect(find("[aria-label='Read the servers again']")).toBeTruthy();
      expect(main.textContent).not.toMatch(/\bhosts?\b/i);
    } finally {
      await close();
      routeTree.update({ component: frame });
      delete document.documentElement.dataset.onePlace;
      loginsNow.book = before;
      document.documentElement.classList.toggle("dark", wasDark);
    }
  });
}
