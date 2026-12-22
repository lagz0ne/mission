import { act } from "react";
import { expect, test } from "vite-plus/test";

import { retiring } from "@/board/admin";
import { stop } from "@/paseo/feed";
import { homes } from "@/paseo/homes";
import { warmChat } from "@/paseo/warm";

import { click, leg, mission, named, openMission } from "./mission-screen";

// A lead that runs on a linked host (`mission start --host`; make-mission-works-cross-hosts, Done when 4): the home
// daemon does not list it, so the board took the mission for one with no lead. The server watches the linked hosts'
// leads (far.ts); the board's key shows such a lead as it shows one here.

test("the board shows a lead on a linked host as one here: its state, not no lead", async () => {
  const screen = await openMission("/m/mission/idle-one", {
    missions: [
      mission("zero-issues", [leg("build", "now")]),
      mission("idle-one", [leg("build", "now")]),
    ],
    farLeads: { "zero-issues": "running" },
  });

  const said = (slug: string) => document.querySelector(`[data-lead-of='${slug}']`)?.textContent;
  await expect.poll(() => said("zero-issues")).toBe("zero-issues, lead running");
  expect(said("idle-one")).toBe("idle-one, no lead");
  // where it runs, small beside its name (the human, 12-17: "very subtle"); a lead here, or none, says nothing
  const host = (slug: string) =>
    document.querySelector(`[data-mission='mission/${slug}'] [data-lead-host]`);
  expect(host("zero-issues")?.textContent).toBe("lead on far");
  expect(host("idle-one")).toBeNull();
  await screen.close();
});

test("a far lead's mission page: its chat shows in place, read through its host; the foot says how it is and where, and offers stop and retire, no second lead", async () => {
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    farLeads: { "zero-issues": "running" },
    timelines: {
      "far-zero-issues": [
        {
          seqStart: 1,
          timestamp: "2026-12-17T00:00:00Z",
          item: { type: "assistant_message", text: "Built on far." },
        },
      ],
    },
  });

  // the human, 12-17: "i should not care where it is, i just want to always talk to the chat lead"
  const pane = () => document.querySelector("[data-chat-pane]");
  await expect.poll(() => pane()?.textContent ?? "").toContain("Built on far.");
  expect(screen.tab.controller(homes).get()["far-zero-issues"]).toBe("srv-far");

  const foot = () => document.querySelector("[data-admin='mission/zero-issues'] [data-far-lead]");
  await expect
    .poll(() => foot()?.querySelector("[data-lead-word]")?.textContent)
    .toBe("The lead works on far");
  expect(foot()?.getAttribute("data-far-lead")).toBe("srv-far");
  expect(foot()?.querySelector("a")).toBeNull();

  // its menu as a lead here has it (bugee xr2 item 5): stop its turn, or stop and retire; no Start a lead
  await click(named(foot() ?? document.body, "Actions"));
  await expect.poll(items).toEqual(["Stop", "Stop and retire"]);
  await screen.close();
});

test("from the page's first data, a far lead's mission opens on its chat on its first frame: the brief does not draw alone, then move", async () => {
  // mission/bugee g5d: the brief drew full width, then the far chat came and the brief went to the side (cls 0.31)
  // as the brief first draws: is the chat there beside it
  const drawn: boolean[] = [];
  const look = new MutationObserver(() => {
    if (drawn.length === 0 && document.querySelector("[data-brief-pane]")) {
      drawn.push(document.querySelector("[data-chat-pane]") !== null);
    }
  });
  look.observe(document.body, { childList: true, subtree: true });
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    farLeads: { "zero-issues": "idle" },
    first: true,
  });

  await expect.poll(() => drawn).toEqual([true]);
  look.disconnect();
  await screen.close();
});

