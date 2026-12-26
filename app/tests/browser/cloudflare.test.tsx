import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { CloudBook } from "@/paseo/cloudflare-contract";

import { fakeBook, openAccounts } from "./accounts-place";
import { cloudSide } from "./paseo-side";

import "@/style.css";

const north = { name: "North", id: "a".repeat(32), domains: ["north.example"] };
const south = { name: "South", id: "b".repeat(32), domains: ["south.example"] };

function fakeCloud() {
  const active = {
    name: "Publishing",
    id: crypto.randomUUID(),
    accounts: [north, south],
    owned: false,
    accountId: "",
    works: true,
    checked: Date.now() - 240000,
    issue: "",
  };
  const old = {
    ...active,
    name: "Store",
    id: crypto.randomUUID(),
    works: false,
    checked: Date.now() - 3600000,
    accounts: [{ ...north, domains: ["shop.example"] }],
  };

  const book: CloudBook = {
    keys: [active, old],
    error: "",
    projects: { mission: { keyId: active.id, accountId: north.id } },
  };
  const actions: string[] = [];
  cloudSide.answer = (ask) => {
    actions.push(ask.action);
    if (ask.action === "save") {
      return { ...book, error: ask.id ? "New key needed" : "Already saved as Publishing." };
    }
    if (ask.action === "remove") return { ...book, keys: [old], projects: {} };
    if (ask.action === "pick") book.projects = ask.pick ? { [ask.project]: ask.pick } : {};
    return book;
  };
  return { book, actions, active };
}

async function shot(name: string, width: number) {
  await document.fonts.ready;
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  if (import.meta.env.VITE_SHOT) {
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations === 1)
        .map((a) => a.finished.catch(() => undefined)),
    );
    await page.screenshot({ path: "../../.shots/cloud-" + name + "-" + width + ".png" });
  }
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

async function paste(width: number) {
  await button("Add an account for Cloudflare").click();
  await page.getByLabelText("Name", { exact: true }).fill("Publishing");
  const token = page.getByLabelText("API token", { exact: true });
  await token.fill("invented-" + crypto.randomUUID());
  await shot("add", width);

  await button("Check and save").click();
  await expect.element(token).toHaveValue("");
  await expect.element(page.getByText("Already saved as Publishing.")).toBeVisible();
  await button("Close").click();
}

async function choose(width: number) {
  await button("Cloudflare for mission").click();
  await expect.element(page.getByText(/everything it may do at Cloudflare/)).toBeVisible();
  expect(page.getByRole("dialog").element().textContent).toContain(
    "mission cloudflare run -- cf tunnels list",
  );
  await expect.element(page.getByRole("radio", { name: /Store/ })).toBeDisabled();
  await shot("project", width);

  await page.getByText(/Publishing · South/).click();
  await button("Save").click();
}

for (const width of [390, 1400]) {
  test(
    "Cloudflare on Accounts, a named key and an explicit account for the project at " + width,
    async () => {
      await page.viewport(width, width === 390 ? 844 : 900);
      const { book, actions, active } = fakeCloud();
      const one = await openAccounts({ book: { ...fakeBook(), logins: [] } });
      try {
        await one.atList();
        await expect.poll(() => one.main().textContent).toContain("Cloudflare");
        expect(one.main().textContent).toContain("north.example +1");
        expect(one.main().textContent).toContain("New key needed");
        await shot("list", width);

        await paste(width);
        expect(actions.filter((a) => a === "save")).toHaveLength(1);
        await choose(width);
        await expect.poll(() => book.projects.mission?.accountId).toBe(south.id);
        expect(book.projects.mission?.keyId).toBe(active.id);

        await page.getByRole("link", { name: /Publishing/ }).click();
        await expect.poll(() => one.main().textContent).toContain("Used by");
        expect(one.main().textContent).toContain("South · south.example");
        await shot("account", width);
        await button("Check again").click();
        await expect.poll(() => actions).toContain("check");

        await button("Replace key").click();
        const token = page.getByLabelText("API token", { exact: true });
        await expect.element(token).toHaveValue("");

        await token.fill("invented-" + crypto.randomUUID());
        await button("Check and save").click();
        await expect.element(token).toHaveValue("");
        await expect.element(page.getByText("New key needed", { exact: true })).toBeVisible();
        await button("Close").click();

        await button("Remove").click();
        expect(actions).not.toContain("remove");
        expect(page.getByRole("dialog").element().textContent).toContain("mission");
        await button("Remove key").click();
        await expect.poll(() => actions).toContain("remove");
        await one.atList();
      } finally {
        delete cloudSide.answer;
        await one.close();
      }
    },
  );
}

