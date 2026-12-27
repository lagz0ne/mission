import { act } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { stopFromMenu } from "@/board/admin";
import { retireMission } from "@/board/retire";
import { attach } from "@/paseo/feed";
import { homes } from "@/paseo/homes";
import { messageFiles } from "@/paseo/send-files";
import { nextProfiles } from "@/paseo/tune";

import { leg, mission, openMission } from "./mission-screen";

// Two servers can have an agent of one id (a copied Paseo folder). A chat is its server and its id: each page shows,
// sends to and stops its own server's agent. Here the lead of mission/home-one ("lead-home-one") is on this daemon, and
// the linked host "srv-far" has a doer of another mission with that same id.

const same = "lead-home-one";

const says = (text: string) => [
  { seqStart: 1, timestamp: "2026-12-25T00:00:00Z", item: { type: "assistant_message", text } },
];

const runBuild = {
  id: "p1",
  provider: "claude",
  name: "Bash",
  kind: "tool",
  title: "Run a command",
  detail: { type: "shell", command: "bun run build" },
};

// a test that fails leaves no page for the next one
const opened: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of opened.splice(0)) await close();
  sessionStorage.removeItem("mission.chat-drafts");
  sessionStorage.removeItem("mission.pending-sends");
});

const open = async (path: string, more: Partial<Parameters<typeof openMission>[1]> = {}) => {
  // each of Paseo's own sends, as "<text>"; its server is in screen.routed
  const messages: string[] = [];
  const screen = await openMission(path, {
    missions: [
      mission("home-one", [leg("build", "now")]),
      mission("far-one", [leg("build", "now")]),
    ],
    leads: { "home-one": "idle" },
    farLeads: { "far-one": "idle" },
    farAssigned: [
      { slug: "far-one", id: same, status: "running", created: "2026-12-11T11:00:00Z" },
    ],
    timelines: { [same]: says("From home.") },
    farTimelines: { [same]: says("From far."), "far-far-one": says("The far lead.") },
    calls: { sendAgentMessage: (args) => void messages.push(String(args[1])) },
    ...more,
  });
  opened.push(screen.close);

  const chat = () => document.querySelector(`[data-chat-agent="${same}"]`)?.textContent ?? "";
  const box = () => {
    const field = [...document.querySelectorAll<HTMLTextAreaElement>("[aria-label=Message]")].at(
      -1,
    );
    if (!field) throw new Error("no message box");
    return field;
  };
  return {
    ...screen,
    messages,
    chat,
    box,
    go: (to: string) => act(() => screen.router.navigate({ to })),
    say: async (text: string) => {
      await userEvent.fill(box(), text);
      await userEvent.type(box(), "{Enter}");
    },
  };
};

const home = `/agents/${same}`;
const far = `/hosts/srv-far/a/${same}`;

test("a chat here stays here when a linked host has an agent of its id: its lines, its follow and what is sent", async () => {
  const screen = await open("/m/mission/home-one");
  await expect.poll(screen.chat).toContain("From home.");

  await screen.say("Look here");
  await expect.poll(() => screen.sends).toEqual([`${same} home: Look here`]);
  expect(screen.messages).toEqual([]);
  // the far row changes: the chat on screen does not move
  screen.farAssignedNow([
    { slug: "far-one", id: same, status: "idle", created: "2026-12-11T11:00:00Z" },
  ]);
  await new Promise((done) => setTimeout(done, 100));
  expect(screen.chat()).toContain("From home.");
  expect(screen.follows.filter((one) => one.startsWith(same))).not.toContain(`${same} srv-far`);
});

