import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { RoleBook, RoleRow } from "@/paseo/roles-contract";

import { fakeBook, openAccounts, sizes } from "./accounts-place";
import { roleSide, strategyNow } from "./paseo-side";

import "@/style.css";

function fakeRoles(): RoleBook {
  const lead: RoleRow = {
    role: "lead",
    provider: "claude",
    model: "opus",
    effort: "high",
    mode: "auto",
    was: "v1",
    fixed: {},
  };
  const models = (names: string[]) =>
    names.map((label) => ({
      id: label.split(" ")[0]!.toLowerCase(),
      label,
      thinkingOptions: [{ id: "high" }, { id: "medium" }],
    }));
  return {
    rows: [
      { ...lead, role: "reporter", model: "sonnet", effort: "medium" },
      lead,
      { ...lead, role: "doer", provider: "codex", model: "gpt-5.4", mode: "auto-review" },
    ],
    profiles: [
      {
        id: "claude",
        base: "claude",
        label: "Claude",
        models: models(["Opus 5.5", "Sonnet"]),
        modes: [{ id: "auto" }, { id: "plan" }],
      },
      {
        id: "codex",
        base: "codex",
        label: "Codex",
        models: models(["GPT-5.4"]),
        modes: [{ id: "auto-review" }, { id: "full" }],
      },
    ],
    rolling: [],
    cap: ["auto-review"],
  };
}

async function shot(name: string, width: number) {
  await document.fonts.ready;
  const target = document.querySelector<HTMLElement>("[data-roles]")!;
  target.scrollIntoView({ block: "center" });
  expect(target.scrollWidth).toBeLessThanOrEqual(target.clientWidth);

  if (!import.meta.env.VITE_SHOT) return;
  for (const theme of ["light", "dark"]) {
    document.documentElement.classList.toggle("dark", theme === "dark");
    await page.screenshot({
      path: "../../.shots/roles-" + name + "-" + width + "-" + theme + ".png",
    });
  }
  document.documentElement.classList.remove("dark");
}

for (const [width, height] of sizes) {
  test(
    "Accounts starts at the top and keeps its place through role edits and Back at " + width,
    async () => {
      await page.viewport(width, height);
      roleSide.book = fakeRoles();
      const one = await openAccounts();
      try {
        await one.atList();
        await expect.poll(() => one.main().textContent).toContain("Mission lead");
        const box = one.scroller();
        expect(box.scrollTop).toBe(0);
        expect(one.main().querySelector("h1")!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
          box.getBoundingClientRect().top,
        );

        const lead = one.rowOf("Mission lead");
        lead.scrollIntoView({ block: "start" });
        const top = box.scrollTop;
        expect(top).toBeGreaterThan(0);
        const at = lead.getBoundingClientRect().top;
        for (const expanded of ["true", "false"]) {
          await page.elementLocator(lead).click();
          expect(lead.getAttribute("aria-expanded")).toBe(expanded);
          expect(lead.getBoundingClientRect().top).toBe(at);
          expect(box.scrollTop).toBe(top);
        }

        // The editor closes over 180 ms. Orders must come back under the same finger
        // before Playwright can scroll the list to reach a still-moving link.
        await expect
          .poll(() => lead.nextElementSibling?.getBoundingClientRect().height ?? 0)
          .toBe(0);
        expect(box.scrollTop).toBe(top);
        await page.elementLocator(one.rowOf("Orders")).click();
        await expect.poll(one.at).toBe("/accounts/mission/Orders");
        one.router.history.back();
        await one.atList();
        expect(one.scroller().scrollTop).toBe(top);
      } finally {
        roleSide.book = null;
        await one.close();
      }
    },
  );

  test("For new work edits one role at " + width, async () => {
    await page.viewport(width, height);
    roleSide.book = fakeRoles();
    roleSide.changes = [];
    const book = fakeBook();
    book.logins = book.logins.filter((_, i) => i === 0 || i === 2);

    const one = await openAccounts({ book, github: [] });
    try {
      await one.atList();
      await expect.poll(() => one.main().textContent).toContain("For new work");
      const region = page.getByRole("region", { name: "For new work" });
      const lead = region.getByRole("button", { name: /Mission lead/ });
      await expect.poll(() => region.element().textContent).toContain("Mission lead");

      expect(region.element().textContent).toContain("Opus 5.5 · High · Auto");
      await shot("accounts", width);
      await lead.click();
      await shot("lead", width);

      await region.getByLabelText("Model", { exact: true }).selectOptions("sonnet");
      expect(region.element().textContent).not.toContain("stays on");
      await region.getByLabelText("Effort", { exact: true }).selectOptions("medium");
      await region.getByRole("button", { name: "Save" }).click();
      await expect
        .poll(() => roleSide.changes)
        .toEqual([{ role: "lead", was: "v1", patch: { model: "sonnet", effort: "medium" } }]);
      await region.getByRole("button", { name: /Doer/ }).click();
      const select = region.getByLabelText("Permission", { exact: true });
      expect(select.element().textContent).not.toContain("Full");
    } finally {
      roleSide.book = null;
      await one.close();
    }
  });
}

