import { expect, test } from "vite-plus/test";

import { topStrip } from "@/shell/frame";

import "@/style.css";

// Installed (display-mode: standalone), the window's title over the app has no line of its own, so the bars under it
// looked cut off (the human, 12-14: "up top may need a hair of border so on PWA that doesn't look like cut off"). The
// frame's top strip (src/shell/frame.tsx) draws a hairline under it then, and only then: a test cannot install the
// page, so it reads the rule the browser holds.

/** Every rule of the page's sheets, with the rules inside it. */
const every = (list: CSSRuleList): CSSRule[] =>
  [...list].flatMap((rule) => [rule, ...("cssRules" in rule && rule.cssRules instanceof CSSRuleList ? every(rule.cssRules) : [])]);

test("installed, the top strip has a hairline under it; in a tab, none", () => {
  const rules = [...document.styleSheets].flatMap((sheet) => every(sheet.cssRules));
  const standalone = rules.filter(
    (rule) => rule instanceof CSSMediaRule && /display-mode:\s*standalone/.test(rule.conditionText),
  );
  const hair = standalone.filter((rule) => /border-bottom-width:\s*1px/.test(rule.cssText));
  expect(hair.length).toBeGreaterThan(0);
  expect(hair.map((rule) => `${rule.parentRule?.cssText ?? ""}${rule.cssText}`).join("\n")).toContain("border-b");

  // in a tab the media does not match, so the strip has no border
  const strip = document.createElement("div");
  strip.className = topStrip;
  document.body.append(strip);
  expect(matchMedia("(display-mode: standalone)").matches).toBe(false);
  expect(getComputedStyle(strip).borderBottomWidth).toBe("0px");
  strip.remove();
});