test("from one server's agent to the other's of the same id and back, each page shows and sends to its own", async () => {
  const screen = await open(home);
  await expect.poll(screen.chat).toContain("From home.");

  await screen.go(far);
  await expect.poll(screen.chat).toContain("From far.");
  expect(screen.chat()).not.toContain("From home.");
  await screen.say("To far");
  await expect.poll(() => screen.messages).toEqual(["To far"]);
  expect(screen.routed).toContain("sendAgentMessage srv-far");

  await screen.go(home);
  await expect.poll(screen.chat).toContain("From home.");
  expect(screen.chat()).not.toContain("From far.");
  // sent to the other one, and its line has not come: not in this chat
  expect(screen.chat()).not.toContain("To far");
  await screen.say("To home");
  await expect.poll(() => screen.sends).toEqual([`${same} home: To home`]);
  expect(screen.messages).toEqual(["To far"]);

  await screen.go(far);
  await expect.poll(screen.chat).toContain("From far.");
  expect(screen.chat()).toContain("To far");
  expect(screen.chat()).not.toContain("To home");
});

test("a box for each: words and a picture for one server's agent are not in the box of the other's", async () => {
  const screen = await open(home);
  await expect.poll(screen.chat).toContain("From home.");
  await userEvent.fill(screen.box(), "For home only");
  const dot = Uint8Array.from(atob("iVBORw0KGgo="), (one) => one.charCodeAt(0));
  await screen.tab.run(attach, {
    input: { agent: same, files: [new File([dot], "dot.png", { type: "image/png" })] },
  });
  const pictures = () => document.querySelectorAll("form img").length;
  await expect.poll(pictures).toBe(1);

  await screen.go(far);
  await expect.poll(screen.chat).toContain("From far.");
  expect(screen.box().value).toBe("");
  expect(pictures()).toBe(0);
  await userEvent.fill(screen.box(), "For far only");

  await screen.go(home);
  await expect.poll(screen.chat).toContain("From home.");
  await expect.poll(() => screen.box().value).toBe("For home only");
  expect(pictures()).toBe(1);
  await screen.go(far);
  await expect.poll(() => screen.box().value).toBe("For far only");
});

const reload = async (path: string, more?: Parameters<typeof open>[1]) => {
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  await opened.pop()?.();
  const fresh = await open(path, more);
  await expect.poll(fresh.chat).toContain(path === home ? "From home." : "From far.");
  return fresh;
};

test.each([390, 1400])(
  "reload keeps each server's draft at %i, never sent or cleared words",
  async (width) => {
    await page.viewport(width, 844);
    const first = await open(home);
    await expect.poll(first.chat).toContain("From home.");
    await userEvent.fill(first.box(), "First line\nFor home only");

    await first.go(far);
    await expect.poll(first.chat).toContain("From far.");
    await userEvent.fill(first.box(), "For far only");
    expect(sessionStorage.getItem("mission.chat-drafts")).toBeNull();
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    expect(sessionStorage.getItem("mission.chat-drafts")).toBeNull();

    const next = await reload(far);
    expect(next.box().value).toBe("For far only");
    expect(sessionStorage.getItem("mission.chat-drafts")).toBeNull();
    expect(next.messages).toEqual([]);
    expect(next.element.textContent).not.toContain("Add them again");

    await userEvent.type(next.box(), "{Enter}");
    await expect.poll(() => next.messages).toEqual(["For far only"]);
    const third = await reload(home);
    expect(third.box().value).toBe("First line\nFor home only");

    await userEvent.clear(third.box());
    await third.go(far);
    await expect.poll(third.chat).toContain("From far.");
    expect(third.box().value).toBe("");

    const last = await reload(home);
    expect(last.box().value).toBe("");
    expect(sessionStorage.getItem("mission.chat-drafts")).toBeNull();
  },
);

