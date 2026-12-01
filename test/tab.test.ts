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
import { view } from "../server/view.ts";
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
      expect(Object.keys(rpcs)).toEqual(["mission.view"]);
      const key = keys("alpha")[0], got = missionView.output.parse(await rpcs["mission.view"](missionView.input.parse({ cwd: folder("alpha"), mission: key }), {}));
      expect({ project: got.project, mission: got.mission }).toEqual({ project: "alpha", mission: key });
      // the first line has the time of the clock, which is the real one here
      const rest = (t: string) => t.split("\n").slice(1).join("\n");
      expect(got.road.split("\n")[0]).toStartWith(`${key} · road · `);
      expect(rest(got.road)).toBe(rest((await cli(["road", key])).stdout));
      expect(got.board).toContain("alpha · board ·");
      expect(got.note).toContain("Error: ");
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
  let rtr: typeof import("react-test-renderer"), Panel: any, contribute: any, FIRST = 0;
  const say = console.error;
  beforeAll(async () => {
    // the renderer says at each use that it is old; it is all this test needs
    console.error = (...a: unknown[]) => { if (!String(a[0]).includes("react-test-renderer is deprecated")) say(...a); };
    mock.module("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView" }));
    mock.module("@getpaseo/plugin/client", () => ({
      useRpc: (contract: typeof missionView) => async (input: MissionViewInput) => {
        calls.push(input);
        if (fail !== null) throw new Error(fail);
        return contract.output.parse(await view(contract.input.parse(input), deps()));
      },
      useWorkspace: (_id: string, pick: (w: { directory: string }) => unknown) => pick({ directory: folder("alpha") }),
      useTabState: (tab: { state: unknown }, schema: { safeParse(v: unknown): { success: boolean; data?: unknown } }, start: unknown) => {
        const [v, set] = useState(() => { const p = schema.safeParse(tab.state); return p.success ? p.data : start; });
        return [v, (next: unknown) => { saved = next; set(next); }];
      },
    }));
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    rtr = await import("react-test-renderer");
    ({ MissionPanel: Panel, FIRST } = await import("../client/panel.tsx"));
    contribute = (await import("../index.client.tsx")).default;
  });
  afterAll(() => { mock.restore(); console.error = say; });

  const theme = { colors: { surface0: "#000", surface1: "#111", surface2: "#222", border: "#333", foreground: "#fff", foregroundMuted: "#999", accent: "#09f", accentForeground: "#fff", statusSuccess: "#0f0", statusWarning: "#fa0", statusDanger: "#f00" } };
  const props = (state?: unknown) => ({ theme, host: { id: "h", label: "host" }, layout: { compact: false, platform: "web" }, workspaceId: "wks_1", params: {}, revision: 0, tab: { state, setState() {}, setModified() {} }, context: "workspace" });
  const draw = async (state?: unknown) => { let r!: import("react-test-renderer").ReactTestRenderer; await rtr.act(async () => { r = rtr.create(createElement(Panel, props(state))); }); return r; };
  const flat = (x: unknown): string => (Array.isArray(x) ? x.map(flat).join("") : x == null || typeof x === "boolean" ? "" : typeof x === "object" ? flat((x as any).props?.children) : String(x));
  const texts = (r: import("react-test-renderer").ReactTestRenderer): string[] => r.root.findAllByType("Text" as any).map((t) => flat(t.props.children));
  const press = async (r: import("react-test-renderer").ReactTestRenderer, label: string) => {
    const hit = r.root.findAllByType("Pressable" as any).filter((p) => flat(p.props.children) === label);
    expect({ label, found: hit.length }).toEqual({ label, found: 1 });
    await rtr.act(async () => { hit[0].props.onPress(); });
  };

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
