import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { loadHosts } from "@/paseo/hosts";
import { NewAgent } from "@/paseo/new-agent";
import { kit } from "@/paseo/runtime";
import { SettingsScreen } from "@/paseo/screens";
import { shell } from "@/shell";
import { Palette } from "@/shell/palette";
import { setPalette } from "@/shell/state";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// Focus, calm (the human, 12-24: shadcn's ring on a focused field "looks quite ridiculous" and broke the custom
// chevron of a select). A field shows focus in its own 1 px border; nothing outside it, nothing moves, the chevron
// stays. A button shows nothing to a mouse, and a thin line inside it to the keyboard, 3:1 on what is next to it.

function Parts() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <SettingsScreen />
      <kit.SettingsSection title="Plugin">
        <kit.SettingsCard>
          <kit.SettingsInput
            label="Extra folders"
            placeholder="Folders"
            onChangeText={() => undefined}
          />
          <kit.SettingsSelect
            label="Default folder"
            options={[{ label: "Remote folder", value: "r" }]}
            value="r"
            onValueChange={() => undefined}
          />
        </kit.SettingsCard>
      </kit.SettingsSection>
      <form className="flex flex-col gap-3 rounded-md border bg-card p-3">
        <Textarea data-part="textarea" />
        <Input data-part="invalid" aria-invalid="true" defaultValue="bad" />
        <div className="flex gap-2">
          <Button data-part="plain" type="button">
            Plain
          </Button>
          <Button data-part="primary" type="button" variant="primary">
            Primary
          </Button>
        </div>
      </form>
      <NewAgent />
      <Palette />
    </div>
  );
}

const mount = async () => {
  const fake = fakeLink([], false, {
    call: async (method) =>
      method === "listHosts"
        ? { self: { serverId: "self", label: "Local" }, hosts: [] }
        : { entries: [], providers: [] },
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [shell({ store: localStorage })],
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: Parts }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });

  const host = document.createElement("main");
  document.body.append(host);
  const view = createRoot(host);

  await live.run(loadHosts, { input: {} });
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  onTestFinished(async () => {
    await act(async () => view.unmount());
    host.remove();
    await live.close();
  });

  return { host, live };
};

/** A CSS colour as the screen shows it over the grounds under it: [r, g, b], 0 to 255. */
function shown(color: string, under: Element | null) {
  const grounds: string[] = [];
  for (let at = under; at; at = at.parentElement) {
    grounds.unshift(getComputedStyle(at).backgroundColor);
  }

  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext("2d", { willReadFrequently: true });
  if (!paint) throw new Error("no canvas");
  for (const one of ["#fff", getComputedStyle(document.body).backgroundColor, ...grounds, color]) {
    paint.fillStyle = one;
    paint.fillRect(0, 0, 1, 1);
  }
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** WCAG contrast of two shown colours. */
function contrast(a: number[], b: number[]) {
  const light = (rgb: number[]) => {
    const [r = 0, g = 0, b = 0] = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

const box = (el: Element) => {
  const r = el.getBoundingClientRect();
  return [r.x, r.y, r.width, r.height];
};

/** No ring outside the box: no shadow, and an outline only inside it. */
const noOuterRing = (el: Element) => {
  const s = getComputedStyle(el);
  expect(s.boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px,? ?/g, "").trim() || "none").toBe(
    "none",
  );
  if (s.outlineStyle !== "none") {
    expect(parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset)).toBeLessThanOrEqual(0);
  }
};

/** Ends the colour transitions, so a read sees the focused state. */
const settle = () => {
  for (const one of document.getAnimations()) one.finish();
};

const the = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error("no " + selector);
  return found;
};

