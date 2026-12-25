import { act } from "react";
import { expect, test, vi } from "vite-plus/test";

import { lines } from "@/paseo/feed";
import { homes } from "@/paseo/homes";
import { approvalsKey } from "@/paseo/plugins";

import { daemon, fence, offered, open, reply } from "./genui-mount";
import { genuis } from "./genui/bundles";
import { fakeLink } from "./paseo-side";

// The Generative UI plugin, the client bundle of each release Mission draws, as Paseo serves it (genui/bundles.ts), in Mission's chat. Its spec:
// a transformer on `assistant_message` splits a reply at its ```ui and ```app fences into genui-text and
// genui-block items, and its renderers draw them; a fence still streaming draws as it comes. The reply keeps its fork.
// With the plugin off in this tab, the reply shows as text and says where to turn it on.

const said = [
  "Here is the pick.",
  "",
  `${fence}ui`,
  'Card("Pick one", [Button("Yes", variant: "primary"), Button("No")])',
  fence,
  "",
  "WAITING: human - pick one",
].join("\n");

// A page can start near the end of a long reply. The road's closing fence survives without its opening one.
const clipped = [
  "  ◎  rounds",
  "  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word",
  fence,
  "",
  said,
].join("\n");

const buttons = (host: HTMLElement) =>
  [...host.querySelectorAll("button, [role=button]")].map((one) => one.textContent?.trim());

test.each(genuis)(
  "$version: a GenUI Send button targets its own agent on the linked server",
  async (genui) => {
    const sent: unknown[] = [];
    const { link } = fakeLink([], false, {
      call: async (method, args, server) => {
        if (method === "sendAgentMessage") sent.push({ server, args });
        return null;
      },
    });
    const chat = await open(genui, daemon, link);
    try {
      chat.write(
        reply(
          "complete",
          [fence + "ui", 'Card("Pick", [Button("Go", Send("Proceed"))])', fence].join("\n"),
        ),
      );
      const button = () =>
        [...chat.host.querySelectorAll<HTMLElement>("button, [role=button]")].find(
          (one) => one.textContent?.trim() === "Go",
        );
      await expect.poll(() => button()?.textContent).toContain("Go");

      // The plugin was installed before the tab learned where the two leads live.
      chat.live.controller(homes).set({ a1: "srv-far", a2: "srv-other" });
      await act(async () => button()?.click());
      await expect
        .poll(() => sent)
        .toEqual([{ server: "srv-far", args: ["a1", "Proceed", { activeTurnBehavior: "steer" }] }]);
    } finally {
      await chat.close();
    }
  },
);

test.each(genuis)(
  "$version: Changes calls stay bounded across rerenders and retry after remount",
  async (genui) => {
    const changes = [fence + "ui", 'Card("Files", [Changes()])', fence].join("\n");
    const calls: string[] = [];
    const chat = await open(genui, {
      ...daemon,
      invoke: async (plugin, method) => {
        calls.push(plugin + "/" + method);
        return { ok: false, reason: "unavailable", message: "Changes unavailable" };
      },
    });

    try {
      chat.write(reply("complete", changes));
      await expect.poll(() => chat.host.innerText).toContain("Changes unavailable");
      expect(calls).toEqual(["genui/genui.project_changes"]);

      chat.write(reply("complete", "Plain text"));
      await expect.poll(() => chat.host.innerText).toContain("Plain text");
      chat.write(reply("complete", changes));
      await expect.poll(() => chat.host.innerText).toContain("Changes unavailable");
      expect(calls).toHaveLength(2);
    } finally {
      await chat.close();
    }
  },
);

test.each(genuis)(
  "$version: Changes reports a lost link once and a changed request can still succeed",
  async (genui) => {
    const calls: unknown[] = [];
    const chat = await open(genui, {
      ...daemon,
      invoke: async (_plugin, _method, input) => {
        calls.push(input);
        if (calls.length === 1) throw new Error("link lost");
        return { ok: true, scope: { kind: "uncommitted" }, files: [], patches: [] };
      },
    });
    const write = (body: string) =>
      chat.write(reply("complete", [fence + "ui", body, fence].join("\n")));

    try {
      write('Card("Files", [Changes()])');
      await expect.poll(() => chat.host.innerText).toContain("Could not load changes");
      expect(calls).toHaveLength(1);

      write('Card("Files", [Changes("uncommitted")])');
      await expect.poll(() => chat.host.innerText).toContain("0 files");
      expect(calls).toHaveLength(2);
      expect(calls[1]).toMatchObject({ target: "uncommitted" });
    } finally {
      await chat.close();
    }
  },
);

