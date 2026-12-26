import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { FilesBeside, Row } from "@/paseo/chat-screen";
import { lines } from "@/paseo/feed";
import { filePanel } from "@/paseo/files";
import { homes } from "@/paseo/homes";

import { genuis, type Genui } from "./genui/bundles";
import { fakeLink, joined } from "./paseo-side";

// The real GenUI bundle, relay and file panel. Only the daemon link is fake.
const agent = {
  id: "lead",
  title: "Lead",
  status: "idle",
  provider: "claude",
  project: "site",
  workspaceId: "w1",
  cwd: "/srv/site",
  model: null,
  createdAt: "",
  updatedAt: "",
  attention: false,
  labels: { role: "lead", project: "site", mission: "review" },
  asks: [],
};

const space = JSON.parse(
  JSON.stringify({
    id: "w1",
    projectDisplayName: "site",
    name: "site",
    title: "Site",
    workspaceKind: "directory",
    workspaceDirectory: agent.cwd,
    projectRootPath: agent.cwd,
    status: "idle",
    labels: [],
    metadata: {},
    createdAt: "",
    updatedAt: "",
  }),
);

const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function open(genui: Genui, body: string, server = "far") {
  const calls: string[] = [];
  const fake = fakeLink(
    [],
    false,
    {
      hosts: async () => ({
        self: { label: "home" },
        hosts: server
          ? [
              {
                serverId: server,
                label: "far",
                targetDescription: "far",
                status: "online",
                enabled: true,
              },
            ]
          : [],
      }),
      watchHost: (_server, tell) => {
        const entries = [
          { agent: { ...agent, pendingPermissions: [] }, project: { projectName: "site" } },
        ];
        tell({ kind: "all", entries: JSON.parse(JSON.stringify(entries)) });
        return () => undefined;
      },
      host: async () => ({ spaces: [space], entries: [] }),
      file: async (dir, path, _most, host) => {
        calls.push(`${host} file ${dir} ${path}`);
        const bytes = new TextEncoder().encode("first\nsecond\nthird");
        return { kind: "text", mime: "text/plain", size: bytes.length, bytes };
      },
      call: async (method, [plugin, name, input], host) => {
        if (method !== "invokePluginRpc" || plugin !== "genui") throw new Error(method);
        calls.push(`${host ?? "home"} ${String(name)}`);
        expect(input).toMatchObject({ agentId: agent.id });

        if (name === "genui.load_data") return { ok: true, value: "first\nsecond\nthird" };
        if (name === "genui.load_image") return { ok: true, dataUrl: pixel };
        if (name === "genui.project_changes") {
          const path = "changes.ts";
          const patch = `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+from-${host ?? "home"}`;
          return {
            ok: true,
            scope: { kind: "uncommitted" },
            files: [{ path, additions: 1, deletions: 1 }],
            patches: [{ path, patch }],
          };
        }

        throw new Error(String(name));
      },
    },
    server ? [] : [space],
  );

  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
  });

  if (server) {
    live.controller(homes).set({ [agent.id]: server });
    await expect.poll(() => live.resolve(bridge.live.farLeads.where({})).get().length).toBe(1);
  } else live.controller(agents).set([agent]);

  const started = await live.run(backend.launch, {
    input: [{ id: "genui", ...genui }],
  });
  expect(started).toEqual({ kind: "launched", running: 1, failed: 0 });

  const text = ["```ui", `Card("Review", [${body}])`, "```"].join("\n");
  live.controller(lines).set({
    agent: agent.id,
    id: "7",
    at: 7,
    phase: "complete",
    time: "2026-12-17T00:00:00Z",
    item: { type: "assistant_message", text, messageId: "m7" },
  });

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: () => (
          <FilesBeside agent={agent.id}>
            <Row agent={agent.id} id="7" />
          </FilesBeside>
        ),
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/workspaces/$space/file",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const page = createRoot(host);
  await act(async () =>
    page.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  return {
    host,
    calls,
    panel: () => live.controller(filePanel).get(),
    close: async () => {
      await act(async () => page.unmount());
      host.remove();
      await live.close();
    },
  };
}

