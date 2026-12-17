import { expect, test } from "vite-plus/test";

import { approvalsKey } from "@/paseo/plugins";

import { leg, mission, openMission } from "./mission-screen";

const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const shot = "![Preview](file:///tmp/a%20shot.png)";

const openChat = (
  text: string,
  invokePluginRpc: (args: readonly unknown[]) => unknown,
  far = false,
  allow = true,
) =>
  openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    leads: far ? undefined : { design: "running" },
    farLeads: far ? { design: "running" } : undefined,
    store: {
      getItem: (name) => (name === approvalsKey && !allow ? "[]" : null),
      setItem: () => undefined,
    },
    calls: { invokePluginRpc },
    timelines: {
      [far ? "far-design" : "lead-design"]: [
        {
          seqStart: 1,
          timestamp: "2026-12-17T00:00:00Z",
          item: { type: "assistant_message", text },
        },
      ],
    },
  });

const checkFullSize = async () => {
  const viewer = () => document.querySelector("[data-picture]");
  const href = viewer()?.querySelector("a")?.href;
  if (!href?.startsWith("blob:")) throw new Error("Expected an image URL that opens in a new tab");

  const original = await fetch(href);
  expect(original.headers.get("content-type")).toBe("image/png");
  const bytes = new Uint8Array(await original.arrayBuffer());
  expect(btoa(String.fromCharCode(...bytes))).toBe(pixel.split(",")[1]);

  viewer()?.querySelector<HTMLElement>("[data-slot=dialog-close]")?.click();
  await expect.poll(viewer).toBeNull();
  await expect(fetch(href)).rejects.toThrow();
};

for (const far of [false, true]) {
  test(`a screenshot loads from its agent on ${far ? "a linked host" : "this host"} and opens full size`, async () => {
    const calls: (readonly unknown[])[] = [];
    const screen = await openChat(
      shot,
      (args) => {
        calls.push(args);
        return { ok: true, dataUrl: pixel };
      },
      far,
    );

    try {
      const image = () => screen.element.querySelector<HTMLImageElement>('img[alt="Preview"]');
      await expect.poll(() => image()?.getAttribute("src")).toBe(pixel);

      expect(calls).toEqual([
        [
          "genui",
          "genui.load_image",
          { agentId: far ? "far-design" : "lead-design", path: "/tmp/a shot.png" },
        ],
      ]);
      expect(screen.routed).toContain(`invokePluginRpc ${far ? "srv-far" : "home"}`);

      image()?.click();
      await expect
        .poll(() => document.querySelector("[data-picture] img")?.getAttribute("src"))
        .toBe(pixel);
      await checkFullSize();
    } finally {
      await screen.close();
    }
  });
}

test("denied, disconnected and invalid image replies stay out of the document", async () => {
  const denied = `![Preview](file:///tmp/${"unbroken".repeat(120)}.png)`;
  const text = [denied, "![Lost](file:///tmp/b.png)", "![Spoof](file:///tmp/c.png)"].join("\n\n");
  const screen = await openChat(text, ([, , input]) => {
    const path = input && typeof input === "object" && "path" in input ? input.path : "";
    if (path === "/tmp/b.png") throw new Error("failed reading /tmp/b.png");
    if (path === "/tmp/c.png") return { ok: true, dataUrl: "data:text/html;base64,AA==" };
    return { ok: false, error: `denied ${String(path)}` };
  });
  try {
    await expect
      .poll(() => screen.element.querySelectorAll("[data-image-unavailable]").length)
      .toBe(3);
    expect(screen.routed.filter((call) => call === "invokePluginRpc home")).toHaveLength(3);
    expect(screen.element.innerHTML).not.toContain("/tmp/");
    expect(screen.element.querySelector("[data-chat-pane] img")).toBeNull();
  } finally {
    await screen.close();
  }
});

for (const allow of [true, false]) {
  test(`skip image reads with ${allow ? "malformed or non-image URLs" : "GenUI disabled"}`, async () => {
    const images = allow
      ? ["![a](file://elsewhere/a.png)", "![b](file:///tmp/b%FF.png)", "![c](file:///tmp/c.txt)"]
      : [shot];
    const screen = await openChat(images.join("\n\n"), () => null, false, allow);
    try {
      await expect
        .poll(() => screen.element.querySelectorAll("[data-image-unavailable]").length)
        .toBe(images.length);
      expect(screen.routed).not.toContain("invokePluginRpc home");
      expect(screen.element.innerHTML).not.toContain("file://");
    } finally {
      await screen.close();
    }
  });
}
