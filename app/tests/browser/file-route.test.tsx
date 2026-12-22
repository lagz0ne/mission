import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { routeTree } from "@/routes";

// p-file-hash: a file's own page marks the line its search names (a file link's, Open full's). A line that is no
// whole number above 0 is no line.

test("p-file-hash: the file page takes a line only as a whole number above 0", async () => {
  const scope = createScope({ capsules: [exits({ store: localStorage })] });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { scope },
  });
  const read = (search: Record<string, unknown>) =>
    router.matchRoutes("/workspaces/w1/file", search).at(-1)?.search;

  expect(read({ path: "a.ts", line: 12 })).toEqual({ path: "a.ts", host: "", line: 12 });
  expect(read({ path: "a.ts", line: "12" })).toEqual({ path: "a.ts", host: "", line: 12 });
  for (const line of [-3, 0, 1.5, "-3", "0", "1.5", "007x"]) {
    expect(read({ path: "a.ts", line })).toEqual({ path: "a.ts", host: "" });
  }

  await scope.close();
});

test("b-file-view: the file page takes a way back only to a place in this app", async () => {
  const scope = createScope({ capsules: [exits({ store: localStorage })] });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { scope },
  });
  const read = (search: Record<string, unknown>) =>
    router.matchRoutes("/workspaces/w1/file", search).at(-1)?.search;

  expect(read({ path: "a.ts", back: "/agents/a1?x=1", agent: "a1" })).toEqual({
    path: "a.ts",
    host: "",
    back: "/agents/a1?x=1",
    agent: "a1",
  });
  for (const back of [
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "https://evil.example",
    "agents",
    3,
  ]) {
    expect(read({ path: "a.ts", back, agent: "" })).toEqual({ path: "a.ts", host: "" });
  }

  await scope.close();
});
