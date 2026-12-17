import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import "@/style.css";

import { fence, open, reply } from "./genui-mount";

const word = "LongIdentifier".repeat(15);
const label = "Review" + word;
const value = "Cell" + word;
const nested = "Choose" + word;

const card = [
  fence + "ui",
  `Card("Options", [Button("${label}", icon: "send"), Button("Cancel"), Table(["Key", "Value", "Action"], [["Path", "${value}", Button("${nested}")]])])`,
  fence,
].join("\n");

function fits(host: HTMLElement, item: HTMLElement) {
  const box = item.getBoundingClientRect();
  const outer = host.getBoundingClientRect();
  expect.soft(box.left).toBeGreaterThanOrEqual(outer.left);
  expect.soft(box.right).toBeLessThanOrEqual(outer.right);
  expect.soft(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1);
}

function checkText(host: HTMLElement, text: string) {
  const leaf = [...host.querySelectorAll<HTMLElement>("*")].find(
    (one) => !one.children.length && one.textContent === text,
  );
  if (!leaf) throw new Error("Missing text " + text);

  fits(host, leaf);
  expect.soft(leaf.getBoundingClientRect().height).toBeGreaterThan(24);
  return leaf;
}

function checkButton(host: HTMLElement, text: string) {
  const leaf = checkText(host, text);
  const button = leaf.closest<HTMLElement>('[role="button"], button');
  if (!button?.parentElement) throw new Error("Missing control " + text);

  fits(button.parentElement, button);
  fits(button, leaf);
}

test("long reply text wraps while tables and code scroll locally on a phone", async () => {
  await page.viewport(320, 844);
  const chat = await open(false);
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
    const chat = await open(true);
    try {
      const url = "https://example.org/" + word;
      chat.write(reply("complete", word + "\n" + url, "user_message"));

      const bubble = () => chat.host.querySelector<HTMLElement>("[data-said]");
      await expect.poll(() => bubble()?.querySelector("a")?.textContent).toContain(word);
      const item = bubble();
      if (!item) throw new Error("Missing user bubble");

      fits(chat.host, item);
      expect(item.clientWidth).toBeLessThanOrEqual(Math.ceil(width * 0.85));
    } finally {
      await chat.close();
    }
  });

  test("long GenUI buttons and table values wrap at " + width, async () => {
    await page.viewport(width, 844);
    const chat = await open(true);
    try {
      chat.write(reply("complete", card));
      await expect.poll(() => chat.host.textContent).toContain(nested);
      checkButton(chat.host, label);
      checkText(chat.host, value);
      checkButton(chat.host, nested);
    } finally {
      await chat.close();
    }
  });
}
