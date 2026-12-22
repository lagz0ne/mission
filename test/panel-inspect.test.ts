// Reverse inspection of the panel: the plugin pushes an ask to each open panel, a panel answers once, and the operator
// asks through a socket only this user can open. The panel's answers: where it is, what it holds, what it draws.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerOf, screenOf } from "../client/inspect.ts";
import { panelInspect, panelSocketPath, type PanelAsk } from "../server/inspect.ts";

const dir = mkdtempSync(join(tmpdir(), "mission-inspect-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A panel that answers each ask with what it was asked. */
function openPanel(hub: ReturnType<typeof panelInspect>, panel: string) {
  const asked: PanelAsk[] = [], stop = new AbortController();
  hub.subscribe(panel, async (ask) => { asked.push(ask); hub.answer({ panel, id: ask.id, body: { what: ask.what, filter: ask.filter } }); }, stop.signal);
  return { asked, close: () => stop.abort() };
}

test("an ask reaches the panel it names, or each open one; an answer after the wait is late; no panel: silent", async () => {
  const hub = panelInspect();
  expect(await hub.ask({ what: "state", panel: "*", filter: "", wait: 100 })).toEqual({ kind: "silent" });

  const a = openPanel(hub, "a"), b = openPanel(hub, "b");
  expect(hub.open().sort()).toEqual(["a", "b"]);
  expect(await hub.ask({ what: "where", panel: "a", filter: "", wait: 2000 })).toEqual({ kind: "answered", answers: [{ panel: "a", body: { what: "where", filter: "" } }] });
  expect(b.asked).toEqual([]);
  const every = await hub.ask({ what: "screen", panel: "*", filter: "Road", wait: 200 });
  expect(every.kind === "answered" ? every.answers.map((one) => one.panel).sort() : []).toEqual(["a", "b"]);
  expect(hub.answer({ panel: "a", id: a.asked[0]!.id, body: null })).toEqual({ kind: "late" });

  // only a panel that was asked answers, once: a forged or second answer is late, and the wait goes on for the asked one
  const quiet = new AbortController(), heard: PanelAsk[] = [];
  hub.subscribe("q", async (ask) => { heard.push(ask); }, quiet.signal);
  const waiting = hub.ask({ what: "state", panel: "q", filter: "", wait: 2000 });
  await new Promise((ok) => setTimeout(ok, 10));
  expect(hub.answer({ panel: "a", id: heard[0]!.id, body: "forged" })).toEqual({ kind: "late" });
  expect(hub.answer({ panel: "q", id: heard[0]!.id, body: "real" })).toEqual({ kind: "taken" });
  expect(hub.answer({ panel: "q", id: heard[0]!.id, body: "again" })).toEqual({ kind: "late" });
  expect(await waiting).toEqual({ kind: "answered", answers: [{ panel: "q", body: "real" }] });
  quiet.abort();

  b.close();
  expect(hub.open()).toEqual(["a"]);
  expect(await hub.ask({ what: "state", panel: "b", filter: "", wait: 100 })).toEqual({ kind: "silent" });
  a.close();
});

test("the operator's socket is this user's only (0600); a bad ask is refused", async () => {
  const hub = panelInspect(), path = join(dir, "sub", "inspect.sock");
  const stop = await hub.serve(path);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const panel = openPanel(hub, "p1");
  const post = (body: string) => new Promise<{ status: number; json: unknown }>((ok, fail) => {
    const req = request({ socketPath: path, method: "POST", path: "/ask" }, (res) => {
      let text = ""; res.setEncoding("utf8"); res.on("data", (d) => { text += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(text) }));
    });
    req.on("error", fail); req.end(body);
  });
  expect(await post(JSON.stringify({ what: "state", panel: "p1" }))).toEqual({ status: 200, json: { kind: "answered", answers: [{ panel: "p1", body: { what: "state", filter: "" } }] } });
  expect((await post(JSON.stringify({ what: "eval" }))).status).toBe(400);
  expect((await post("not json")).status).toBe(400);
  panel.close();
  stop();
  // a bare number is no path (Node would take it as a port); a file that is not a socket stays
  await expect(hub.serve("3000")).rejects.toThrow("absolute path");
  const plain = join(dir, "plain.txt");
  await Bun.write(plain, "keep me");
  await expect(hub.serve(plain)).rejects.toThrow("is not a socket");
  expect(await Bun.file(plain).text()).toBe("keep me");
  expect(panelSocketPath({ MISSION_INSPECT_SOCKET: "/x.sock" })).toBe("/x.sock");
  expect(panelSocketPath({ XDG_RUNTIME_DIR: "/run/u" })).toBe("/run/u/mission-plugin/inspect.sock");
  expect(panelSocketPath({})).toBe("");
});

test("a panel answers where it is, what it holds, and on the web what it draws", () => {
  const ask = (what: PanelAsk["what"], filter = ""): PanelAsk => ({ id: "1", what, filter });
  expect(answerOf(ask("where"), { panel: "p", workspaceId: "w" }, () => null, null)).toMatchObject({ panel: "p", workspaceId: "w", at: expect.any(String) });
  expect(answerOf(ask("state"), {}, () => ({ pick: { project: "mission" } }), null)).toEqual({ pick: { project: "mission" } });
  expect(answerOf(ask("screen"), {}, () => null, null)).toEqual({ error: "no DOM here: only the web app draws elements; ask state instead" });

  // a DOM element as react-native-web draws it
  const button = (text: string, selected: boolean) => ({ innerText: text, getAttribute: (k: string) => (k === "aria-selected" ? String(selected) : null), getBoundingClientRect: () => ({ x: 1.4, y: 2, width: 30.6, height: 10 }) });
  const root = { innerText: "Board\n\nmission  reverse-inspector\nRoad", querySelectorAll: () => [button("Refresh", false), button("mission", true)] };
  expect(screenOf(root, "")).toEqual({
    lines: ["Board", "mission reverse-inspector", "Road"],
    buttons: [{ text: "Refresh", selected: false, box: [1, 2, 31, 10] }, { text: "mission", selected: true, box: [1, 2, 31, 10] }],
  });
  expect(screenOf(root, "mission")).toEqual({ lines: ["mission reverse-inspector"], buttons: [{ text: "mission", selected: true, box: [1, 2, 31, 10] }] });
});
