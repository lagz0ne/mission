import { expect, test } from "vite-plus/test";

test("a mission opens without the three newer browser methods", async () => {
  const { any } = AbortSignal;
  const { withResolvers } = Promise;
  const { groupBy } = Map;
  try {
    Reflect.deleteProperty(AbortSignal, "any");
    Reflect.deleteProperty(Promise, "withResolvers");
    Reflect.deleteProperty(Map, "groupBy");
    await import("@/old-browsers");

    const { leg, mission, openMission } = await import("./mission-screen");
    const page = await openMission("/m/mission/app", {
      missions: [mission("app", [leg("logo", "ask", "Which logo?")])],
      leads: { app: "idle" },
    });
    try {
      await expect
        .poll(() => page.element.querySelector('[data-chat-pane] [data-ask="logo"]'))
        .not.toBeNull();
    } finally {
      await page.close();
    }

    const first = new AbortController();
    const second = new AbortController();
    const both = AbortSignal.any([first.signal, second.signal]);
    second.abort("offline");
    first.abort("later");
    expect(both.reason).toBe("offline");
    expect(AbortSignal.any([first.signal, second.signal]).reason).toBe("later");
    expect(AbortSignal.any([]).aborted).toBe(false);

    const ok = Promise.withResolvers<number>();
    ok.resolve(42);
    expect(await ok.promise).toBe(42);
    const failed = Promise.withResolvers<void>();
    failed.reject(new Error("lost"));
    await expect(failed.promise).rejects.toThrow("lost");

    const key = {};
    const grouped = Map.groupBy(new Set(["a", "b", "c"]), (_, i) => (i % 2 ? null : key));
    expect([...grouped]).toEqual([
      [key, ["a", "c"]],
      [null, ["b"]],
    ]);
  } finally {
    AbortSignal.any = any;
    Promise.withResolvers = withResolvers;
    Map.groupBy = groupBy;
  }
});
