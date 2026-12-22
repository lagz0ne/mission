// The tab: the view the plugin gives it (the same text as the commands print), the RPC of the plugin, and the panel,
// drawn with a made-up Paseo app around it and the real view behind it.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, useState } from "react";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { startPlugin } from "../server/plugin.ts";
import { expectedKit } from "../server/managed-peer.ts";
import { view } from "../server/view.ts";
import { keepOrder } from "../client/order.ts";
import type { PaseoPort } from "../server/core/port.ts";
import { missionView, type MissionViewInput } from "../shared/contracts.ts";
import { fakePort } from "./fake-paseo.ts";
import { buildWorld, fixtures, NOW, ROOT, STATE, worldConfig } from "./world.ts";

const deps = () => ({ cfg: worldConfig(), now: () => NOW, paseo: async () => fakePort(STATE, NOW) });
const cli = async (argv: string[], d = deps()) => await runCli(argv, { ...d, check: runCheckProcess });
const folder = (p: string) => join(ROOT, "proj", p);
// a project with no ledger folder (gamma) has no mission
const keys = (p: string) => (fixtures().missions[p] ?? []).map((s) => `${p}/${s}`);
/** gives each ledger of a project its own time, the first one the newest */
const order = (p: string, first: string) => [first, ...keys(p).filter((k) => k !== first)].forEach((k, i) => utimesSync(join(ROOT, "ledgers", k + ".jsonl"), NOW / 1000 - i * 60, NOW / 1000 - i * 60));

beforeAll(() => { buildWorld(); });

describe("the view of the tab", () => {
  test("the board and the road are the text of the commands, for the project of the folder", async () => {
    const all = keys("alpha"), newest = all[1];
    order("alpha", newest);
    const got = await view({ cwd: folder("alpha") }, deps());
    expect(got.project).toBe("alpha");
    expect(got.projects).toEqual(Object.keys(worldConfig().projects));
    expect(got.board).toBe((await cli(["board", "alpha"])).stdout);
    expect(got.board).toContain("alpha · board ·");
    expect(got.board).toContain("live leads");
    expect(got.note).toBe("");
    // each mission with a ledger, no reporter, the ledger written last first
    expect([...got.missions].sort()).toEqual([...all].sort());
    expect(got.missions[0]).toBe(newest);
    expect(got.mission).toBe(newest);
    expect(got.road).toBe((await cli(["road", newest])).stdout);
    expect(got.road).toContain(`${newest} · road ·`);
    expect(() => missionView.output.parse(got)).not.toThrow();
  });
  test("a picked mission shows its road; a pick that is no mission of the list shows the first one", async () => {
    const [b0, b1] = keys("beta");
    order("beta", b0);
    const got = await view({ cwd: folder("alpha"), project: "beta", mission: b1 }, deps());
    expect({ project: got.project, mission: got.mission }).toEqual({ project: "beta", mission: b1 });
    expect(got.road).toBe((await cli(["road", b1])).stdout);
    expect(got.board).toBe((await cli(["board", "beta"])).stdout);
    for (const mission of [keys("alpha")[0], "beta/../alpha/" + fixtures().missions.alpha[0], "beta/reporter", "../../etc/passwd", ""])
      expect({ mission, got: (await view({ project: "beta", mission }, deps())).mission }).toEqual({ mission, got: b0 });
  });
  test("a project that the config file does not name is no pick; no project is all projects", async () => {
    expect((await view({ cwd: folder("gamma"), project: "nope" }, deps())).project).toBe("gamma");
    expect((await view({ cwd: folder("gamma"), project: "__proto__" }, deps())).project).toBe("gamma");
    for (const input of [{ cwd: tmpdir() }, {}, { cwd: folder("alpha"), project: "" }]) {
      const got = await view(input, deps());
      expect(got.project).toBeNull();
      expect(got.board).toBe((await cli(["board"])).stdout);
      expect([...got.missions].sort()).toEqual([...keys("alpha"), ...keys("beta"), ...keys("gamma")].sort());
    }
  });
  test("when Paseo gives no leads, the board says so and the road is still there", async () => {
    const down = { ...deps(), paseo: async () => { throw new Error("the daemon is not there"); } }, key = keys("alpha")[0];
    const got = await view({ project: "alpha", mission: key }, down), want = await cli(["board", "alpha"], down);
    expect(got.note).toBe(want.stderr);
    expect(got.note).toContain("Error: the daemon is not there");
    expect(got.board).toBe(want.stdout);
    expect(got.board).toContain("0 live leads");
    expect(got.road).toBe((await cli(["road", key])).stdout);
  });
  test("a Paseo that does not answer costs the wait, not more: the board comes with no leads", async () => {
    const never = new Promise<never>(() => {}), real = fakePort(STATE, NOW), key = keys("alpha")[0];
    const hang: Record<string, unknown> = {};
    for (const k of Object.keys(real)) hang[k] = () => never;
    for (const paseo of [async () => hang as unknown as PaseoPort, () => never as Promise<PaseoPort>]) {
      const t0 = Date.now(), got = await view({ project: "alpha", mission: key }, { ...deps(), paseo, wait: 60 });
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(got.note).toBe("Error: Paseo gave no answer in 0.06 s\n");
      expect(got.board).toContain("0 live leads");
      expect(got.road).toBe((await cli(["road", key])).stdout);
    }
    // a Paseo that answers in time is not changed by the wait
    expect((await view({ project: "alpha" }, { ...deps(), wait: 5000 })).board).toBe((await cli(["board", "alpha"])).stdout);
  });
  test("a project with no ledger has a board and no road; the view writes nothing", async () => {
    const cfg = { ...worldConfig(), projects: { ...worldConfig().projects, empty: folder("alpha") + "-none" } };
    const got = await view({ project: "empty" }, { ...deps(), cfg });
    expect({ missions: got.missions, mission: got.mission, road: got.road }).toEqual({ missions: [], mission: null, road: "" });
    expect(got.board).toContain("empty · board ·");
  });
});