for (const target of ["link", "chip"]) {
  test.each(genuis)(
    `$version: GenUI File ${target} stays in the linked workspace and marks the requested line`,
    async (genui) => {
      const chat = await open(genui, 'File("../escape"), File("src/app.ts", 2)');
      try {
        await expect.poll(() => chat.host.innerText).toContain("src/app.ts");
        const links = chat.host.querySelectorAll("a");
        expect(links).toHaveLength(2);
        const click = (link: HTMLAnchorElement) => {
          if (target === "link") return link.click();
          const chip = link.querySelector<HTMLElement>('[role="button"]');
          expect(chip).toBeTruthy();
          chip?.click();
        };
        click(links.item(0));
        expect(chat.panel()).toBeNull();

        click(links.item(1));
        await expect
          .poll(chat.panel)
          .toMatchObject({ host: "far", space: "w1", path: "src/app.ts", line: 2 });

        await expect
          .poll(() => document.querySelector("[data-file-panel] [data-line='2']")?.textContent)
          .toBe("second");
        expect(chat.calls).toEqual(["far file /srv/site src/app.ts"]);
      } finally {
        await chat.close();
      }
    },
  );
}

for (const server of ["far", ""]) {
  test.each(genuis)(
    `$version: GenUI reads Snippet, Image and Changes from ${server || "home"} and opens the snippet`,
    async (genui) => {
      const chat = await open(
        genui,
        'Snippet("/srv/site/src/app.ts", 2, 3), Image("icon.png"), Changes()',
        server,
      );
      try {
        await expect.poll(() => chat.host.innerText).toContain("second");
        await expect.poll(() => chat.host.innerText).toContain("changes.ts");
        await expect.poll(() => chat.host.querySelector("img")?.src).toBe(pixel);

        const button = (label: string) =>
          [...chat.host.querySelectorAll<HTMLElement>("[tabindex],button")].find((one) =>
            one.textContent?.includes(label),
          );
        button("changes.ts")?.click();
        await expect.poll(() => chat.host.innerText).toContain(`from-${server || "home"}`);

        expect(chat.calls.sort()).toEqual(
          ["load_data", "load_image", "project_changes"].map(
            (name) => `${server || "home"} genui.${name}`,
          ),
        );

        button("src/app.ts")?.click();
        await expect
          .poll(chat.panel)
          .toMatchObject({ host: server, space: "w1", path: "src/app.ts", line: 2 });
      } finally {
        await chat.close();
      }
    },
  );
}

test.each(genuis)(
  "$version: a full-screen diagram opens File in the linked chat panel",
  async (genui) => {
    const chat = await open(
      genui,
      'Diagram("flowchart LR\\n A[Plan] --> B[Build]", details: { A: File("src/app.ts", 2) })',
    );
    try {
      const expand = () =>
        chat.host.querySelector<HTMLElement>(".lucide-maximize-2")?.closest("button");
      await expect.poll(expand).toBeTruthy();
      expand()?.click();
      const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
      const plan = () =>
        [...(dialog()?.querySelectorAll<HTMLElement>("[role=button]") ?? [])].find(
          (el) => el.textContent === "Plan",
        );
      await expect.poll(plan).toBeTruthy();
      plan()?.click();

      const button = () => dialog()?.querySelector<HTMLElement>('a [role="button"]');
      await expect.poll(button).toBeTruthy();
      // Prevent a broken link from navigating the test runner away.
      const chip = button();
      chip?.closest("a")?.addEventListener(
        "click",
        (e) => {
          if (e.target !== e.currentTarget) e.preventDefault();
        },
        true,
      );
      chip?.click();
      await expect
        .poll(chat.panel)
        .toMatchObject({ host: "far", space: "w1", path: "src/app.ts", line: 2 });
      await expect
        .poll(() => document.querySelector("[data-file-panel] [data-line='2']")?.textContent)
        .toBe("second");
      expect(chat.calls).toEqual(["far file /srv/site src/app.ts"]);
    } finally {
      await chat.close();
    }
  },
);
