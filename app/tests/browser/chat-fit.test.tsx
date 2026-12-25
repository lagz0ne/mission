import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";

import "@/style.css";

import { daemon, fence, open, reply } from "./genui-mount";
import { genuis } from "./genui/bundles";
import { fakeLink, joined } from "./paseo-side";

const word = "LongIdentifier".repeat(15);
const label = "Review" + word;
const value = "Cell" + word;
const nested = "Choose" + word;

const card = [
  fence + "ui",
  `Card("Options", [Button("${label}", icon: "send"), Button("Cancel"), Table(["Key", "Value", "Action"], [["Path", "${value}", Button("${nested}")]])])`,
  fence,
].join("\n");

function fits(host: HTMLElement, item: HTMLElement, spare = 1) {
  const box = item.getBoundingClientRect();
  const outer = host.getBoundingClientRect();
  expect.soft(box.left).toBeGreaterThanOrEqual(outer.left);
  expect.soft(box.right).toBeLessThanOrEqual(outer.right);
  expect.soft(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + spare);
}

/** The text's own element, in view: a table wider than its card scrolls there. */
function shown(host: HTMLElement, text: string) {
  const leaf = [...host.querySelectorAll<HTMLElement>("*")].find(
    (one) => !one.children.length && one.textContent === text,
  );
  leaf?.scrollIntoView({ block: "nearest", inline: "center" });
  return leaf;
}

function checkText(host: HTMLElement, text: string, spare = 1) {
  const leaf = shown(host, text);
  if (!leaf) throw new Error("Missing text " + text);

  fits(host, leaf, spare);
  expect.soft(leaf.getBoundingClientRect().height).toBeGreaterThan(24);
  return leaf;
}

function checkButton(host: HTMLElement, text: string) {
  // Chromium breaks a line of joined letters ("tif") late in a narrow box: it may use the button's padding (12 px)
  const leaf = checkText(host, text, 12);
  const button = leaf.closest<HTMLElement>('[role="button"], button');
  if (!button?.parentElement) throw new Error("Missing control " + text);

  fits(button.parentElement, button);
  fits(button, leaf, 12);
}

/** The first and last column of the host, in its own px, with ink left of a list line's text: its marker as drawn. */
async function markerInk(host: HTMLElement, line: HTMLElement) {
  const shot = await page.screenshot({ element: host, base64: true, save: false });
  const picture = new Image();
  picture.src = "data:image/png;base64," + shot;
  await picture.decode();
  const canvas = new OffscreenCanvas(picture.width, picture.height);
  const draw = canvas.getContext("2d");
  if (!draw) throw new Error("No canvas");
  draw.drawImage(picture, 0, 0);

  const outer = host.getBoundingClientRect();
  const box = line.getBoundingClientRect();
  const scale = picture.width / outer.width;
  const width = Math.floor((box.left - outer.left) * scale);
  const top = Math.ceil((box.top - outer.top) * scale);
  const { data } = draw.getImageData(0, top, width, Math.floor(box.height * scale));
  const paper = data.slice(0, 3);
  const inked = Array.from({ length: width }, (_, x) => x).filter((x) => {
    for (let at = x * 4; at < data.length; at += width * 4) {
      if (paper.some((shade, part) => Math.abs(shade - (data[at + part] ?? 0)) > 40)) return true;
    }
    return false;
  });
  return [inked.at(0), inked.at(-1)].map((x) => (x === undefined ? null : x / scale));
}