test.each(genuis)(
  "$version: the Generative UI plugin draws a reply's ui block, as it streams and once done; the reply keeps its fork",
  async (genui) => {
    const chat = await open(genui);

    // streaming: the prose shows, the open fence is not drawn as code
    chat.write(reply("streaming", said.slice(0, said.indexOf('Button("No")'))));
    await expect.poll(() => chat.host.innerText).toContain("Here is the pick.");
    expect(chat.host.innerText).not.toContain('Card("Pick one"');

    chat.write(reply("complete", said));
    await expect.poll(() => buttons(chat.host)).toEqual(expect.arrayContaining(["Yes", "No"]));
    expect(chat.host.innerText).toContain("Pick one");
    expect(chat.host.innerText).toContain("WAITING: human - pick one");
    expect(chat.host.innerText).not.toContain('Card("Pick one"');
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
    expect(chat.host.querySelector('summary[aria-label="Fork from here"]')).not.toBeNull();

    // Copy the final source once for the whole reply, including the fence behind the card.
    const copies = chat.host.querySelectorAll<HTMLButtonElement>('[aria-label="Copy reply"]');
    expect(copies).toHaveLength(1);
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    try {
      copies[0]?.click();
      expect(write.mock.calls).toEqual([[said]]);
    } finally {
      write.mockRestore();
      await chat.close();
    }
  },
);

// Mission's look (paseo/look.ts): the plugin draws with its own corners and the system font; in Mission each corner is
// --radius, but a circle stays round, text gets Mission's sans, monospace gets Mission's mono, text inside text inherits.
const looks = [
  "A look.",
  "",
  `${fence}ui`,
  'Card("Looks", [Text("Plain **and bold**"), Steps([{title: "One", status: "done"}]), Code("let a = 1", "js"), Button("Go")])',
  fence,
].join("\n");

test.each(genuis)(
  "$version: a ui block takes Mission's look: one corner, a step's number stays round, Mission's fonts, text in text inherits",
  async (genui) => {
    const chat = await open(genui);
    chat.write(reply("complete", looks));
    await expect.poll(() => buttons(chat.host)).toEqual(expect.arrayContaining(["Go"]));

    const all = [...chat.host.querySelectorAll<HTMLElement>("*")];
    const corners = all.map((one) => one.style.borderTopLeftRadius).filter(Boolean);
    expect(corners).toContain("var(--radius)");
    expect(corners.filter((one) => one !== "var(--radius)")).toEqual(
      all
        .filter((one) => one.style.borderTopLeftRadius.endsWith("px"))
        .filter((one) => parseFloat(one.style.borderTopLeftRadius) * 2 >= one.offsetWidth - 1)
        .map((one) => one.style.borderTopLeftRadius),
    );

    const fonts = all.map((one) => one.style.fontFamily);
    expect(fonts).toContain("var(--font-sans)");
    expect(fonts).toContain("var(--font-mono)");
    expect(fonts).not.toContain("monospace");
    const nestedSans = all.filter(
      (one) =>
        one.style.fontFamily === "var(--font-sans)" &&
        one.parentElement?.closest<HTMLElement>("[style*=font-family]") !== null,
    );
    expect(nestedSans.map((one) => one.textContent)).toEqual([]);

    await chat.close();
  },
);

test("with the plugin off in this tab, a ui reply shows as text and says where to turn it on", async () => {
  const chat = await open(null);
  chat.write(reply("complete", said));

  await expect
    .poll(() => chat.host.querySelector("[data-genui-off]")?.textContent)
    .toBe("The Generative UI plugin draws the ui blocks here. Turn it on in Settings");
  expect(chat.host.querySelector("[data-genui-off] a")?.getAttribute("href")).toBe("/settings");
  expect(chat.host.querySelector("pre code")?.textContent).toContain('Card("Pick one"');
  expect(chat.host.querySelector('summary[aria-label="Fork from here"]')).not.toBeNull();

  // a reply with no ui block says nothing of the plugin
  chat.write(reply("complete", "Plain words."));
  await expect.poll(() => chat.host.innerText).toContain("Plain words.");
  expect(chat.host.querySelector("[data-genui-off]")).toBeNull();

  await chat.close();
});

test.each(genuis)(
  "$version: approved startup shows the original reply without an off prompt while the catalog loads",
  async (genui) => {
    const ready = Promise.withResolvers<void>();
    const chat = await open(null, {
      ...offered(genui),
      catalog: async () => {
        await ready.promise;
        return offered(genui).catalog();
      },
    });

    try {
      chat.write(reply("complete", said));
      await expect
        .poll(() => chat.host.querySelector("pre code")?.textContent)
        .toContain("Pick one");
      expect(chat.host.querySelector("[data-genui-off]")).toBeNull();

      ready.resolve();
      await expect.poll(() => buttons(chat.host)).toContain("Yes");
      expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
    } finally {
      ready.resolve();
      await chat.close();
    }
  },
);

