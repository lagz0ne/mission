import { offlineSocket } from "@repo/app/cmds/offline-socket";
import { ws } from "@tinkered/bun/client";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test, vi } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";
import { changes, readChanges } from "@/paseo/changes";
import { commitLists, readCommits } from "@/paseo/commits";
import { hostViews, readHost } from "@/paseo/hosts";
import { findSessions, loadArchived, sessions, shelf } from "@/paseo/resume";
import { loadProviders, unprovided } from "@/paseo/start-agent";
import { openSubagent, subagentViews } from "@/paseo/subagents";

// Reads with the link gone (as terms-offline.test.tsx): the page's socket fails each call unsent ("link"). Each one
// ends as a failed state that says why; none says Reading… for good.

const failed = { state: "failed", error: "Paseo is out of reach" };

test("offline: a read ends as failed, with why, and never stays reading", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      offlineSocket({ link: { events: new EventTarget() } }),
      ws.client({ url: "ws://localhost/rpc" }),
      bridge.live({ read: ws.client }),
      bridge.api({ remote: ws.client }),
    ],
  }).ready;

  try {
    const said = { kind: "failed", error: "Paseo is out of reach" };
    expect(await tab.run(loadArchived, { input: { search: "" } })).toEqual(said);
    expect(tab.resolve(shelf)).toMatchObject(failed);

    expect(await tab.run(findSessions, { input: { cwd: "", query: "" } })).toEqual(said);
    expect(tab.resolve(sessions)).toMatchObject(failed);

    expect(await tab.run(readCommits, { input: { dir: "/w" } })).toEqual(said);
    expect(tab.resolve(commitLists)).toMatchObject([failed]);

    expect(await tab.run(readChanges, { input: { dir: "/w", mode: "base" } })).toEqual(said);
    expect(tab.resolve(changes)).toMatchObject([failed]);

    expect(await tab.run(readHost, { input: { server: "s1" } })).toEqual(said);
    expect(tab.resolve(hostViews).s1).toMatchObject(failed);

    expect(await tab.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual(said);
    expect(tab.resolve(subagentViews)).toMatchObject([failed]);

    expect(await tab.run(loadProviders)).toEqual(said);
    expect(tab.resolve(unprovided)).toBe("Paseo is out of reach");
  } finally {
    online.mockRestore();
    await tab.close();
  }
});
