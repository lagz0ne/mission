import { expect, test } from "bun:test";
import { serveLead } from "../server/link-home.ts";
import { loadConfig } from "../server/core/config.ts";
import { missionLink, type Call } from "../server/mission-link.ts";

function setup() {
  const link = missionLink(1000);
  const calls: Call[] = [];
  const stop = new AbortController();
  link.attach("a", async call => { calls.push(call); }, stop.signal);
  return { link, calls, stop };
}
const result = { text: "ok", isError: false };
test("out of order, duplicate and foreign replies", async () => {
  const { link, calls } = setup();
  const one = link.call("a", "mission_log", {});
  const two = link.call("a", "mission_road", {});
  expect(link.reply("b", calls[0].id, result)).toBe(false);
  expect(link.reply("a", calls[1].id, result)).toBe(true);
  expect(link.reply("a", calls[1].id, result)).toBe(false);
  expect(await two).toEqual(result);
  link.reply("a", calls[0].id, { text: "failed", isError: true });
  expect((await one).isError).toBe(true);
});
test("disconnect ends the call and a late reply cannot complete a new call", async () => {
  const { link, calls, stop } = setup();
  const first = link.call("a", "mission_log", {});
  expect(() => link.attach("a", async () => {}, new AbortController().signal)).toThrow();
  stop.abort();
  expect((await first).isError).toBe(true);
  expect((await link.call("a", "mission_log", {})).isError).toBe(true);
  link.attach("a", async call => { calls.push(call); }, new AbortController().signal);
  const next = link.call("a", "mission_log", {});
  expect(link.reply("a", calls[0].id, result)).toBe(false);
  link.reply("a", calls[1].id, result);
  expect(await next).toEqual(result);
});
test("a lost push and a timeout report unknown results without retrying", async () => {
  const link = missionLink(20);
  let count = 0;
  link.attach("a", async () => { if (++count === 1) throw new Error("lost"); }, new AbortController().signal);
  for (let i = 0; i < 2; ++i) expect((await link.call("a", "mission_log", {})).text).toContain("unknown");
  expect(count).toBe(2);
});
test("only the original agent's live call can run its check, once", async () => {
  const { link, calls } = setup();
  let runs = 0;
  const pending = link.call("a", "mission_open", {}, async seconds => ({ rc: 1, out: seconds + " " + ++runs }));
  const request = { agent: "a", id: calls[0].id, seconds: "5" };
  await expect(link.run({ ...request, agent: "b" })).rejects.toThrow("no pending check");
  expect(await link.run(request)).toEqual({ rc: 1, out: "5 1" });
  // the same request again (home's route was cut) gets the one run; another request does not run it
  expect(await link.run(request)).toEqual({ rc: 1, out: "5 1" });
  await expect(link.run({ ...request, seconds: "6" })).rejects.toThrow("no pending check");
  expect(runs).toBe(1);
  link.reply("a", request.id, result);
  expect(await pending).toEqual(result);
});
test("home rejects another mission and tools outside the link", async () => {
  let update!: (m: unknown) => void;
  const replies: any[] = [];
  const errors: unknown[] = [];
  const close = await serveLead({
    observePluginRpc() {
      return {
        ready: Promise.resolve(), release: async () => {},
        subscribe(observer) { update = observer.update; return () => {}; },
      };
    },
    async invokePluginRpc(_, method, input) { replies.push({ method, input }); return true; },
  }, {
    plugin: "mission", agent: "lead", mission: "ops/probe", cfg: loadConfig({}, "/dev/null/no-config"),
    paseo: async () => { throw new Error("unexpected daemon call"); },
  }, e => errors.push(e));
  for (const [tool, mission] of [["mission_log", "ops/other"], ["mission_retire", "ops/probe"]]) {
    update({ type: "plugin.rpc.event", payload: { event: { id: tool, tool, input: { mission, stream: "-", text: "note" } } } });
  }
  await Bun.sleep(0);
  await close();
  expect(errors).toEqual([]);
  expect(replies).toHaveLength(2);
  for (const { method, input } of replies) {
    expect(method).toBe("mission.reply");
    expect(input.agent).toBe("lead");
    expect(input.result.isError).toBe(true);
    expect(input.result.text).toContain("outside this link");
  }
});
