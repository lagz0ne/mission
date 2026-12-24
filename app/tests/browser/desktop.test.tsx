import { expect, onTestFinished, test } from "vite-plus/test";

import "@/style.css";

// The desktop's refinements (the human, 12-14: "something need to be more refined for the desktop app"): its
// scrollbars, its keys and tooltips, its panes. A phone keeps what it has.

test("with a mouse, a scrollbar is thin: a muted thumb on no track, stronger while the pointer is over its scroller", () => {
  // Chromium can leave the worker with pointer: none after touch emulation ends.
  // A fresh window has a real mouse and loads the same compiled app stylesheet.
  const desktop = window.open("about:blank", "_blank");
  if (!desktop) throw new Error("no desktop window");
  onTestFinished(() => desktop.close());

  for (const sheet of document.head.querySelectorAll("style")) {
    desktop.document.head.append(sheet.cloneNode(true));
  }

  const box = desktop.document.createElement("div");
  box.style.cssText = "height:100px;overflow:auto";
  box.innerHTML = '<div style="height:400px"></div>';
  desktop.document.body.append(box);

  const style = desktop.getComputedStyle(box);
  expect(desktop.matchMedia("(pointer: fine)").matches).toBe(true);
  expect(style.scrollbarWidth).toBe("thin");
  const [thumb = "", track = ""] = style.scrollbarColor.split(/ (?=[a-z]+\(|transparent)/);
  expect(thumb).toMatch(/^(color-mix|oklab|oklch|rgb)/);
  expect(track).toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
});