/** Clicks a field and checks it: its box and its chevron's box stay, no ring outside, its border a 3:1 ink. */
async function clickField(
  field: HTMLElement,
  chevron?: Element | null,
  outer: HTMLElement = field,
) {
  field.scrollIntoView({ block: "center" });
  settle();
  await new Promise(requestAnimationFrame);
  const before = {
    field: box(outer),
    chevron: chevron ? box(chevron) : [],
    border: getComputedStyle(outer).borderTopColor,
  };

  // force: in the wide dialog Playwright's wait for a still target times out, though the box holds still frame to frame
  await userEvent.click(field, { position: { x: 6, y: 6 }, force: true });
  if (field.tagName === "SELECT") await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(field);
  settle();

  expect(box(outer)).toEqual(before.field);
  if (chevron) expect(box(chevron)).toEqual(before.chevron);
  noOuterRing(outer);
  noOuterRing(field);

  const after = getComputedStyle(outer);
  const under = outer.parentElement;
  if (after.borderTopWidth === "0px") {
    // the settings select has no border: a line inside it
    expect(after.outlineWidth).toBe("1px");
    expect(
      contrast(shown(after.outlineColor, outer), shown("transparent", outer)),
    ).toBeGreaterThanOrEqual(3);
  } else {
    expect(after.borderTopWidth).toBe("1px");
    expect(after.borderTopColor).not.toBe(before.border);
    expect(
      contrast(shown(after.borderTopColor, under), shown("transparent", under)),
    ).toBeGreaterThanOrEqual(3);
  }
  field.blur();
}

/** An invalid field stays red when focused, with no glow. */
async function clickInvalid() {
  const invalid = the("[data-part=invalid]");
  noOuterRing(invalid);

  await userEvent.click(invalid);
  settle();

  noOuterRing(invalid);
  const [r = 0, g = 0, b = 0] = shown(
    getComputedStyle(invalid).borderTopColor,
    invalid.parentElement,
  );
  expect(r).toBeGreaterThan(g + 60);
  expect(r).toBeGreaterThan(b + 60);
  invalid.blur();
}

/** A button: nothing for the mouse; for the keyboard a 1 px line inside it, 3:1 on its own fill, its box the same. */
async function pressButton(part: string, before: string) {
  const button = the(`[data-part=${part}]`);
  const rest = box(button);

  await userEvent.click(button);
  settle();
  expect(getComputedStyle(button).outlineStyle).toBe("none");
  noOuterRing(button);
  button.blur();

  the(before).focus();
  await userEvent.keyboard("{Tab}");
  expect(document.activeElement).toBe(button);
  settle();

  const s = getComputedStyle(button);
  expect(s.outlineStyle).toBe("solid");
  expect(s.outlineWidth).toBe("1px");
  noOuterRing(button);
  expect(
    contrast(shown(s.outlineColor, button), shown("transparent", button)),
  ).toBeGreaterThanOrEqual(3);
  expect(box(button)).toEqual(rest);
  button.blur();
}

/** The new agent's model field (a button with its own chevron): one field, its chevron stays. */
async function clickModel() {
  await userEvent.click(the("[aria-label='New agent']"));
  await expect
    .poll(() => document.querySelector("[data-create] button[data-field]"))
    .not.toBeNull();

  const model = the("[data-create] button[data-field]");
  await clickField(model, model.querySelector("svg"));

  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-create]")).toBeNull();
}

/** The palette's search, an input group: only its outer box changes, its icon stays. */
async function clickSearch(live: Awaited<ReturnType<typeof mount>>["live"]) {
  act(() => {
    live.run(setPalette, { input: true });
  });
  await expect.poll(() => document.querySelector("[data-slot=command-input]")).not.toBeNull();

  const search = the("[data-slot=command-input]");
  const group = the("[data-slot=input-group]");
  search.blur();
  await clickField(search, group.querySelector("svg"), group);
}

for (const [width, dark] of [
  [390, false],
  [1400, true],
] as const) {
  test(`a focused field changes only its own border, and a button only its inside, at ${width} px, ${dark ? "dark" : "light"}`, async () => {
    await page.viewport(width, 900);
    document.documentElement.classList.toggle("dark", dark);
    onTestFinished(() => document.documentElement.classList.remove("dark"));
    const { live } = await mount();
    await document.fonts.ready;

    // the settings select draws only its chevron; the plugin's select and text field have a border
    await clickField(the("[data-settings-row][data-inline] > select"));
    await clickField(the("[data-settings-row]:not([data-inline]) > select"));
    await clickField(the("input[placeholder=Folders]"));
    await clickField(the("[data-part=textarea]"));
    await clickInvalid();

    await pressButton("plain", "[data-part=invalid]");
    await pressButton("primary", "[data-part=plain]");

    await clickModel();
    await clickSearch(live);
  });
}