test.each([
  { side: "linked", from: far, other: home, missing: { farAssigned: [] } },
  { side: "local", from: home, other: far, missing: { leads: {}, farAssigned: [] } },
])(
  "a restored $side draft stays on its server while its agent is unlisted",
  async ({ side, from, other, missing }) => {
    const first = await open(from);
    const line = (where: string) => (where === home ? "From home." : "From far.");
    await expect.poll(first.chat).toContain(line(from));
    const words = "Only for the " + side + " agent";
    await userEvent.fill(first.box(), words);

    // The tab reopens its old address but the original server has no row for this id.
    const next = await reload(from, missing);
    // An address without a server is still waiting to learn which agent it names.
    expect(next.box().value).toBe(from === home ? "" : words);

    await next.go(other);
    await expect.poll(next.chat).toContain(line(other));
    expect(next.box().value).toBe("");

    await userEvent.type(next.box(), "{Enter}");
    expect(next.sends).toEqual([]);
    expect(next.messages).toEqual([]);
    const again = await reload(other, missing);
    expect(again.box().value).toBe("");

    // The first server answers again. Only its own chat gets the draft.
    if (from === home) {
      again.leadsNow({ "home-one": "idle" });
    } else {
      again.farAssignedNow([
        { slug: "far-one", id: same, status: "idle", created: "2026-12-11T11:00:00Z" },
      ]);
    }

    await again.go(from);
    await expect.poll(again.chat).toContain(line(from));
    await expect.poll(() => again.box().value).toBe(words);

    await userEvent.type(again.box(), "{Enter}");
    await expect.poll(() => again.messages).toEqual(from === far ? [words] : []);
    await expect.poll(() => again.sends).toEqual(from === home ? [same + " home: " + words] : []);
  },
);

const waiting = { leads: {}, farAssigned: [] };
const linked = [{ slug: "far-one", id: same, status: "idle", created: "2026-12-11T11:00:00Z" }];

test("an unresolved chat takes the whole box to its first server only", async () => {
  await page.viewport(390, 844);
  const view = await open(home, waiting);
  await expect.poll(view.chat).toContain("From home.");
  await userEvent.fill(view.box(), "Typed at once");

  const dot = Uint8Array.from(atob("iVBORw0KGgo="), (one) => one.charCodeAt(0));
  await view.tab.run(attach, {
    input: { agent: same, files: [new File([dot], "dot.png", { type: "image/png" })] },
  });
  const choice = { provider: "claude", model: "chosen" };
  view.tab.controller(nextProfiles).set({ [same]: choice });
  view.tab.controller(messageFiles).set({
    agent: same,
    id: "note",
    at: 1,
    name: "note.txt",
    size: 1,
    mimeType: "text/plain",
    message: "",
    stand: "ready",
    why: "",
    reason: "",
    again: true,
  });

  view.farAssignedNow(linked);
  await expect.poll(view.chat).toContain("From far.");
  expect(view.box().value).toBe("Typed at once");
  expect(view.element.querySelector("[data-composer] img")).not.toBeNull();
  expect(view.element.querySelector("[data-composer]")?.textContent).toContain("note.txt");
  expect(view.tab.controller(nextProfiles).get()[same]).toEqual(choice);

  view.leadsNow({ "home-one": "idle" });
  await expect.poll(view.chat).toContain("From home.");
  expect(view.box().value).toBe("");
  await view.go(far);
  await expect.poll(() => view.box().value).toBe("Typed at once");
});

test("an explicit host link cannot claim a draft from an unresolved address", async () => {
  const view = await open(home, waiting);
  await expect.poll(view.chat).toContain("From home.");
  await userEvent.fill(view.box(), "Waiting for the list");
  await view.go(far);
  await expect.poll(view.chat).toContain("From far.");
  expect(view.box().value).toBe("");

  await userEvent.fill(view.box(), "For the explicit host");
  const next = await reload(home);
  expect(next.box().value).toBe("Waiting for the list");
  await next.go(far);
  await expect.poll(next.chat).toContain("From far.");
  expect(next.box().value).toBe("For the explicit host");
});

test.each(["linked", "local"])(
  "an unresolved draft survives reload and joins the saved $0 words once",
  async (side) => {
    await page.viewport(1400, 844);
    const target = side === "linked" ? far : home;
    const first = await open(target);
    await expect.poll(first.chat).toContain(target === far ? "From far." : "From home.");
    await userEvent.fill(first.box(), "Earlier");

    const next = await reload(home, waiting);
    expect(next.box().value).toBe("");
    await userEvent.fill(next.box(), "Still writing");
    const again = await reload(home, waiting);
    expect(again.box().value).toBe("Still writing");

    if (target === far) again.farAssignedNow(linked);
    else again.leadsNow({ "home-one": "idle" });
    await expect.poll(() => again.box().value).toBe("Earlier\nStill writing");
    const last = await reload(target);
    expect(last.box().value).toBe("Earlier\nStill writing");
  },
);

