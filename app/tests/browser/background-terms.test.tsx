import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";

import { fakeLink, joined } from "./paseo-side";

test("only tagged background helpers disappear from the terminal list on their own host", async () => {
  const helpers = [
    { id: "a", name: "renamed", workspaceId: "shared" },
    { id: "b", name: "bridge", workspaceId: "shared" },
  ];
  const personal = [
    { id: "c", name: "mission broker", workspaceId: "scratch" },
    { id: "d", name: "login", workspaceId: "login" },
    { id: "e", name: "shell", workspaceId: "foreground" },
    { id: "f", name: "unknown", workspaceId: "unreachable" },
    { id: "g", name: "other" },
  ];
  const terminals = [...helpers, ...personal];

  const reads: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, [id], server = "home") => {
      if (method === "listTerminals") return { requestId: "r", terminals };
      if (method !== "fetchWorkspace") throw new Error(method);

      reads.push(`${server}/${String(id)}`);
      if (id === "unreachable") throw new Error("offline");

      const tagged = (server === "far" && id === "shared") || id === "foreground";
      return {
        id,
        background: id !== "foreground",
        metadata: tagged ? { "mission.internal": "broker" } : {},
      };
    },
  });

  const tab = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  const list = (server?: string) =>
    tab.run(bridge.api["daemon.call"], { input: { method: "listTerminals", args: [], server } });

  try {
    expect(await list("far")).toEqual({
      kind: "done",
      value: { requestId: "r", terminals: personal },
    });
    expect(await list()).toEqual({ kind: "done", value: { requestId: "r", terminals } });
    expect(await list("far")).toEqual({
      kind: "done",
      value: { requestId: "r", terminals: personal },
    });
    expect(reads.filter((key) => key === "far/shared")).toHaveLength(1);
  } finally {
    await tab.close();
  }
});
