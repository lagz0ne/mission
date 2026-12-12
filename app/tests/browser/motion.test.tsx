import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";

import "@/style.css";

// Motion, as the browser runs it: a sheet slides in on the drawer curve, a button gives under a press. Only transform
// properties move, so the compositor does the work.

/** Every style rule of the page's sheets, inside layers and media too. */
const rules = (list: CSSRuleList): CSSStyleRule[] =>
  [...list].flatMap((rule) =>
    rule instanceof CSSStyleRule
      ? [rule]
      : rule instanceof CSSGroupingRule || rule instanceof CSSLayerBlockRule
        ? rules(rule.cssRules)
        : [],
  );

test("a sheet slides in from its side on the drawer curve: a transition of translate, 300 ms", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  // closed, then opened: as the progress panel opens from a tap
  const draw = (open: boolean) =>
    act(async () =>
      root.render(
        <Sheet open={open}>
          <SheetContent side="right" data-sheet>
            <SheetTitle>Progress</SheetTitle>
          </SheetContent>
        </Sheet>,
      ),
    );
  await draw(false);
  await draw(true);

  const sheet = () => document.querySelector<HTMLElement>("[data-sheet]");
  await expect
    .poll(() =>
      (sheet()?.getAnimations() ?? []).some(
        (one) => one instanceof CSSTransition && one.transitionProperty === "translate",
      ),
    )
    .toBe(true);
  const style = getComputedStyle(sheet() ?? document.body);
  expect(style.transitionDuration).toContain("0.3s");
  expect(style.transitionTimingFunction).toContain("cubic-bezier(0.32, 0.72, 0, 1)");

  await act(async () => root.unmount());
  host.remove();
});

test("a button gives under a press: scale 0.97, and its scale is part of its transition", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Button>Send</Button>));

  const press = [...document.styleSheets]
    .flatMap((sheet) => rules(sheet.cssRules))
    .find((rule) => rule.selectorText.includes("button:not(:disabled):active"));
  expect(press?.style.scale).toBe("0.97");
  const button = host.querySelector("button");
  if (!button) throw new Error("no button");
  expect(getComputedStyle(button).transitionProperty).toContain("scale");

  await act(async () => root.unmount());
  host.remove();
});