test("a reload leaves one reminder with the box that lost a file or picture, even without words", async () => {
  const first = await open(home);
  await expect.poll(first.chat).toContain("From home.");
  const dot = Uint8Array.from(atob("iVBORw0KGgo="), (one) => one.charCodeAt(0));
  await first.tab.run(attach, {
    input: { agent: same, files: [new File([dot], "dot.png", { type: "image/png" })] },
  });

  await first.go(far);
  await expect.poll(first.chat).toContain("From far.");

  first.tab.controller(messageFiles).set({
    agent: same,
    id: "f",
    at: 1,
    name: "note.txt",
    size: 1,
    mimeType: "text/plain",
    message: "",
    stand: "going",
    why: "",
    reason: "",
    again: false,
  });

  await userEvent.fill(first.box(), "With a file");
  expect(first.element.textContent).not.toContain("Add them again");
  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  expect(sessionStorage.getItem("mission.chat-drafts") ?? "").not.toMatch(/note.txt|iVBOR|dot.png/);
  await opened.pop()?.();

  const next = await open(home);
  await expect.poll(next.chat).toContain("From home.");
  const notice = () => next.element.querySelector("[data-composer]")?.textContent;
  expect(notice()).toContain("Add them again");
  expect(next.box().value).toBe("");
  expect(next.element.querySelector("form img")).toBeNull();

  await next.go(far);
  await expect.poll(next.chat).toContain("From far.");
  expect(next.box().value).toBe("With a file");
  expect(notice()).toContain("Add them again");

  await userEvent.type(next.box(), "{Enter}");
  await expect.poll(() => next.messages).toEqual(["With a file"]);
  expect(notice()).not.toContain("Add them again");

  const again = await reload(home);
  expect(again.element.textContent).not.toContain("Add them again");
});

test("a full store does not interrupt typing or leave an earlier draft", async () => {
  const first = await open(home);
  await expect.poll(first.chat).toContain("From home.");
  await userEvent.fill(first.box(), "Older words");
  const next = await reload(home);
  expect(next.box().value).toBe("Older words");

  const set = Storage.prototype.setItem;
  let tries = 0;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (this !== sessionStorage) return set.call(this, key, value);
    tries++;
    throw new DOMException("full", "QuotaExceededError");
  });

  await userEvent.type(next.box(), " and more");
  expect(next.box().value).toBe("Older words and more");
  expect(tries).toBe(0);

  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  expect(tries).toBe(1);
  expect(sessionStorage.getItem("mission.chat-drafts")).toBeNull();
});

test("typing still works when the tab refuses to read session storage", async () => {
  const get = Storage.prototype.getItem;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
    if (this === sessionStorage) throw new DOMException("blocked", "SecurityError");
    return get.call(this, key);
  });

  const view = await open(home);
  await expect.poll(view.chat).toContain("From home.");
  await userEvent.fill(view.box(), "Still typing");
  expect(view.box().value).toBe("Still typing");
});

test("a draft cannot take the last space from a pending send", async () => {
  const view = await open(far, {
    calls: {
      sendAgentMessage: () => {
        throw new Error("offline");
      },
    },
  });
  await expect.poll(view.chat).toContain("From far.");
  await view.say("Sent before");
  await expect.poll(() => view.element.querySelector("[data-trouble]")).not.toBeNull();
  await userEvent.fill(view.box(), "Writing next");

  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (
      this === sessionStorage &&
      (this.getItem("mission.chat-drafts") || this.getItem("mission.pending-sends"))
    ) {
      throw new DOMException("full", "QuotaExceededError");
    }
    set.call(this, key, value);
  });

  window.dispatchEvent(new PageTransitionEvent("pagehide"));
  expect(sessionStorage.getItem("mission.pending-sends")).toContain("Sent before");
  expect(sessionStorage.getItem("mission.chat-drafts")).toBeNull();
});