test.each(genuis)(
  "$version: a failed approved startup shows the plugin error and lets the reader retry",
  async (genui) => {
    let retry = false;
    const chat = await open(null, {
      ...offered(genui),
      catalog: async () =>
        retry
          ? offered(genui).catalog()
          : [{ id: "genui", clientBundle: "(function(){return {}})", clientBundleHash: "bad" }],
    });

    try {
      chat.write(reply("complete", said));
      await expect
        .poll(() => chat.host.querySelector("[data-genui-off] [role=alert]")?.textContent)
        .toContain("default export");

      retry = true;
      const button = chat.host.querySelector<HTMLButtonElement>("[data-genui-off] button");
      await act(async () => button?.click());
      await expect.poll(() => buttons(chat.host)).toContain("Yes");
      expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
    } finally {
      await chat.close();
    }
  },
);

test.each(genuis)(
  "$version: a fresh browser draws the ui after a clipped road without a visit to Settings",
  async (genui) => {
    const chat = await open(null, offered(genui));
    chat.write(reply("complete", clipped));

    await expect.poll(() => buttons(chat.host)).toContain("Yes");
    expect(chat.host.innerText).toContain("a run passed");
    expect(chat.host.innerText).toContain("Here is the pick.");
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
    expect(chat.live.resolve(lines.of({ agent: "a1", id: "7" })).get()?.item).toMatchObject({
      text: clipped,
    });

    await chat.close();
  },
);

test.each(genuis)(
  "$version: a clipped road with open streams after its legend still renders the next ui block",
  async (genui) => {
    const chat = await open(genui);
    const road = clipped.replace(fence, "\nopen, on no leg: docs, review\n" + fence);
    chat.write(reply("complete", road));

    await expect.poll(() => buttons(chat.host)).toContain("Yes");
    expect(chat.host.innerText).toContain("open, on no leg: docs, review");
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
    await chat.close();
  },
);

test.each(genuis)(
  "$version: an example containing a ui fence stays code and does not ask to enable a running plugin",
  async (genui) => {
    const chat = await open(genui);
    chat.write(reply("complete", [fence + "`md", clipped, fence + "`"].join("\n")));

    await expect.poll(() => chat.host.querySelector("pre code")?.textContent).toContain("Pick one");
    expect(buttons(chat.host)).not.toContain("Yes");
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();

    await chat.close();
  },
);

test.each(genuis)(
  "$version: after an explicit opt-out, Turn on renders a ui reply even when the road starts mid-block",
  async (genui) => {
    localStorage.setItem(approvalsKey, "[]");
    const chat = await open(null, offered(genui));
    const synced = await chat.live.run(chat.backend.sync);
    expect(synced).toEqual({ kind: "synced", plugins: 1, running: 0 });
    chat.write(reply("complete", clipped));

    await expect
      .poll(() => chat.host.querySelector("[data-genui-off]")?.textContent)
      .toBe(
        "The Generative UI plugin draws the ui blocks here, once this browser lets it run.Turn on",
      );
    expect(chat.host.querySelector("[data-genui-off] a")).toBeNull();
    const on = chat.host.querySelector<HTMLButtonElement>("[data-genui-off] button");
    await act(async () => on?.click());

    await expect.poll(() => buttons(chat.host)).toEqual(expect.arrayContaining(["Yes", "No"]));
    expect(chat.host.querySelector("[data-genui-off]")).toBeNull();
    expect(chat.host.innerText).not.toContain('Card("Pick one"');
    expect(JSON.parse(localStorage.getItem(approvalsKey) ?? "[]")).toEqual(["genui"]);

    chat.write(reply("complete", said));
    await expect.poll(() => chat.host.innerText).not.toContain("a run passed");
    expect(chat.host.querySelector("pre code")).toBeNull();
    expect(buttons(chat.host)).toEqual(expect.arrayContaining(["Yes", "No"]));

    localStorage.removeItem(approvalsKey);
    await chat.close();
  },
);

test.each(genuis)(
  "$version: a ui reply draws at once when its chat opens: no blank while code loads",
  async (genui) => {
    const chat = await open(genui);
    chat.write(reply("complete", said));

    // React shows a part that waited on a file only after 300 ms; the plugin's frame comes with the plugin instead
    await new Promise((done) => requestAnimationFrame(done));
    await new Promise((done) => requestAnimationFrame(done));
    expect(chat.host.innerText).toContain("Here is the pick.");
    expect(chat.host.innerText).toContain("Pick one");

    await chat.close();
  },
);