/** The whole chat, its column and gutters too, with one reply. */
async function openChat(text: string) {
  const entry = { seqStart: 1, timestamp: "t1", item: { type: "assistant_message", text } };
  const fake = fakeLink([], false, {
    timeline: async () => ({
      ...JSON.parse(JSON.stringify({ entries: [entry], endCursor: { epoch: "e1", seq: 1 } })),
      reset: false,
      hasOlder: false,
    }),
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;flex-direction:column";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );

  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  return { host, close };
}

for (const width of [390, 1280]) {
  test("a list's dots and numbers show whole at " + width, async () => {
    await page.viewport(width, 844);
    const chat = await openChat(
      "What changed:\n\n- The dots of a list show whole\n\nThe last steps:\n\n10. The number shows whole\n11. This one too",
    );
    try {
      await expect.poll(() => chat.host.querySelectorAll("li").length).toBe(3);
      const column = chat.host.querySelector<HTMLElement>("[data-chat-column]");
      const row = chat.host.querySelector<HTMLElement>("[data-at]");
      const text = row?.querySelector("p");
      if (!column || !row || !text) throw new Error("Missing row");

      for (const line of row.querySelectorAll("li")) {
        const shown = await markerInk(chat.host, line);
        // the same marker with nothing to clip it
        row.style.contentVisibility = "visible";
        const whole = await markerInk(chat.host, line);
        row.style.contentVisibility = "";

        expect.soft(shown).toEqual(whole);
        expect.soft(whole[0]).toBeGreaterThanOrEqual(row.getBoundingClientRect().left);
      }

      if (import.meta.env.VITE_SHOT) {
        await page.screenshot({ element: chat.host, path: `../../.shots/list-dots-${width}.png` });
      }

      // the text keeps its edge, the column's own
      const gutter = parseFloat(getComputedStyle(column).paddingLeft);
      expect(text.getBoundingClientRect().left).toBe(column.getBoundingClientRect().left + gutter);
      expect(text.getBoundingClientRect().right).toBe(
        column.getBoundingClientRect().right - gutter,
      );
    } finally {
      await chat.close();
    }
  });
}

test("long reply text wraps while tables and code scroll locally on a phone", async () => {
  await page.viewport(320, 844);
  const chat = await open(null);
  try {
    const table = "| Path | Result |\n| --- | --- |\n| " + word + " | OK |";
    const code = [fence, word, fence].join("\n");
    chat.write(reply("complete", [word, table, code].join("\n\n")));
    await expect.poll(() => chat.host.querySelector("pre")?.textContent).toContain(word);

    const paragraph = chat.host.querySelector("p");
    if (!paragraph) throw new Error("Missing prose");
    fits(chat.host, paragraph);

    for (const tag of ["table", "pre"]) {
      const block = chat.host.querySelector<HTMLElement>(tag);
      if (!block) throw new Error("Missing " + tag);
      expect.soft(block.scrollWidth).toBeGreaterThan(block.clientWidth);
      expect.soft(block.getBoundingClientRect().right).toBeLessThanOrEqual(320);
      expect.soft(getComputedStyle(block).overflowX).toBe("auto");
    }
  } finally {
    await chat.close();
  }
});

for (const width of [320, 390, 1024]) {
  test("long words and links stay in the user bubble at " + width, async () => {
    await page.viewport(width, 844);
    const chat = await open(null);
    try {
      const url = "https://example.org/" + word;
      chat.write(reply("complete", word + "\n" + url, "user_message"));

      const bubble = () => chat.host.querySelector<HTMLElement>("[data-said]");
      await expect.poll(() => bubble()?.querySelector("a")?.textContent).toContain(word);
      const item = bubble();
      if (!item) throw new Error("Missing user bubble");

      fits(chat.host, item);
      expect(item.clientWidth).toBeLessThanOrEqual(Math.ceil(width * 0.94));
    } finally {
      await chat.close();
    }
  });

  test.each(genuis)(
    "$version: long GenUI buttons and table values wrap at " + width,
    async (genui) => {
      await page.viewport(width, 844);
      const chat = await open(genui);
      try {
        chat.write(reply("complete", card));
        await expect.poll(() => chat.host.textContent).toContain(nested);
        // the table takes its width once it is laid out (a ResizeObserver's turn)
        await expect
          .poll(() => shown(chat.host, value)?.getBoundingClientRect().right)
          .toBeLessThanOrEqual(width);

        checkButton(chat.host, label);
        checkText(chat.host, value);
        checkButton(chat.host, nested);
      } finally {
        await chat.close();
      }
    },
  );
}