test("a message that failed for the linked host's agent shows in its chat only, and holds none to the agent here", async () => {
  const fails = () => {
    throw new Error("route closed");
  };
  const screen = await open(far, { calls: { sendAgentMessage: fails } });
  await expect.poll(screen.chat).toContain("From far.");
  await screen.say("To far");
  await expect.poll(() => document.querySelector("[data-trouble]")).not.toBeNull();

  await screen.go(home);
  await expect.poll(screen.chat).toContain("From home.");
  expect(document.querySelector("[data-trouble]")).toBeNull();
  await screen.say("To home");
  await expect.poll(() => screen.sends).toEqual([`${same} home: To home`]);

  await screen.go(far);
  await expect.poll(() => document.querySelector("[data-trouble]")).not.toBeNull();
  expect(screen.chat()).toContain("To far");
});

test("with its server out of reach, a chat says so and shows none of the other agent's lines", async () => {
  const screen = await open(home);
  await expect.poll(screen.chat).toContain("From home.");

  screen.timelineFails.add(same);
  await screen.go(far);
  await expect.poll(screen.chat).toContain("This chat can't load.");
  expect(screen.chat()).not.toContain("From home.");
});

test("a far lead's mission page shows its chat when this daemon has an agent of its id", async () => {
  const twin = {
    agent: {
      id: "far-far-one",
      title: "Here",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      labels: {},
      pendingPermissions: [],
    },
    project: { projectName: "mission" },
  };

  const screen = await open("/m/mission/far-one", { reporters: [twin] });
  await expect.poll(() => document.body.textContent).toContain("The far lead.");

  await screen.say("To the far lead");
  await expect.poll(() => screen.messages).toEqual(["To the far lead"]);
  expect(screen.sends).toEqual([]);
});

test("a permission waits in its own server's chat only", async () => {
  const waits = { slug: "far-one", status: "idle", created: "2026-12-11T11:00:00Z" };
  const screen = await open(home, { farAssigned: [{ ...waits, id: same, waits: true }] });
  await expect.poll(screen.chat).toContain("From home.");
  expect(document.body.textContent).not.toContain("Review edit");

  await screen.go(far);
  await expect.poll(() => document.body.textContent).toContain("Review edit");
});

test("an ask of the agent here does not show in the chat of the linked host's agent of its id", async () => {
  const lead = {
    agent: {
      id: "both",
      title: "Here",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      labels: {},
      pendingPermissions: [runBuild],
    },
    project: { projectName: "mission" },
  };
  const screen = await open("/hosts/srv-far/a/both", {
    reporters: [lead],
    farAssigned: [{ slug: "far-one", id: "both", status: "idle", created: "2026-12-11T11:00:00Z" }],
    farTimelines: { both: says("Both, on far.") },
  });
  await expect.poll(() => document.body.textContent).toContain("Both, on far.");
  expect(document.body.textContent).not.toContain("Run a command");

  await screen.go("/agents/both");
  await expect.poll(() => document.body.textContent).toContain("Run a command");
});

test("stop and retire from the menu reach the mission's own lead, whichever chat is on screen", async () => {
  const screen = await open(far, { leads: { "home-one": "running" } });
  await expect.poll(screen.chat).toContain("From far.");
  await screen.tab.run(stopFromMenu, {
    input: { mission: "mission/home-one", agent: same, server: "" },
  });
  expect(screen.routed).toContain("cancelAgent home");
  expect(screen.routed).not.toContain("cancelAgent srv-far");

  screen.routed.length = 0;
  void screen.tab.run(retireMission, { input: { project: "mission", slug: "home-one" } });
  await expect.poll(() => screen.routed).toContain("cancelAgent home");
  expect(screen.routed).not.toContain("cancelAgent srv-far");
  screen.leadsNow({ "home-one": "idle" });
  await expect.poll(() => screen.asked).toContain("retire mission/home-one");
});

test("a far doer still opens on its mission's page when this daemon has an agent of its id", async () => {
  const screen = await open("/m/mission/far-one");
  await expect.poll(() => document.body.textContent).toContain("The far lead.");
  await expect.poll(() => screen.tab.controller(homes).get()[same]).toBe("srv-far");

  await screen.go("/m/mission/home-one");
  await expect.poll(screen.chat).toContain("From home.");
});

