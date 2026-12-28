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
import { expect, test, vi } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { RolePromptsScreen } from "@/paseo/role-prompts";
import { shell } from "@/shell";

import "@/style.css";

import { fakeLink, joined, rolePromptsNow } from "./paseo-side";

async function makeLive() {
  const fake = fakeLink([], false, {
    call: async (method) =>
      method === "listHosts"
        ? { self: { serverId: "self", label: "Local" }, hosts: [] }
        : { entries: [], providers: [] },
  });
  return joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [shell({ store: localStorage })],
  });
}

type Live = Awaited<ReturnType<typeof makeLive>>;

async function mount(live: Live) {
  const router = createRouter({
    routeTree: createRootRoute({ component: RolePromptsScreen }),
    history: createMemoryHistory({ initialEntries: ["/settings/role-prompts"] }),
  });
  const host = document.createElement("main");
  host.className = "flex h-dvh flex-col";
  document.body.append(host);
  const view = createRoot(host);

  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );

  let closed = false;
  return {
    host,
    close: async () => {
      if (closed) return;
      closed = true;
      await act(async () => view.unmount());
      host.remove();
    },
  };
}

async function open() {
  const live = await makeLive();
  const page = await mount(live);
  return {
    host: page.host,
    close: async () => {
      await page.close();
      await live.close();
    },
  };
}

function el<T extends Element>(host: HTMLElement, selector: string): T {
  const found = host.querySelector<T>(selector);
  if (!found) throw new Error("Missing " + selector);
  return found;
}

function roleSections(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("[data-role-prompt]")];
}

const command = "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f";
const long = "A long line " + "x".repeat(300) + " and an end.";

const roles = [
  { role: "reviewer", given: "first-message", text: "Reviewer prompt." },
  { role: "doer", given: "first-message", text: "Doer prompt." },
  { role: "manager", given: "system", text: "Manager prompt.\nLine two.\n\n" + long },
  { role: "lead", given: "system", text: "Lead prompt." },
] as const;

const managerText = roles.find((one) => one.role === "manager")?.text ?? "";

test("the page lists the four roles in order with their given and short command", async () => {
  await browser.viewport(390, 844);
  rolePromptsNow.answer = { kind: "read", command, roles };
  rolePromptsNow.calls = 0;
  rolePromptsNow.wait = undefined;
  const { host, close } = await open();

  try {
    await expect.poll(() => host.querySelectorAll("[data-role-prompt]").length).toBe(4);

    const sections = roleSections(host);
    expect(sections.map((one) => one.getAttribute("data-role-prompt"))).toEqual([
      "manager",
      "lead",
      "doer",
      "reviewer",
    ]);
    expect(sections.map((one) => one.querySelector("h2")?.textContent?.trim())).toEqual([
      "Project manager",
      "Lead",
      "Doer",
      "Reviewer",
    ]);

    expect(sections[0]?.textContent).toContain("System prompt");
    expect(sections[2]?.textContent).toContain("First message");
    expect(el(host, "[data-role-command]").textContent).toBe(command.slice(0, 8));

    expect(host.textContent).toContain("new chat gets now");
    expect(host.textContent).toContain("keeps the text of its start");
    expect(host.querySelectorAll("[data-role-text]").length).toBe(0);
  } finally {
    await close();
  }
});

test("one press opens the exact text, closes it, copies it all and wraps at 390", async () => {
  await browser.viewport(390, 844);
  rolePromptsNow.answer = { kind: "read", command, roles };
  rolePromptsNow.calls = 0;
  rolePromptsNow.wait = undefined;
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const { host, close } = await open();

  try {
    await expect.poll(() => host.querySelectorAll("[data-role-prompt]").length).toBe(4);
    const toggle = el<HTMLButtonElement>(host, "[data-role-prompt='manager'] button[aria-expanded]");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(toggle);
    await expect.poll(() => host.querySelectorAll("[data-role-text]").length).toBe(1);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const text = el(host, "[data-role-prompt='manager'] [data-role-text]");
    expect(text.textContent).toBe(managerText);

    await userEvent.click(toggle);
    expect(host.querySelectorAll("[data-role-text]").length).toBe(0);

    const copy = el<HTMLButtonElement>(host, "[data-role-prompt='manager'] [data-copy]");
    await userEvent.click(copy);
    expect(write).toHaveBeenCalledWith(managerText);

    await userEvent.click(toggle);
    await expect.poll(() => host.querySelector("[data-role-text]")).not.toBeNull();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    );
    const pre = el<HTMLElement>(host, "[data-role-text]");
    expect(pre.scrollWidth).toBeLessThanOrEqual(pre.clientWidth);
  } finally {
    write.mockRestore();
    await close();
  }
});