describe("the plugin", () => {
  test("it answers the tab under the name of the contract, with the config as it is now", async () => {
    const rpcs: Record<string, (input: any, ctx: any) => Promise<any>> = {};
    // no daemon of this machine is named here: the board has no leads, it reaches nothing real
    const env = { HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: "off" };
    const stop = startPlugin({ addHook: (() => () => {}) as any, handle: ((c: { name: string }, fn: any) => { rpcs[c.name] = fn; }) as any }, env);
    try {
      expect(Object.keys(rpcs).sort()).toEqual(["mission.check", "mission.inspect.answer", "mission.inspect.asks", "mission.link", "mission.mcp", "mission.peer", "mission.reply", "mission.tools", "mission.view"]);
      expect(await rpcs["mission.peer"]({}, {})).toEqual({ version: 1, launch: "unmanaged", kit: expectedKit });
      const key = keys("alpha")[0], got = missionView.output.parse(await rpcs["mission.view"](missionView.input.parse({ cwd: folder("alpha"), mission: key }), {}));
      expect({ project: got.project, mission: got.mission }).toEqual({ project: "alpha", mission: key });
      // the first line has the time of the clock, which is the real one here
      const rest = (t: string) => t.split("\n").slice(1).join("\n");
      expect(got.road.split("\n")[0]).toStartWith(`${key} · road · `);
      expect(rest(got.road)).toBe(rest((await cli(["road", key])).stdout));
      expect(got.board).toContain("alpha · board ·");
      expect(got.note).toContain("Error: ");
      expect(got.hosts).toEqual(["home: not ready: cannot reach Paseo"]);
    } finally { stop(); }
  }, 30_000);
  test("the contract refuses what is no text", () => {
    expect(missionView.input.safeParse({ cwd: 1 }).success).toBe(false);
    expect(missionView.input.safeParse({ mission: "x".repeat(500) }).success).toBe(false);
    expect(missionView.input.safeParse({}).success).toBe(true);
  });
});