test("read-only choices name their source and have no Save", async () => {
  const book = fakeRoles();
  book.rows[0]!.fixed = {
    model: "From mission lead",
    mode: "From mission lead",
    effort: "Set by environment",
  };
  roleSide.book = book;
  const one = await openAccounts();
  try {
    await one.atList();
    await expect.poll(() => one.main().textContent).toContain("For new work");
    const region = page.getByRole("region", { name: "For new work" });
    await region.getByRole("button", { name: /Project manager/ }).click();

    expect(region.element().textContent).toContain("PermissionAutoFrom mission lead");
    expect(region.element().textContent).toContain("Set by environment");
    expect(region.element().textContent).toContain("From mission lead");
    expect(region.element().querySelector("select")).toBeNull();
    expect(region.element().textContent).not.toContain("Save");
  } finally {
    roleSide.book = null;
    await one.close();
  }
});

test("lead edits name only the roles whose defaults also change", async () => {
  await page.viewport(390, 844);
  const book = fakeRoles();
  const lead = book.rows[1]!;
  const reporter = book.rows[0]!;

  reporter.model = lead.model;
  reporter.fixed = { model: "From mission lead", mode: "From mission lead" };
  book.rows[2]!.fixed = { effort: "From mission lead" };

  roleSide.book = book;
  const one = await openAccounts();
  try {
    await one.atList();
    const region = page.getByRole("region", { name: "For new work" });
    await region.getByRole("button", { name: /Mission lead/ }).click();
    expect(region.element().textContent).not.toContain("Also changes");

    await region.getByLabelText("Permission", { exact: true }).selectOptions("plan");
    expect(region.element().textContent).toContain("Also changes: Project manager");

    await region.getByLabelText("Effort", { exact: true }).selectOptions("medium");
    expect(region.element().textContent).toContain("Also changes: Doer");
    await shot("changes", 390);
    await region.getByLabelText("Permission", { exact: true }).selectOptions("auto");
    expect(region.element().textContent).not.toContain("Also changes: Project manager");
  } finally {
    roleSide.book = null;
    await one.close();
  }
});

test("provider-only defaults come from the rolling accounts, with no guessed value", async () => {
  await page.viewport(390, 844);
  const book = fakeRoles();
  book.rows[1]!.model = "";
  book.profiles[0]!.model = "opus";

  book.profiles[1]!.model = "gpt-5.4";
  book.profiles[1]!.thinkingOptionId = "medium";
  book.rolling = ["claude", "codex"];

  roleSide.book = book;
  const one = await openAccounts();
  try {
    await one.atList();
    const region = page.getByRole("region", { name: "For new work" });
    const lead = region.getByRole("button", { name: /Mission lead/ });
    await expect.element(lead).toBeVisible();
    expect(lead.element().textContent).toContain("Depends on the account");
    expect(lead.element().textContent).toContain("Auto / Auto review");

    await lead.click();
    expect(region.element().querySelector('select[aria-label="Effort"]')).toBeNull();
    await shot("depends", 390);
  } finally {
    roleSide.book = null;
    await one.close();
  }
});

test("a single rolling account supplies its real model, effort and automatic permission", async () => {
  const book = fakeRoles();
  book.rows[1]!.model = "";
  book.profiles[0]!.model = "opus";
  book.profiles[1]!.model = "gpt-5.4";

  book.profiles[1]!.thinkingOptionId = "medium";
  book.rolling = ["codex"];
  roleSide.book = book;
  const one = await openAccounts();
  try {
    await one.atList();
    const region = page.getByRole("region", { name: "For new work" });
    const lead = region.getByRole("button", { name: /Mission lead/ });
    await expect.element(lead).toBeVisible();
    expect(lead.element().textContent).toContain("GPT-5.4 · Medium · Auto review");

    await lead.click();
    expect(region.element().querySelector('select[aria-label="Effort"]')).toBeNull();
    expect(region.element().textContent).toContain("Set by profile");
  } finally {
    roleSide.book = null;
    await one.close();
  }
});

