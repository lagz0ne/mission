import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { missions, type Mission } from "@/board/contract";
import { Marks } from "@/board/mission-row";
import { HowItRuns } from "@/chats/brief-more";

import "@/style.css";

// The quiet marks of how a mission runs (the human, 12-15, new-new: "an indicator onto the sidebar, onto menu detail
// and onto the header ... very subtle"): only where it is not the default; muted, icon size, no colour.

const mission = (slug: string, more: Partial<Mission>): Mission => ({
  project: "p",
  slug,
  legs: [],
  state: "now",
  last: "2026-12-15T05:00:00Z",
  focus: { leg: "", text: "", more: 0 },
  ...more,
});

test("a long run and a main checkout get a mark each, with its words and tip; the default gets none", async () => {
  const server = await createScope({
    capsules: [board.live({ serve: true }), memory.server({ services: [board.live] })],
  }).ready;
  const write = server.controller(missions);
  write.set(mission("both", { long: true, main: true }));
  write.set(mission("plain", {}));
  const tab = await createScope({
    capsules: [exits({ store: localStorage }), memory.client({ peer: server }), board.live({ read: memory.client })],
  }).ready;
  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  await act(async () =>
    page.render(
      <ScopeProvider scope={tab}>
        <div data-case="both">
          <Marks project="p" slug="both" />
        </div>
        <div data-case="quiet">
          <Marks project="p" slug="both" quiet />
        </div>
        <div data-case="plain">
          <Marks project="p" slug="plain" />
        </div>
        <dl data-case="how-both">
          <HowItRuns project="p" slug="both" />
        </dl>
        <dl data-case="how-plain">
          <HowItRuns project="p" slug="plain" />
        </dl>
        <dl data-case="how-later">
          <HowItRuns project="p" slug="later" />
        </dl>
      </ScopeProvider>,
    ),
  );
  const at = (sel: string) => element.querySelector<HTMLElement>(sel);

  await expect.poll(() => [...element.querySelectorAll("[data-case=both] [data-mark]")].map((x) => x.getAttribute("data-mark"))).toEqual(["long", "main"]);
  expect([...element.querySelectorAll("[data-case=both] [role=img]")].map((x) => [x.getAttribute("aria-label"), x.getAttribute("data-tip")])).toEqual([
    ["Long run", "Long run"],
    ["Main checkout", "Main checkout"],
  ]);
  // in a line whose link covers it: no tip, and a tap goes through to the line
  const quiet = at("[data-case=quiet] [data-marks]");
  expect(quiet?.querySelector("[data-tip]")).toBeNull();
  expect(quiet ? getComputedStyle(quiet).pointerEvents : "").toBe("none");
  // muted: the colour of muted text, at icon size
  const icon = at("[data-case=both] [role=img]");
  expect(icon ? getComputedStyle(icon).width : "").toBe("12px");
  // a long run's own mark, Mission's orbit (ux-detail), not lucide's Repeat
  expect(at("[data-case=both] [data-mark=long]")?.getAttribute("data-icon")).toBe("long-run");
  expect(at("[data-case=plain] [data-marks]")).toBeNull();

  // in the brief's facts: its type and where it works, each a small label and its value (ux-detail)
  expect(at("[data-case=how-both]")?.textContent).toBe("TypeLong runWhereMain checkout");
  expect(at("[data-case=how-plain]")?.textContent).toBe("TypeUntil doneWhereWorktree");
  // not read yet: nothing, not the defaults that would flip (review: "Until done" turned "Long run" as it came)
  expect(at("[data-case=how-later]")?.textContent).toBe("");
  write.set(mission("later", { long: true, main: true }));
  await expect.poll(() => at("[data-case=how-later]")?.textContent).toBe("TypeLong runWhereMain checkout");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});