describe("the panel", () => {
  // The Paseo app, made up: its parts are plain names, the RPC is the real view on the test world, the state of the
  // tab is kept as the app keeps it (and checked as the app checks it).
  const calls: MissionViewInput[] = [];
  let fail: string | null = null, saved: unknown;
  /** holds a call back until the test lets it go */
  let hold: ((input: MissionViewInput) => Promise<void>) | null = null;
  const asks: { input: { panel: string }; onEvent: (ask: unknown) => void }[] = [], answered: unknown[] = [];
  let rtr: typeof import("react-test-renderer"), Panel: any, contribute: any, FIRST = 0;
  const say = console.error;
  beforeAll(async () => {
    // the renderer says at each use that it is old; it is all this test needs
    console.error = (...a: unknown[]) => { if (!String(a[0]).includes("react-test-renderer is deprecated")) say(...a); };
    // In bun a mocked module stays mocked for every test file of the run (mock.restore does not undo it): no other
    // test may import these two.
    void mock.module("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView" }));
    void mock.module("@getpaseo/plugin/client", () => ({
      // the panel's reverse inspection: each subscription it opens, and each answer it gives
      useSubscription: (_contract: unknown, input: { panel: string }, onEvent: (ask: unknown) => void) => { asks.push({ input, onEvent }); return { status: "ready" }; },
      useRpc: (contract: typeof missionView) => contract.name === "mission.inspect.answer" ? async (input: unknown) => { answered.push(input); return { kind: "taken" }; } : async (input: MissionViewInput) => {
        calls.push(input);
        if (hold !== null) await hold(input);
        if (fail !== null) throw new Error(fail);
        return contract.output.parse({ ...await view(contract.input.parse(input), deps()), hosts: ["B: not ready: plugins off"] });
      },
      useWorkspace: (_id: string, pick: (w: { directory: string }) => unknown) => pick({ directory: folder("alpha") }),
      // as the SDK does it: the state is what the tab holds, checked at each read; a write goes to the tab, and the
      // app draws again
      useTabState: (tab: { state: unknown; setState(next: unknown): void }, schema: { safeParse(v: unknown): { success: boolean; data?: unknown } }, start: unknown) => {
        const [, again] = useState(0), p = schema.safeParse(tab.state);
        return [p.success ? p.data : start, (next: unknown) => { tab.setState(next); again((n) => n + 1); }];
      },
    }));
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    rtr = await import("react-test-renderer");
    ({ MissionPanel: Panel, FIRST } = await import("../client/panel.tsx"));
    contribute = (await import("../index.client.tsx")).default;
  });
  afterAll(() => { console.error = say; });

  const theme = { colors: { surface0: "#000", surface1: "#111", surface2: "#222", border: "#333", foreground: "#fff", foregroundMuted: "#999", accent: "#09f", accentForeground: "#fff", statusSuccess: "#0f0", statusWarning: "#fa0", statusDanger: "#f00" } };
  const props = (state?: unknown) => ({ theme, host: { id: "h", label: "host" }, layout: { compact: false, platform: "web" }, workspaceId: "wks_1", params: {}, revision: 0, tab: { state, setState(next: unknown) { this.state = next; saved = next; }, setModified() {} }, context: "workspace" });
  const draw = async (state?: unknown) => { let r!: import("react-test-renderer").ReactTestRenderer; await rtr.act(async () => { r = rtr.create(createElement(Panel, props(state))); }); return r; };
  const flat = (x: unknown): string => (Array.isArray(x) ? x.map(flat).join("") : x == null || typeof x === "boolean" ? "" : typeof x === "object" ? flat((x as any).props?.children) : String(x));
  const texts = (r: import("react-test-renderer").ReactTestRenderer): string[] => r.root.findAllByType("Text" as any).map((t) => flat(t.props.children));
  const press = async (r: import("react-test-renderer").ReactTestRenderer, label: string) => {
    const hit = r.root.findAllByType("Pressable" as any).filter((p) => flat(p.props.children) === label);
    expect({ label, found: hit.length }).toEqual({ label, found: 1 });
    await rtr.act(async () => { hit[0].props.onPress(); });
  };

  test("the panel answers the plugin's inspection: where it is and what it holds; no DOM in this renderer", async () => {
    const r = await draw({ project: "alpha", mission: null });
    await rtr.act(async () => { await new Promise((ok) => setTimeout(ok, 50)); });
    const sub = asks.at(-1);
    expect(sub?.input.panel).toMatch(/^[0-9a-f-]{36}$/);
    answered.length = 0;
    await rtr.act(async () => { sub?.onEvent({ id: "i1", what: "where", filter: "" }); sub?.onEvent({ id: "i2", what: "state", filter: "" }); sub?.onEvent({ id: "i3", what: "screen", filter: "" }); });
    expect(answered).toEqual([
      { panel: sub?.input.panel, id: "i1", body: expect.objectContaining({ panel: sub?.input.panel, workspaceId: "wks_1", platform: "web", compact: false }) },
      { panel: sub?.input.panel, id: "i2", body: expect.objectContaining({ pick: { project: "alpha", mission: null }, fault: null }) },
      { panel: sub?.input.panel, id: "i3", body: { error: "no DOM here: only the web app draws elements; ask state instead" } },
    ]);
    // no folder and no host line leaves the panel
    const said = JSON.stringify(answered);
    expect(said).not.toContain(folder("alpha"));
    expect(said).not.toContain("not ready: plugins off");
    r.unmount();
  });

  test("the plugin adds one tab to a workspace", () => {
    const added: any[] = [];
    const off = contribute({ addWorkspacePanel: (c: unknown) => { added.push(c); return () => {}; } });
    expect(added.map((c) => ({ id: c.id, title: c.title, icon: c.icon, same: c.Component === Panel }))).toEqual([{ id: "mission", title: "Mission", icon: "Route", same: true }]);
    expect(typeof off).toBe("function");
  });
  test("it shows the board of the project of the folder and the road of the newest mission, as the commands print them", async () => {
    order("alpha", keys("alpha")[0]);
    calls.length = 0; fail = null;
    const r = await draw(), t = texts(r), key = keys("alpha")[0];
    expect(calls).toEqual([{ cwd: folder("alpha") }]);
    expect(t).toContain((await cli(["board", "alpha"])).stdout.trimEnd());
    expect(t).toContain("B: not ready: plugins off");
    expect(t).toContain((await cli(["road", key])).stdout.trimEnd());
    // a chip for each project, for all, and for each mission (its slug)
    for (const label of [...Object.keys(worldConfig().projects), "all", "Refresh", ...fixtures().missions.alpha.slice(0, FIRST)]) expect(t).toContain(label);
    const on = r.root.findAllByType("Pressable" as any).filter((p) => p.props.accessibilityState?.selected).map((p) => flat(p.props.children));
    expect(on).toEqual(["alpha", fixtures().missions.alpha[0]]);
    await rtr.act(async () => { r.unmount(); });
  });
  test("a press on a mission shows its road; a press on a project shows its board; the tab keeps both", async () => {
    calls.length = 0; fail = null;
    const r = await draw(), other = keys("alpha")[1];
    await press(r, fixtures().missions.alpha[1]);
    expect(calls.at(-1)).toEqual({ cwd: folder("alpha"), mission: other });
    expect(saved).toEqual({ project: null, mission: other });
    expect(texts(r)).toContain((await cli(["road", other])).stdout.trimEnd());
    await press(r, "beta");
    expect(calls.at(-1)).toEqual({ cwd: folder("alpha"), project: "beta" });
    expect(saved).toEqual({ project: "beta", mission: null });
    expect(texts(r)).toContain((await cli(["board", "beta"])).stdout.trimEnd());
    await press(r, "all");
    expect(calls.at(-1)).toEqual({ cwd: folder("alpha"), project: "" });
    expect(texts(r)).toContain((await cli(["board"])).stdout.trimEnd());
    // with all projects, a mission has its full name
    expect(texts(r)).toContain(keys("beta")[0]);
    await rtr.act(async () => { r.unmount(); });
    // the app loads again: the tab starts from what it kept
    calls.length = 0;
    const again = await draw({ project: "beta", mission: keys("beta")[1] });
    expect(calls).toEqual([{ cwd: folder("alpha"), project: "beta", mission: keys("beta")[1] }]);
    expect(texts(again)).toContain((await cli(["road", keys("beta")[1]])).stdout.trimEnd());
    await rtr.act(async () => { again.unmount(); });
  });
  test("the mission on the screen and the order of the chips stay when another lead writes a line", async () => {
    const [k0, k1, k2] = keys("alpha");
    order("alpha", k0);
    calls.length = 0; fail = null;
    const r = await draw(), chips = () => r.root.findAllByType("Pressable" as any).map((p) => flat(p.props.children)).filter((l) => fixtures().missions.alpha.includes(l));
    const before = chips(), road = (await cli(["road", k0])).stdout.trimEnd();
    expect(before[0]).toBe(fixtures().missions.alpha[0]);
    // the ledger of another mission is now the newest
    order("alpha", k2);
    expect((await view({ cwd: folder("alpha") }, deps())).mission).toBe(k2);
    await press(r, "Refresh");
    expect(calls.at(-1)).toEqual({ cwd: folder("alpha"), mission: k0 });
    expect(texts(r)).toContain(road);
    expect(chips()).toEqual(before);
    // the reader's own pick still moves it, and another project starts new
    await press(r, fixtures().missions.alpha[1]);
    expect(texts(r)).toContain((await cli(["road", k1])).stdout.trimEnd());
    await press(r, "beta");
    expect(calls.at(-1)).toEqual({ cwd: folder("alpha"), project: "beta" });
    await rtr.act(async () => { r.unmount(); });
    order("alpha", k0);
  });
  test("known missions keep their place, a new one comes first, a gone one leaves", () => {
    expect(keepOrder([], ["b", "a"])).toEqual(["b", "a"]);
    expect(keepOrder(["b", "a"], ["a", "b"])).toEqual(["b", "a"]);
    expect(keepOrder(["b", "a", "c"], ["n", "c", "b"])).toEqual(["n", "b", "c"]);
  });
  test("an old answer that comes after a newer one is dropped", async () => {
    const [k0, k1, k2] = keys("alpha"), [s0, s1, s2] = fixtures().missions.alpha;
    order("alpha", k0);
    calls.length = 0; fail = null;
    const r = await draw();
    let letGo = (): void => {};
    const slow = new Promise<void>((ok) => { letGo = ok; });
    // the answer for the second mission waits; the one for the third comes at once
    hold = async (input) => { if (input.mission === k1) await slow; };
    await press(r, s1);
    await press(r, s2);
    const third = (await cli(["road", k2])).stdout.trimEnd();
    expect(texts(r)).toContain(third);
    await rtr.act(async () => { letGo(); await slow; await new Promise((ok) => setTimeout(ok, 20)); });
    hold = null;
    expect(texts(r)).toContain(third);
    expect(texts(r)).not.toContain((await cli(["road", k1])).stdout.trimEnd());
    expect(r.root.findAllByType("Pressable" as any).filter((p) => p.props.accessibilityState?.selected).map((p) => flat(p.props.children))).toEqual(["alpha", s2]);
    expect(s0).toBeDefined();
    await rtr.act(async () => { r.unmount(); });
  });
  test("the clock starts no call while one runs, and asks again when it is over", async () => {
    const real = globalThis.setInterval, ticks: (() => void)[] = [];
    (globalThis as any).setInterval = (fn: () => void, ms: number) => { if (ms === 10_000) { ticks.push(fn); return 0; } return real(fn, ms); };
    let r!: import("react-test-renderer").ReactTestRenderer;
    try { calls.length = 0; fail = null; r = await draw(); } finally { globalThis.setInterval = real; }
    expect({ ticks: ticks.length, calls: calls.length }).toEqual({ ticks: 1, calls: 1 });
    await rtr.act(async () => { ticks[0](); });
    expect(calls.length).toBe(2);
    let letGo = (): void => {};
    const slow = new Promise<void>((ok) => { letGo = ok; });
    hold = () => slow;
    await rtr.act(async () => { ticks[0](); });
    expect(calls.length).toBe(3);
    // three turns of the clock while that call has no answer: no more calls
    await rtr.act(async () => { ticks[0](); ticks[0](); ticks[0](); });
    expect(calls.length).toBe(3);
    // the reader can still ask
    hold = null;
    await press(r, "Refresh");
    expect(calls.length).toBe(4);
    await rtr.act(async () => { letGo(); await slow; await new Promise((ok) => setTimeout(ok, 20)); });
    await rtr.act(async () => { ticks[0](); });
    expect(calls.length).toBe(5);
    await rtr.act(async () => { r.unmount(); });
  });
  test("with no answer it says so; with an answer on the screen, that stays", async () => {
    calls.length = 0; fail = "the plugin is not running";
    const r = await draw();
    expect(texts(r)).toEqual(["The plugin gave no answer: the plugin is not running"]);
    await rtr.act(async () => { r.unmount(); });
    fail = null;
    const ok = await draw(), board = (await cli(["board", "alpha"])).stdout.trimEnd();
    expect(texts(ok)).toContain(board);
    fail = "gone for a moment";
    await press(ok, "Refresh");
    expect(texts(ok)).toContain(board);
    expect(texts(ok)).toContain("The plugin gave no answer, this is the last one: gone for a moment");
    fail = null;
    await press(ok, "Refresh");
    expect(texts(ok).some((x) => x.startsWith("The plugin gave no answer"))).toBe(false);
    await rtr.act(async () => { ok.unmount(); });
  });
});
