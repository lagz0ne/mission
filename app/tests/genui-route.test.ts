import { exits } from "@tinkered/cli/test";
import { operation } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { daemon } from "@/paseo/daemon";
import { homes } from "@/paseo/homes";

import { fakeLink, joined } from "./browser/paseo-side";

const client = operation({
  label: "test.genui.client",
  depends: { daemon },
  run: async ({ daemon }) => daemon,
});

test("GenUI reads follow the current agent route and never retry a lost read at home", async () => {
  const calls: unknown[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args, server) => {
      if (method !== "invokePluginRpc") return null;
      calls.push({ server, args });
      if (server === "offline") throw new Error("host lost");
      return server ?? "home";
    },
  });

  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });
  const api = await live.run(client);
  const read = { agentId: "lead", path: "report.json" };

  try {
    live.controller(homes).set({ lead: "first" });
    expect(await api.invoke("genui", "genui.load_data", read)).toBe("first");
    expect(calls[0]).toEqual({ server: "first", args: ["genui", "genui.load_data", read] });

    live.controller(homes).set({ lead: "second" });
    const patches = { agentId: "lead", paths: ["src/main.ts"], target: null };
    expect(await api.invoke("genui", "genui.project_patches", patches)).toBe("second");
    const cards = [
      "genui.project_commits",
      "genui.project_pull_request",
      "genui.project_threads",
      "genui.project_environments",
      "genui.project_environment",
      "genui.load_audio",
    ];
    for (const name of cards) {
      expect(await api.invoke("genui", name, read), name).toBe("second");
    }

    expect(await api.invoke("other", "genui.load_data", read)).toBe("home");
    expect(await api.invoke("genui", "genui.gallery_list", {})).toBe("home");

    const local = { ...read, agentId: "constructor" };
    expect(await api.invoke("genui", "genui.load_data", local)).toBe("home");
    live.controller(homes).set({ lead: "offline" });
    await expect(api.invoke("genui", "genui.load_data", read)).rejects.toThrow("host lost");
    await expect(api.invoke("genui", "genui.project_commits", read)).rejects.toThrow("host lost");
    expect(calls).toHaveLength(7 + cards.length);
  } finally {
    await live.close();
  }
});