test("the page shows loading and the old command line", async () => {
  await browser.viewport(390, 844);
  let release: () => void = () => undefined;
  rolePromptsNow.wait = new Promise<void>((done) => {
    release = done;
  });
  rolePromptsNow.answer = { kind: "old" };
  rolePromptsNow.calls = 0;
  const { host, close } = await open();

  try {
    await expect.poll(() => host.querySelector("[data-loading]")).not.toBeNull();
    expect(host.textContent).toContain("Loading role prompts");

    release();
    await expect.poll(() => host.querySelector("[data-role-old]")).not.toBeNull();
    expect(el(host, "[data-role-old]").textContent).toBe(
      "This version of the mission command cannot show the prompts yet.",
    );
    expect(host.textContent).not.toContain("Try again");
  } finally {
    await close();
  }
});

test("a plain failure shows Try again and the second read shows the roles", async () => {
  await browser.viewport(390, 844);
  rolePromptsNow.wait = undefined;
  rolePromptsNow.answer = { kind: "failed" };
  rolePromptsNow.calls = 0;
  const { host, close } = await open();

  try {
    await expect.poll(() => host.querySelector("[data-role-failed]")).not.toBeNull();
    expect(el(host, "[data-role-failed]").textContent).toContain(
      "Could not read the role prompts.",
    );
    expect(host.textContent).not.toContain("/");

    rolePromptsNow.answer = { kind: "read", command, roles };
    const retry = [...host.querySelectorAll("button")].find(
      (one) => one.textContent === "Try again",
    );
    if (!retry) throw new Error("Missing Try again");
    await userEvent.click(retry);
    await expect.poll(() => host.querySelectorAll("[data-role-prompt]").length).toBe(4);
    expect(rolePromptsNow.calls).toBe(2);
  } finally {
    await close();
  }
});

test("two mounts share the read on its way and the late answer lands on the second", async () => {
  await browser.viewport(390, 844);

  let release: () => void = () => undefined;
  let call = 0;
  rolePromptsNow.wait = undefined;
  rolePromptsNow.answer = { kind: "failed" };
  rolePromptsNow.calls = 0;
  rolePromptsNow.next = async () => {
    call += 1;
    if (call === 1) {
      await new Promise<void>((done) => {
        release = done;
      });

      return { kind: "read", command, roles };
    }

    return { kind: "failed" };
  };

  const live = await makeLive();
  const first = await mount(live);

  try {
    await expect.poll(() => rolePromptsNow.calls).toBe(1);
    expect(first.host.querySelector("[data-loading]")).not.toBeNull();
    await first.close();

    const second = await mount(live);
    try {
      await expect.poll(() => rolePromptsNow.calls).toBe(1);
      expect(second.host.querySelector("[data-loading]")).not.toBeNull();
      release();

      await expect.poll(() => second.host.querySelectorAll("[data-role-prompt]").length).toBe(4);
      expect(rolePromptsNow.calls).toBe(1);
    } finally {
      await second.close();
    }
  } finally {
    release();
    rolePromptsNow.next = undefined;
    await first.close();
    await live.close();
  }
});

test("Try again starts a new read only when none runs", async () => {
  await browser.viewport(390, 844);

  let release: () => void = () => undefined;
  let call = 0;
  rolePromptsNow.wait = undefined;
  rolePromptsNow.answer = { kind: "failed" };
  rolePromptsNow.calls = 0;
  rolePromptsNow.next = async () => {
    call += 1;
    if (call === 1) return { kind: "failed" };
    if (call === 2) {
      await new Promise<void>((done) => {
        release = done;
      });

      return { kind: "read", command, roles };
    }

    return { kind: "failed" };
  };

  const { host, close } = await open();

  try {
    await expect.poll(() => host.querySelector("[data-role-failed]")).not.toBeNull();
    const retry = [...host.querySelectorAll("button")].find(
      (one) => one.textContent === "Try again",
    );
    if (!retry) throw new Error("Missing Try again");
    await act(async () => {
      retry.click();
      retry.click();
    });

    await expect.poll(() => rolePromptsNow.calls).toBe(2);
    expect(host.querySelector("[data-loading]")).not.toBeNull();
    release();

    await expect.poll(() => host.querySelectorAll("[data-role-prompt]").length).toBe(4);
    expect(rolePromptsNow.calls).toBe(2);
  } finally {
    await close();
    rolePromptsNow.next = undefined;
  }
});
