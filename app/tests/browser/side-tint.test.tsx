import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { LeadDot } from "@/board/mission-row";

import "@/style.css";

// The menu's lead dot at work (the human, 12-14: "color working state icon on the sidebar, faded"): its turning ring in
// the working amber at 70%, in light and in dark; a lead that waits keeps its grey ring.

/** The colour a class gives, as the browser computes it. */
const colourOf = (className: string) => {
  const probe = document.createElement("span");
  probe.className = className;
  document.body.append(probe);

  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
};

test("a lead at work turns in the faded working amber, light and dark; one that waits is a grey ring", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <>
        <LeadDot status="running" />
        <LeadDot status="idle" />
      </>,
    ),
  );

  const ring = () => host.querySelector('[aria-label="Lead running"] svg') ?? document.body;
  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);
    expect(getComputedStyle(ring()).color).toBe(colourOf("text-working/70"));
    expect(getComputedStyle(ring()).color).not.toBe(colourOf("text-primary/60"));
  }

  document.documentElement.classList.remove("dark");
  expect(host.querySelector('[aria-label="Lead idle"]')?.className).toContain("ring-muted-foreground");
  await act(async () => root.unmount());
  host.remove();
});