test("Full warns about the project manager before the lead saves", async () => {
  const book = fakeRoles();
  const codex = book.rows[2]!;
  book.rows[1] = { ...codex, role: "lead", automatic: true };
  book.rows[0] = {
    ...codex,
    role: "reporter",
    automatic: true,
    fixed: { model: "From mission lead", mode: "From mission lead" },
  };

  roleSide.book = book;
  const one = await openAccounts();
  try {
    await one.atList();
    const region = page.getByRole("region", { name: "For new work" });
    await region.getByRole("button", { name: /Mission lead/ }).click();
    await region.getByLabelText("Permission", { exact: true }).selectOptions("full");
    expect(region.element().textContent).toContain("Also changes: Project manager");
  } finally {
    roleSide.book = null;
    await one.close();
  }
});

for (const [fallback, rolling, spare, show] of [
  ["same-family-only", ["codex"], [], false],
  ["same-family-first", ["claude", "codex"], [], true],
  ["same-family-first", ["claude"], [], false],
  ["configured", ["claude"], ["codex"], true],
] as const) {
  test("fallback note for " + fallback + " on " + rolling.join(","), async () => {
    const book = fakeRoles();
    book.strategy = { fallback };
    book.rolling = [...rolling];
    book.fallback = [...spare];
    roleSide.book = book;

    const one = await openAccounts();
    try {
      await one.atList();
      const region = page.getByRole("region", { name: "For new work" });
      const lead = region.getByRole("button", { name: /Mission lead/ });
      await expect.element(lead).toBeVisible();
      expect(lead.element().textContent).toContain("Opus 5.5 · High · Auto");

      const note = "When tokens run out, another account may start with its own.";
      expect(region.element().textContent?.split(note).length).toBe(show ? 2 : 1);
    } finally {
      roleSide.book = null;
      await one.close();
    }
  });
}

test("an unknown strategy leaves the whole role read only", async () => {
  const book = fakeRoles();
  book.strategy = { unknown: ["fallback"] };
  roleSide.book = book;
  const one = await openAccounts();
  try {
    await one.atList();
    const region = page.getByRole("region", { name: "For new work" });
    await region.getByRole("button", { name: /Mission lead/ }).click();

    expect(region.element().textContent).toContain("Unknown token strategy");
    expect(region.element().querySelector("select")).toBeNull();
    expect(region.element().textContent).not.toContain("Save");
  } finally {
    roleSide.book = null;
    await one.close();
  }
});

test("a lead model change shows the entries that will keep their old engine", async () => {
  await page.viewport(390, 844);
  const book = fakeRoles();
  const lead = book.rows[1]!;
  lead.keep = ["reporter", "doer"];
  book.rows[0] = { ...lead, role: "reporter" };
  book.rows[2] = { ...lead, role: "doer" };

  roleSide.book = book;
  const one = await openAccounts();
  try {
    await one.atList();
    const region = page.getByRole("region", { name: "For new work" });
    await region.getByRole("button", { name: /Mission lead/ }).click();
    const model = region.getByLabelText("Model", { exact: true });
    expect(region.element().textContent).not.toContain("stays on");

    await model.selectOptions("sonnet");
    expect(region.element().textContent).toContain("Doer stays on Claude · Opus 5.5");
    expect(region.element().textContent).toContain("Project manager stays on Claude · Opus 5.5");
    await shot("stays", 390);

    await model.selectOptions("opus");
    expect(region.element().textContent).not.toContain("stays on");
  } finally {
    roleSide.book = null;
    await one.close();
  }
});

test.each(sizes)(
  "late settings fill the reserved rows in place at %i px",
  async (width, height) => {
    await page.viewport(width, height);
    const reply = Promise.withResolvers<void>();
    roleSide.book = fakeRoles();
    roleSide.wait = strategyNow.wait = reply.promise;
    const one = await openAccounts();

    try {
      await one.atList();
      const boxes = (q: string) =>
        [...one.main().querySelectorAll(q)].map((el) => el.getBoundingClientRect().toJSON());
      const waiting = "[data-roles] [data-loading-row], [data-roles] + div [data-loading-row]";
      await expect.poll(() => boxes(waiting)).toHaveLength(4);
      const before = boxes(waiting);

      reply.resolve();
      await expect
        .poll(() => boxes("[data-roles] [data-row], [data-strategy] summary"))
        .toEqual(before);
      expect(boxes(waiting)).toHaveLength(0);
    } finally {
      reply.resolve();
      roleSide.book = null;
      delete roleSide.wait;
      delete strategyNow.wait;
      await one.close();
    }
  },
);