test("an old link to a far agent without its server opens it on its host", async () => {
  const screen = await open("/agents/far-far-one");
  await expect.poll(() => document.body.textContent).toContain("The far lead.");
});

// The daemon beside home, linked as a host too: the same agents, here and far.

/** The tab's store as a build before kept it (release 17): a message not sent, for the agent on that host. */
const storeSend = (text: string, server?: string, files: object[] = []) =>
  sessionStorage.setItem(
    "mission.pending-sends",
    JSON.stringify([
      {
        ...{ id: "mission-human-0b6c3f0e-5a1d-4c55-9f3a-2d8e7b1c4a91", agent: same, server, at: 1 },
        ...{ queue: false, command: false, text, images: [], files, uncertain: false },
      },
    ]),
  );

const press = async (name: string) => {
  const row = document.querySelector("[data-outgoing]");
  const button = [...(row?.querySelectorAll("button") ?? [])].find((one) =>
    `${one.textContent} ${one.ariaLabel}`.includes(name),
  );
  if (!button) throw new Error(`no ${name} on the message`);
  await act(async () => button.click());
};

test("a message kept for this machine's agent by its link shows after an update, and goes to that agent once", async () => {
  storeSend("Kept words", "srv-far");
  const screen = await open("/m/mission/home-one", { beside: true });
  await expect.poll(screen.chat).toContain("From home.");
  await expect.poll(screen.chat).toContain("Kept words");

  await press("Send again");
  await expect.poll(() => screen.sends).toEqual([`${same} home: Kept words`]);
  expect(screen.messages).toEqual([]);
  expect(screen.chat()).not.toContain("Its server is not");
});

test("a kept message whose server is another machine shows after an update, is not sent here, and can be edited", async () => {
  storeSend("Kept words", "srv-far");
  const screen = await open("/m/mission/home-one");
  await expect.poll(screen.chat).toContain("From home.");
  await expect.poll(screen.chat).toContain("Kept words");

  await press("Send again");
  await expect.poll(screen.chat).toContain("Its server is not the one it was written for.");
  expect([...screen.sends, ...screen.messages]).toEqual([]);

  await press("Edit");
  await expect.poll(() => screen.box().value).toBe("Kept words");
});

test("this machine's agent has one chat by its page here and by its link: one follow, one box, one server", async () => {
  const screen = await open(home, { beside: true });
  await expect.poll(screen.chat).toContain("From home.");
  await userEvent.fill(screen.box(), "Half a thought");
  const follows = () => screen.follows.filter((one) => one.startsWith(same));
  const before = follows().length;

  await screen.go(far);
  await expect.poll(screen.chat).toContain("From home.");
  expect(screen.box().value).toBe("Half a thought");
  await screen.say("One agent");
  await expect.poll(() => screen.sends).toEqual([`${same} home: One agent`]);
  expect(follows().slice(before)).not.toContain(`${same} srv-far`);
  expect(screen.tab.controller(homes).get()[same]).toBeUndefined();
});

test("a kept message's file, up by the link, goes with it from the box after Edit", async () => {
  const file = {
    type: "uploaded_file",
    id: "f1",
    fileName: "a.txt",
    mimeType: "text/plain",
    size: 3,
    path: "/up/a.txt",
  };
  storeSend("With a file", "srv-far", [
    { id: "f1", name: "a.txt", size: 3, mimeType: "text/plain", server: "srv-far", file },
  ]);
  const took: unknown[] = [];
  const screen = await open(home, {
    beside: true,
    calls: { sendAgentMessage: (args) => void took.push(args) },
  });
  await expect.poll(screen.chat).toContain("With a file");

  await press("Edit");
  await expect.poll(() => screen.box().value).toBe("With a file");
  await userEvent.type(screen.box(), "{Enter}");
  await expect.poll(() => JSON.stringify(took)).toContain("/up/a.txt");
  expect(screen.routed).toContain("sendAgentMessage home");
});