test("a far lead's own calls go to its host: its sub-agents read and its stop, not to this daemon", async () => {
  // the human, 12-17: "Agent not found" on a far lead's chat: the page asked this daemon of it
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    farLeads: { "zero-issues": "running" },
  });

  await expect.poll(() => screen.routed).toContain("listProviderSubagents srv-far");

  await screen.tab.run(stop, { input: { agent: "far-zero-issues" } });
  expect(screen.routed).toContain("cancelAgent srv-far");
  expect(screen.routed).not.toContain("listProviderSubagents home");
  expect(screen.routed).not.toContain("cancelAgent home");
  await screen.close();
});

/** A permission a far lead waits on, as its host's daemon lists it. */
const runBuild = {
  id: "p1",
  provider: "claude",
  name: "Bash",
  kind: "tool",
  title: "Run a command",
  detail: { type: "shell", command: "bun run build" },
};

test("a far lead's permission shows live on its mission page and on /asks; /asks sends a road answer to the far lead, through its host", async () => {
  // bugee xr2 items 2 and 3: the page read a one-shot view of the host, /asks read this daemon's agents only, and an
  // answer to a far mission's ask went to no lead
  const messages: string[] = [];
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "ask")])],
    farLeads: { "zero-issues": "running" },
    farAsks: { "zero-issues": [runBuild] },
    calls: {
      sendAgentMessage: (args) => {
        messages.push(JSON.stringify(args));
        return undefined;
      },
    },
  });

  const pane = () => document.querySelector("[data-chat-pane]")?.textContent ?? "";
  await expect.poll(pane).toContain("Run a command");

  await act(() => screen.router.navigate({ to: "/asks" }));
  const permit = () => document.querySelector("[data-agent-ask='far-zero-issues']");
  await expect.poll(() => permit()?.textContent ?? "").toContain("Run a command");
  expect(permit()?.querySelector("a")?.getAttribute("href")).toBe(
    "/hosts/srv-far/a/far-zero-issues",
  );

  const ask = () => document.querySelector("[data-ask='mission/zero-issues build']");
  await expect.poll(() => ask()?.querySelector("textarea")).not.toBeNull();
  const form = ask()?.querySelector("form");
  const field = ask()?.querySelector("textarea");
  if (!form || !field) throw new Error("no answer box on the far mission's ask");

  field.value = "Yes, go.";
  await act(async () => form.requestSubmit());
  // a message to a far agent steers on its host (mission/bugee S1), never a plain send here
  await expect
    .poll(() => messages)
    .toEqual([
      '["far-zero-issues","Answer to ask build (on the leg as a human: note): Yes, go.",{"images":[],"activeTurnBehavior":"steer"}]',
    ]);
  expect(screen.routed).toContain("sendAgentMessage srv-far");
  expect(screen.sends).toEqual([]);
  await screen.close();
});

test("an old closed lead here and the running lead on a host: the page is the far lead's; no composer on the closed one", async () => {
  // bugee xr2 item 4: the page took the first lead with the labels, home first, closed or not; a message woke it
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    leads: { "zero-issues": "closed" },
    farLeads: { "zero-issues": "running" },
    timelines: {
      "far-zero-issues": [
        {
          seqStart: 1,
          timestamp: "2026-12-17T00:00:00Z",
          item: { type: "assistant_message", text: "Built on far." },
        },
      ],
    },
  });

  const pane = () => document.querySelector("[data-chat-pane]");
  await expect.poll(() => pane()?.textContent ?? "").toContain("Built on far.");
  const foot = () => document.querySelector("[data-admin='mission/zero-issues'] [data-far-lead]");
  await expect.poll(() => foot()?.getAttribute("data-far-lead")).toBe("srv-far");
  expect(screen.routed).not.toContain("fetchAgentTimeline home");
  // a point at the mission warms no chat here: its lead is the far one, not the closed one
  expect(
    await screen.tab.run(warmChat, {
      input: { agent: "", project: "mission", slug: "zero-issues" },
    }),
  ).toEqual({
    kind: "none",
  });
  await screen.close();
});

