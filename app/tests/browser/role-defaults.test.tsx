import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { RoleBook, RoleRow } from "@/paseo/roles-contract";

import { fakeBook, openAccounts, sizes } from "./accounts-place";
import { roleSide } from "./paseo-side";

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

    expect(region.element().textContent).toContain("Set by environment");
    expect(region.element().textContent).toContain("From mission lead");
    expect(region.element().querySelector("select")).toBeNull();
    expect(region.element().textContent).not.toContain("Save");
  } finally {
    roleSide.book = null;
    await one.close();
  }
});