test("a successful paste goes once to the save call and never into browser storage", async () => {
  const secret = "invented-" + crypto.randomUUID();
  const { book, active } = fakeCloud();
  const sent: boolean[] = [];
  book.keys = [];
  book.projects = {};
  cloudSide.answer = (ask) => {
    if (ask.action === "save") {
      sent.push(ask.token === secret && ask.accountId === north.id && ask.owned);
      book.keys = [active];
    }
    return book;
  };

  const one = await openAccounts();
  try {
    await one.atList();
    await button("Add an account for Cloudflare").click();
    await page.getByLabelText("Name", { exact: true }).fill(active.name);
    await page.getByLabelText("API token", { exact: true }).fill(secret);
    await page.getByRole("checkbox", { name: /account-owned/ }).click();

    await page.getByLabelText(/Account ID/).fill(north.id);
    await button("Check and save").click();
    await expect.poll(() => one.main().textContent).toContain("Publishing");
    expect(sent).toEqual([true]);
    expect(
      JSON.stringify([localStorage, sessionStorage, document.body.innerHTML]).includes(secret),
    ).toBe(false);
  } finally {
    delete cloudSide.answer;
    await one.close();
  }
});

test("after replacement the page names the project that lost its account and keeps the other", async () => {
  const { book, active } = fakeCloud();
  const remaining = { ...active, accounts: [north], lostProjects: ["shop"] };
  const saved = { ...book, keys: [remaining] };
  const before = {
    ...book,
    projects: { ...book.projects, shop: { keyId: active.id, accountId: south.id } },
  };
  cloudSide.answer = (ask) => (ask.action === "save" ? saved : before);

  const one = await openAccounts();
  try {
    await one.atAccount("cloudflare:" + active.id, active.name);
    await button("Replace key").click();
    await page.getByLabelText("API token", { exact: true }).fill("invented-" + crypto.randomUUID());
    await button("Check and save").click();

    const notice = () => one.main().querySelector("[role=status]")?.textContent;
    await expect.poll(notice).toBe("Key replaced. Account choice cleared for shop.");
    expect(notice()).not.toContain("mission");
    expect(one.main().textContent).toContain("missionNorth");
    expect(one.main().querySelector('[aria-label="Cloudflare for shop"]')).toBeNull();
  } finally {
    delete cloudSide.answer;
    await one.close();
  }
});

test.each(["denied", "short"])(
  "a saved choice stays visible until its account returns (%s)",
  async (list) => {
    const { book, active, actions } = fakeCloud();
    const partial = {
      ...active,
      accounts: list === "denied" ? [] : [south],
      issue: "Couldn’t list all domains",
    };
    cloudSide.answer = (ask) => {
      actions.push(ask.action);
      return { ...book, keys: [ask.action === "check" ? active : partial] };
    };
    const one = await openAccounts({ book: { ...fakeBook(), logins: [] } });
    try {
      await one.atList();
      const project = button("Cloudflare for mission");
      const text = () => project.element().textContent;
      await expect.poll(text).toMatch(/Publishing · Not available for now/);
      await project.click();
      const saved = page.getByRole("radio", { name: /Publishing.*Not available for now/ });
      await expect.element(saved).toBeDisabled();
      await expect.element(saved).toBeChecked();
      await expect.element(page.getByRole("radio", { name: /None/ })).not.toBeChecked();
      await button("Close").click();
      await page.getByRole("link", { name: /Publishing/ }).click();
      await expect.poll(text).toMatch(/mission.*Not available for now/);
      expect(actions).not.toContain("pick");

      await button("Check again").click();
      await expect.poll(text).toMatch(/mission.*North · north[.]example/);
    } finally {
      delete cloudSide.answer;
      await one.close();
    }
  },
);

test("an ended key cannot be picked even when its last check worked", async () => {
  const { book, active } = fakeCloud();
  book.keys[0] = { ...active, expires: Date.now() - 1 };
  const one = await openAccounts();
  try {
    await one.atList();
    await button("Cloudflare for mission").click();
    const pick = page.getByRole("radio", { name: /Publishing · South/ });
    await expect.element(pick).toBeVisible();

    expect(pick.element().matches(":disabled")).toBe(true);
    expect(pick.element().closest("label")?.textContent).toContain("Ended");
  } finally {
    delete cloudSide.answer;
    await one.close();
  }
});
