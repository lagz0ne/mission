import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { CommitsList } from "@/paseo/commits-list";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// A workspace's Commits under its line in the brief: folded, nothing is read; open, the newest commits, one not pushed
// says so; a commit opens its files, a file its diff in that commit. A read that fails says why where it was asked.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const commit = (sha: string, subject: string, pushed: boolean, files: object[]) => ({
  sha: `${sha}0000000`,
  shortSha: sha,
  subject,
  authorName: "Ada",
  authorDate: "2026-12-14T10:00:00Z",
  isOnRemote: pushed,
  isOnBase: false,
  files,
});

const listed = {
  baseRef: "main",
  commits: [
    commit("b2", "files: the folder list", false, [
      { path: "src/files.ts", additions: 3, deletions: 1, status: "M" },
      { path: "src/odd.ts", additions: 1, deletions: 0, status: "A" },
      { path: "src/gone.ts", additions: 0, deletions: 2, status: "D" },
      { path: "logo.png", additions: 0, deletions: 0, status: "A" },
    ]),
    commit("a1", "start", true, []),
  ],
};

const diffOf = (path: string) => ({
  file: {
    path,
    isNew: false,
    isDeleted: false,
    additions: 1,
    deletions: 1,
    status: "ok",
    hunks: [{ lines: [{ type: "remove", content: "old" }, { type: "add", content: "new" }] }],
  },
});

const setUp = async (answers: Record<string, (args: readonly unknown[]) => unknown>) => {
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      // the workspace whose commits these are, as the daemon lists it
      if (method === "fetchWorkspaces") return { entries: [{ workspaceDirectory: "/srv/site" }] };
      asked.push(`${method} ${JSON.stringify(args)}`);
      const answer = answers[method];
      if (!answer) throw new Error(`no ${method} in this test`);

      return answer(args);
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const element = document.createElement("div");
  document.body.append(element);
  const view = createRoot(element);
  await act(async () =>
    view.render(
      <ScopeProvider scope={live}>
        <CommitsList dir="/srv/site" />
      </ScopeProvider>,
    ),
  );

  return {
    asked,
    element,
    close: async () => {
      await act(async () => view.unmount());
      element.remove();
      await live.close();
    },
  };
};

const press = (element: HTMLElement, selector: string) =>
  userEvent.click(element.querySelector(selector) ?? element);

test("a workspace's commits: folded nothing is read; open, each commit; its files; a file's diff in it", async () => {
  const { asked, element, close } = await setUp({
    listCheckoutCommits: () => listed,
    getCommitFileDiff: ([, , path]) => {
      if (path === "src/gone.ts") throw new Error("Paseo is down");
      if (path === "src/odd.ts") return { file: "none" };
      if (path === "logo.png") return { file: null };

      return diffOf(String(path));
    },
  });
  expect(asked).toEqual([]);

  await press(element, "summary");
  await expect.poll(() => element.querySelectorAll("[data-commit]").length).toBe(2);
  expect(asked).toEqual(['listCheckoutCommits ["/srv/site"]']);
  expect(element.querySelector("[data-commit='b2']")?.textContent).toContain("files: the folder listnot pushed");
  expect(element.querySelector("[data-commit='a1']")?.textContent).not.toContain("not pushed");

  // a commit opens its files; a file its diff in that commit
  await press(element, "[data-commit='b2'] button");
  await expect.poll(() => element.querySelectorAll("[data-commit-file]").length).toBe(4);
  await press(element, "[data-commit-file='src/files.ts'] button");
  await expect
    .poll(() => [...element.querySelectorAll("[data-line]")].map((one) => one.textContent))
    .toEqual(["-old", "+new"]);
  expect(asked).toContain('getCommitFileDiff ["/srv/site","b20000000","src/files.ts"]');

  // no lines, an answer that does not read, a read that fails
  await press(element, "[data-commit-file='logo.png'] button");
  await expect.poll(() => element.querySelector("[data-commit-file='logo.png']")?.textContent).toContain("No lines to show.");
  await press(element, "[data-commit-file='src/odd.ts'] button");
  await expect
    .poll(() => element.querySelector("[data-commit-file='src/odd.ts'] [role=alert]")?.textContent)
    .toBe("Not read: Paseo's answer did not read");
  await press(element, "[data-commit-file='src/gone.ts'] button");
  await expect
    .poll(() => element.querySelector("[data-commit-file='src/gone.ts'] [role=alert]")?.textContent)
    .toContain("Paseo is down");

  // a tap closes what it opened; folded, the list goes
  await press(element, "[data-commit-file='src/files.ts'] button");
  await expect.poll(() => element.querySelectorAll("[data-line]").length).toBe(0);
  await press(element, "[data-commit='b2'] button");
  await expect.poll(() => element.querySelectorAll("[data-commit-file]").length).toBe(0);
  await press(element, "summary");
  await expect.poll(() => element.querySelectorAll("[data-commit]").length).toBe(0);

  await close();
});

test("commits not read say why", async () => {
  const down = await setUp({});
  await press(down.element, "summary");
  await expect.poll(() => down.element.querySelector("[role=alert]")?.textContent).toContain("Not read: ");
  await down.close();

  const odd = await setUp({ listCheckoutCommits: () => ({ commits: "none" }) });
  await press(odd.element, "summary");
  await expect
    .poll(() => odd.element.querySelector("[role=alert]")?.textContent)
    .toBe("Not read: Paseo's answer did not read");
  await odd.close();

  const none = await setUp({ listCheckoutCommits: () => ({ baseRef: null, commits: [] }) });
  await press(none.element, "summary");
  await expect.poll(() => none.element.textContent).toContain("No commits.");
  await none.close();
});