test("two open leads for one mission: no chat, no start, stop or retire; the foot names both and says run mission doctor", async () => {
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    leads: { "zero-issues": "idle" },
    farLeads: { "zero-issues": "running" },
  });

  const foot = () => document.querySelector("[data-admin='mission/zero-issues']");
  await expect
    .poll(() => foot()?.querySelector("[data-many-leads]")?.textContent)
    .toBe("2 leads run. Run mission doctor to keep one (here, far).");
  expect(document.querySelector("[data-chat-pane]")).toBeNull();
  expect(foot()?.textContent).not.toContain("Actions");
  // the menu row: an error, not a lead at work
  const said = () => document.querySelector("[data-lead-of='zero-issues']")?.textContent;
  expect(said()).toBe("zero-issues, lead error");
  await screen.close();
});

/** The open menu (one shutting may still be on its way out), and its items' words. */
const menu = () =>
  document.querySelector<HTMLElement>("[role='menu']:not([data-closed])") ?? document.body;

const items = () =>
  [...menu().querySelectorAll("[role='menuitem']")]
    .filter((one) => !one.closest("[data-doer-items]"))
    .map((one) => one.textContent?.trim());

/** The open question; none, an empty box. */
const sure = () =>
  document.querySelector<HTMLElement>("[data-slot='alert-dialog-content']") ??
  document.createElement("div");

/** The mission's foot line. */
const footLine = () =>
  document.querySelector<HTMLElement>("[data-admin='mission/zero-issues'] [data-admin-lead]");

/** What the chat pane, the foot line and its word say; the foot line, or the page when it is not drawn. */
const paneText = () => document.querySelector("[data-chat-pane]")?.textContent ?? "";
const footText = () => footLine()?.textContent ?? "";
const footWord = () => footLine()?.querySelector("[data-lead-word]")?.textContent;
const footOrBody = () => footLine() ?? document.body;

/** A pick from the foot's one menu, Actions, with a yes to its question. */
const fromFoot = async (name: string, yes: string) => {
  await click(named(footLine() ?? document.body, "Actions"));
  await expect.poll(() => named(menu(), name)).toBeDefined();
  await click(named(menu(), name));
  await expect.poll(() => named(sure(), yes)).toBeDefined();
  await click(named(sure(), yes));
};

test("a far lead stops from its mission's foot: the cancel goes to its host", async () => {
  // bugee xr2 item 5: a far lead had no stop here
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    farLeads: { "zero-issues": "running" },
  });

  await expect
    .poll(() => footLine()?.querySelector("[data-lead-word]")?.textContent)
    .toBe("The lead works on far");
  await fromFoot("Stop", "Stop");
  await expect.poll(() => screen.routed).toContain("cancelAgent srv-far");
  expect(screen.routed).not.toContain("cancelAgent home");
  await screen.close();
});

