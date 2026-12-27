import html from "@repo/app/cmds/index.html?raw";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { Logo } from "@/brand/logo";

import "@/style.css";

import { openAccounts, sizes } from "./accounts-place";

// Run only the inline fallback in a tab with no entry module or network. Advance the ten-second wait.
test("a slow entry file offers Reload and can still take over", async () => {
  const frame = document.createElement("iframe");
  const body = html
    .slice(html.indexOf("<body>"), html.indexOf('<script type="module"'))
    .replace('"%OWNERS%"', "[]");
  frame.srcdoc = body.replace(
    "<body>",
    `<body><script>
    window.setTimeout = (fn,delay) => { if(delay <= 150 || delay === 10000) queueMicrotask(fn) };
  </script>`,
  );
  document.body.append(frame);
  try {
    const doc = () => frame.contentDocument;
    await expect.poll(() => doc()?.querySelector("button")?.textContent?.trim()).toBe("Reload");
    expect(doc()?.querySelector("#opening [role=alert]")?.textContent).toContain(
      "This takes longer than usual.",
    );
    expect(doc()?.querySelector("[data-loading]")).toBeNull();

    const app = doc()?.getElementById("app");
    app?.append(document.createElement("main"));
    await expect.poll(() => doc()?.querySelector("[data-splash]")).toBeNull();
    expect(app?.firstElementChild?.tagName).toBe("MAIN");
  } finally {
    frame.remove();
  }
});

test.each(sizes)(
  "the inert bar uses the live icons and their positions at %i px",
  async (width, height) => {
    await page.viewport(width, height);
    const one = await openAccounts();
    const { StaticBars } = await import("@/shell/places");

    const opening = document.createElement("div");
    opening.className = "fixed inset-0 flex flex-col sm:flex-row";
    document.body.append(opening);
    const bars = createRoot(opening);

    try {
      await one.atList();
      bars.render(
        <>
          <StaticBars logo={<Logo word={false} />} />
          <div className="flex-1 max-sm:order-first" />
        </>,
      );
      await expect.poll(() => opening.querySelector("[data-place]")).toBeTruthy();
      opening.querySelectorAll('[data-place="/harnesses"]').forEach((icon) => icon.remove());

      const live = document.querySelector(
        width === 390 ? "[data-phone-dock]" : 'nav[aria-label="Places"]',
      );
      if (!live) throw Error("No live bar");

      const icons = (bar: Element) =>
        [...bar.querySelectorAll("svg")].filter((icon) => icon.checkVisibility());
      const positions = (bar: Element) =>
        icons(bar).map((icon) => [icon.innerHTML, icon.getBoundingClientRect().toJSON()]);

      expect(icons(opening).length).toBeGreaterThan(0);
      expect(icons(opening).every((icon) => icon.closest("[inert][aria-hidden=true]"))).toBe(true);
      expect(opening.querySelector("a,button")).toBeNull();
      expect(positions(opening)).toEqual(positions(live));
    } finally {
      bars.unmount();
      opening.remove();
      await one.close();
    }
  },
);
