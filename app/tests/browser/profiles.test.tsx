import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { fsModule } from "@/paseo/own.server";
import { ProfilesSection } from "@/paseo/profiles-screen";
import { cli, osModule } from "@/paseo/profiles.server";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// Settings > Profiles: each provider with what it is built on, whether it runs, and whether its CLI is signed in.

const listed = {
  entries: [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, source: "builtin" },
    { provider: "work", label: "Claude (work)", status: "ready", enabled: true, source: "custom" },
    {
      provider: "gemini",
      label: "Gemini",
      status: "unavailable",
      enabled: true,
      source: "builtin",
    },
    {
      provider: "opencode",
      label: "OpenCode",
      status: "unavailable",
      enabled: false,
      source: "builtin",
    },
  ],
};

const config = {
  config: {
    providers: {
      claude: { env: { CLAUDE_CODE_OAUTH_TOKEN: "test-token" } },
      work: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/p/work" } },
    },
  },
};

test("Settings lists the profiles as it shows, says how each signs in, and reads them again on a tap", async () => {
  const asked: string[] = [];
  const down = { now: false };
  const fake = fakeLink([], false, {
    call: async (method) => {
      asked.push(method);
      if (down.now) throw new Error("Paseo is down");
      return method === "getProvidersSnapshot" ? listed : config;
    },
  });
  const run = async (
    _name: string,
    _args: readonly string[],
    env: Readonly<Record<string, string>>,
  ) =>
    env.CLAUDE_CODE_OAUTH_TOKEN
      ? { code: 0, out: '{"loggedIn":true,"authMethod":"oauth_token"}' }
      : { code: 1, out: '{"loggedIn":false}' };
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [preset(cli, async () => ({ run, exec: run, where: async (name: string) => name }))],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ProfilesSection />
      </ScopeProvider>,
    ),
  );

  const row = (id: string) => host.querySelector(`[data-profile='${id}']`)?.textContent;
  await expect.poll(() => row("claude")).toBe("Claudesigned in · oauth_token");
  expect(row("work")).toBe("Claude (work)on claudesigned out");
  expect(row("gemini")).toBe("Geminiunavailable—");
  expect(row("opencode")).toBe("OpenCodeoff—");

  // a tap reads them again; a daemon that does not answer says why, and what was read stays
  down.now = true;
  const button = host.querySelector("[aria-label='Read the profiles again']");
  if (!(button instanceof HTMLButtonElement)) throw new Error("no read again");
  await act(async () => button.click());
  await expect
    .poll(() => host.querySelector("[role=alert]")?.textContent)
    .toBe("Could not read the profiles: Paseo is down");
  expect(row("claude")).toBe("Claudesigned in · oauth_token");
  expect(asked.filter((one) => one === "getProvidersSnapshot")).toHaveLength(2);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a profile added in Settings shows in the list, signed out; a name with no letter says why", async () => {
  const patched: unknown[] = [];
  const made: string[] = [];
  const entries = [
    { provider: "claude", label: "Claude", status: "ready", enabled: true, source: "builtin" },
  ];
  const providers: Record<string, object> = {};
  const down = { now: false };
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      if (down.now) throw new Error("Paseo is down");
      if (method === "patchDaemonConfig") {
        patched.push(args[0]);
        providers["codex-gpt"] = { extends: "codex" };
        entries.push({
          provider: "codex-gpt",
          label: "GPT",
          status: "ready",
          enabled: true,
          source: "custom",
        });
        return {};
      }
      return method === "getProvidersSnapshot" ? { entries } : { config: { providers } };
    },
  });
  const run = async () => ({ code: 1, out: "Not logged in" });
  const disk = {
    readFile: async () => {
      throw new Error("no config");
    },
    mkdir: async (folder: unknown) => {
      made.push(typeof folder === "string" ? folder : "");
      return undefined;
    },
    chmod: async () => undefined,
  };
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
    server: [
      preset(cli, async () => ({ run, exec: run, where: async (name: string) => name })),
      preset(fsModule, async () => disk),
      preset(osModule, async () => ({ platform: () => "linux" as const })),
    ],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ProfilesSection />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.querySelector("[data-profile='claude']")).not.toBeNull();
  const form = host.querySelector("form[aria-label='Add a profile']");
  const name = host.querySelector("[aria-label='Profile name']");
  const base = host.querySelector("[aria-label='Built on']");
  if (!(form instanceof HTMLFormElement) || !(name instanceof HTMLInputElement)) {
    throw new Error("no form");
  }
  if (!(base instanceof HTMLSelectElement)) throw new Error("no base");

  // a name with no letter or digit: not added, and why
  name.value = "!!";
  await act(async () => form.requestSubmit());
  await expect
    .poll(() => host.querySelector("[role=alert]")?.textContent)
    .toBe("A profile's name needs a letter or a digit.");
  expect(patched).toEqual([]);

  name.value = "GPT";
  base.value = "codex";
  await act(async () => form.requestSubmit());
  await expect
    .poll(() => host.querySelector("[data-profile='codex-gpt']")?.textContent)
    .toBe("GPTon codexsigned out");
  const folder = "/.local/share/mission/profiles/codex-gpt";
  expect(made).toEqual([folder]);
  expect(patched).toEqual([
    { providers: { "codex-gpt": { extends: "codex", label: "GPT", env: { CODEX_HOME: folder } } } },
  ]);
  expect(host.querySelector("[role=status]")?.textContent).toBe(
    `Added codex-gpt. It keeps its sign-in in ${folder}.`,
  );
  expect(name.value).toBe("");

  // a daemon that does not answer: not added, and why; the name stays to try again
  down.now = true;
  name.value = "Home";
  await act(async () => form.requestSubmit());
  await expect
    .poll(() => host.querySelector("[role=alert]")?.textContent)
    .toBe("Could not add it: Paseo is down");
  expect(name.value).toBe("Home");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