test("a far lead retires from its foot: its turn stopped through its host, and the page keeps its chat while the retire runs", async () => {
  // the human, 12-17 05:0x: "retiring a far lead works, but the screen flashes": mission retire archives the lead,
  // and the page drew no lead (the brief alone, Start a lead) before the retire went to /
  let open: () => void = () => undefined;
  const held = new Promise<void>((done) => {
    open = done;
  });
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    // an older lead here, closed: once the far one is archived, it must not take the page (codex, xr-s5)
    leads: { "zero-issues": "closed" },
    farLeads: { "zero-issues": "running" },
    runHold: { held },
    timelines: {
      "far-zero-issues": [
        {
          seqStart: 1,
          timestamp: "2026-12-17T00:00:00Z",
          item: { type: "assistant_message", text: "Built on far." },
        },
      ],
    },
  });
  await expect.poll(() => paneText()).toContain("Built on far.");

  await fromFoot("Stop and retire", "Stop and retire");
  await expect.poll(() => screen.routed).toContain("cancelAgent srv-far");
  // its turn ends there; then the retire runs, and archives it
  screen.farNow({ "zero-issues": "idle" });
  await expect.poll(() => screen.asked).toContain("retire mission/zero-issues");
  screen.farNow({});

  // the lead is gone from its host's list, and the retire runs still: its chat stays, the foot says it retires
  await new Promise((done) => setTimeout(done, 200));
  expect(paneText()).toContain("Built on far.");
  expect(footWord()).toBe("The mission retires");
  // in sight, also on a phone, whose header shows the word only when there is no menu to hold it
  expect(footLine()?.querySelector("[data-lead-word]")?.checkVisibility()).toBe(true);
  expect(footText()).not.toContain("No lead");
  // and no menu while it runs: no Start a lead, no second retire
  expect(named(footOrBody(), "Actions")).toBeUndefined();

  // away and back while it runs: the hold stays, so does its chat (codex, xr-s5)
  await act(() => screen.router.navigate({ to: "/" }));
  await act(() =>
    screen.router.navigate({
      to: "/m/$project/$slug",
      params: { project: "mission", slug: "zero-issues" },
    }),
  );
  await expect.poll(paneText).toContain("Built on far.");
  expect(footWord()).toBe("The mission retires");

  // retired: it goes to / (go, which this test page leaves out); the chat stays until then
  open();
  await expect.poll(() => screen.asked.filter((one) => one.startsWith("retire")).length).toBe(1);
  await new Promise((done) => setTimeout(done, 100));
  expect(paneText()).toContain("Built on far.");

  // the page goes: the hold is put away, so a lead of the mission started again is never the old one
  expect(screen.tab.controller(retiring).get()).toEqual({
    "mission/zero-issues": { lead: "far-zero-issues", done: true },
  });
  await act(() => screen.router.navigate({ to: "/" }));
  await expect.poll(() => screen.tab.controller(retiring).get()).toEqual({});
  await screen.close();
});

test("a far lead's chat whose host route drops follows it again: the tab opens a new follow through its host", async () => {
  // bugee xr2 item 6: a dropped route left the follow open and silent, so the far chat stopped at its last line
  const screen = await openMission("/m/mission/zero-issues", {
    missions: [mission("zero-issues", [leg("build", "now")])],
    farLeads: { "zero-issues": "running" },
    timelines: {
      "far-zero-issues": [
        {
          seqStart: 1,
          timestamp: "2026-12-17T00:00:00Z",
          item: { type: "assistant_message", text: "Built on far." },
        },
      ],
    },
  });

  const followed = () => screen.follows.filter((one) => one === "far-zero-issues srv-far").length;
  await expect.poll(followed).toBe(1);
  act(() => screen.dropRoute("far-zero-issues"));
  await expect.poll(followed, { timeout: 5_000 }).toBe(2);
  await screen.close();
});

test("a mission whose ledger names a host that is not read: the foot says its lead is not known, and offers no Start", async () => {
  // bugee xr2 item 8: after a restart, or with its host off or gone, a far mission read "No lead" and offered Start
  const screen = await openMission("/m/mission/moved", {
    missions: [{ ...mission("moved", [leg("build", "now")]), host: "gone" }],
    farLeads: {},
  });

  const foot = () => document.querySelector("[data-admin='mission/moved'] [data-admin-lead]");
  await expect.poll(() => foot()?.querySelector("[data-lead-word]")?.getAttribute("data-lead-word")).toBe("unknown");
  expect(foot()?.textContent).toContain("The lead is not known now");
  await click(named(foot() ?? document.body, "Actions"));
  await expect.poll(items).toEqual(["Retire"]);
  await screen.close();
});

test("a mission whose ledger names a host that is read and has no lead for it: no lead, and Start", async () => {
  const screen = await openMission("/m/mission/moved", {
    missions: [{ ...mission("moved", [leg("build", "now")]), host: "far" }],
    farLeads: {},
  });

  const foot = () => document.querySelector("[data-admin='mission/moved'] [data-admin-lead]");
  await expect.poll(() => foot()?.querySelector("[data-lead-word]")?.getAttribute("data-lead-word")).toBe("none");
  await click(named(foot() ?? document.body, "Actions"));
  await expect.poll(items).toEqual(["Start a lead", "Retire"]);
  await screen.close();
});
