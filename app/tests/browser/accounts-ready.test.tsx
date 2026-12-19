import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { profileList, readProfiles } from "@/paseo/profiles";

import { fakeLink, joined } from "./paseo-side";

async function setup(waitFor: "hosts" | "home") {
  const slow = Promise.withResolvers<void>();
  let reads = 0;
  let hosts = 0;
  const answer: Record<string, unknown> = {
    getDaemonConfig: { config: {} },
    listProviderUsage: { providers: [] },
  };

  const fake = fakeLink([], false, {
    call: async (method) => {
      if (method === "getProvidersSnapshot") {
        const version = ++reads;
        if (version === 1 && waitFor === "home") await slow.promise;
        return { entries: [{ provider: "example", label: "Version " + version, status: "ready" }] };
      }
      if (method === "listHosts") {
        if (++hosts === 1 && waitFor === "hosts") await slow.promise;
        return {
          hosts: [{ serverId: "other", label: "linked " + hosts, enabled: true, status: "online" }],
        };
      }
      return answer[method] ?? null;
    },
  });

  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  return {
    prepare: () => live.run(readProfiles, { input: { automatic: true } }),
    force: () => live.run(readProfiles, { input: {} }),
    list: () => live.resolve(profileList),
    counts: () => [reads, hosts],
    finish: () => slow.resolve(),
    close: async () => {
      slow.resolve();
      await live.close();
    },
  };
}

test("Accounts shows local profiles while a linked server waits, sharing warmup with navigation", async () => {
  const view = await setup("hosts");
  try {
    const warm = view.prepare();
    const open = view.prepare();
    await expect.poll(() => view.list().profiles[0]?.label).toBe("Version 1");
    expect(view.list().state).toBe("loading");
    expect(view.counts()).toEqual([1, 1]);

    view.finish();
    await Promise.all([warm, open]);
    await view.prepare();
    expect(view.list().hosts[0]?.name).toBe("linked 1");
    expect(view.counts()).toEqual([1, 1]);

    await view.force();
    expect(view.counts()).toEqual([2, 2]);
    expect(view.list().state).toBe("done");
  } finally {
    await view.close();
  }
});

test("a post-login refresh supersedes a slow warmup without losing the linked accounts", async () => {
  const view = await setup("home");
  try {
    const warm = view.prepare();
    await expect.poll(() => view.list().hosts[0]?.name).toBe("linked 1");
    await view.force();
    view.finish();
    await warm;

    expect(view.list().profiles[0]?.label).toBe("Version 2");
    expect(view.list().hosts[0]?.name).toBe("linked 2");
    expect(view.list().state).toBe("done");
  } finally {
    await view.close();
  }
});
