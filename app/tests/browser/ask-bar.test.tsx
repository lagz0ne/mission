import { act } from "react";
import { expect, test } from "vite-plus/test";

import { agents } from "@/paseo/contract";
import { pictures } from "@/paseo/feed";
import { foldGroup } from "@/shell/state";

import { answeredAt, click, leg, mission, openMission } from "./mission-screen";

// The ask in the chat (b-ask-chat: the human could not find an ask from the chat view): over the composer, one line a
// leg that waits on the human; it opens to the question and a box; answered, it says it waits on the lead.

/** The one element `selector` names in `within`; none is a failure. */
const one = <T extends Element = HTMLElement>(within: ParentNode, selector: string) => {
  const found = within.querySelector<T>(selector);
  if (!found) throw new Error(`no ${selector}`);

  return found;
};

/** The answer follows the scrollable controls and stays in the chat column. */
const panel = (chip: Element) => {
  const id = one(chip, "button").getAttribute("aria-controls");
  const found = id && document.getElementById(id);
  if (!found) throw new Error("missing answer panel");
  return found;
};

test("over the composer, one chip per ask; it opens to the question and its box; answered, it waits on the lead", async () => {
  const { element, answers, close } = await openMission("/m/mission/app", {
    missions: [
      mission("app", [
        leg("plan", "done"),
        leg("logo", "ask", "Which logo? I pick the round one."),
        leg("name", "ask", "Which name?"),
      ]),
    ],
    leads: { app: "idle" },
  });
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-ask-bar]"), { timeout: 10_000 })
    .not.toBeNull();
  const bar = one(element, "[data-chat-pane] [data-ask-bar]");
  const line = (name: string) => one(bar, `[data-ask='${name}']`);

  // one line a leg, each says it waits on you; over the composer, in sight on a phone
  const legs = [...bar.querySelectorAll("[data-ask]")].map((each) => each.getAttribute("data-ask"));
  expect(legs).toEqual(["logo", "name"]);
  expect(one(line("logo"), "button").textContent).toBe("logo waits on you · Answer");
  const composer = one(element, "[data-chat-pane] [data-composer]");
  expect(bar.compareDocumentPosition(composer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(bar.checkVisibility()).toBe(true);
  const rail = one(element, "[data-chat-items]");
  expect(rail.contains(bar)).toBe(true);
  expect(rail.contains(panel(line("logo")))).toBe(false);
  expect(getComputedStyle(one(line("logo"), "button")).borderTopWidth).toBe("1px");
  expect(panel(line("logo")).hidden).toBe(true);
  expect(rail.querySelector("[data-working]")).toBeNull();
  expect(getComputedStyle(one(element, "[data-chat-pane] [data-over-box]")).paddingBottom).toBe(
    "0px",
  );
  expect(bar.closest("[data-over-box]")).not.toBeNull();

  // a tap opens the question and the box to answer it
  await click(one(line("logo"), "button"));
  expect(one(panel(line("logo")), "[data-ask-text]").textContent).toContain("Which logo?");
  const box = one<HTMLTextAreaElement>(panel(line("logo")), "textarea[aria-label='Answer logo']");
  box.value = "The round one";
  await act(async () => box.form?.requestSubmit());

  // answered: the leg keeps it; the line says Answered at its right end, and the box stays to answer again (b-answered)
  await expect.poll(() => answers).toEqual(["logo: The round one"]);
  await expect
    .poll(() => panel(line("logo")).querySelector("[data-answered]")?.textContent)
    .toBe("Answered, waits on the lead");
  expect(one(line("logo"), "button").textContent).toBe("logo waits on the leadAnswered");
  const mark = one(line("logo"), "button [data-answered-mark]");
  const chevron = mark.nextElementSibling;
  expect(chevron?.tagName.toLowerCase()).toBe("svg");
  expect(
    one(line("logo"), "button").getBoundingClientRect().right - mark.getBoundingClientRect().right,
  ).toBeLessThan(48);
  expect(one<HTMLTextAreaElement>(panel(line("logo")), "textarea").placeholder).toBe(
    "Answer again",
  );
  // answered is not red (red means it waits on you): a quiet check and a muted name; the open ask stays red
  const tone = (name: string) => {
    const said = one(line(name), "button [data-ask-leg]");
    return [
      said.dataset.askLeg,
      getComputedStyle(said).color,
      said.querySelector("svg.lucide-check") !== null,
    ];
  };
  const muted = getComputedStyle(one(line("logo"), "button")).color;
  expect(tone("logo")).toEqual(["answered", muted, true]);
  expect(tone("name")[0]).toBe("open");
  expect(tone("name")[1]).not.toBe(muted);
  expect(tone("name")[2]).toBe(false);
  // the answer under the question, labelled
  expect(one(panel(line("logo")), "[data-answer-said] dt").textContent).toBe("Answer");
  expect(one(panel(line("logo")), "[data-answer-said] dd").textContent).toBe("The round one");
  expect(one(line("name"), "button").textContent).toBe("name waits on you · Answer");

  await close();
});

test("after a reload or on another device: the leg's answered alone says Answered; it stays, and leaves the red count", async () => {
  // a fresh tab: nothing answered here; the ledger has the answer (by the chat or another lead), so the board says it
  const { element, close } = await openMission("/m/mission/app", {
    missions: [
      mission("app", [
        leg("logo", "ask", "Which logo?", { answered: answeredAt }),
        leg("name", "ask", "Which name?"),
      ]),
    ],
    leads: { app: "idle" },
    brief: "first",
  });
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-ask-bar]"), { timeout: 10_000 })
    .not.toBeNull();
  const line = (name: string) =>
    one(element, `[data-chat-pane] [data-ask-bar] [data-ask='${name}']`);

  // Answered at the right end, and still in the bar: it opens to its box, to answer again (hold 2)
  expect(one(line("logo"), "button").textContent).toBe("logo waits on the leadAnswered");
  expect(one(line("name"), "button").textContent).toBe("name waits on you · Answer");
  await click(one(line("logo"), "button"));
  expect(one(panel(line("logo")), "[data-answered]").textContent).toBe(
    "Answered, waits on the lead",
  );
  expect(one<HTMLTextAreaElement>(panel(line("logo")), "textarea").placeholder).toBe(
    "Answer again",
  );
  // the red count: only the open ask
  await expect.poll(() => element.querySelector("[data-strip-asks]")?.textContent).toBe("1");

  await close();
});

test("red means it waits on you: a mission whose asks are all answered is not red in the menu; in Blockers, an answered ask is quiet", async () => {
  const { element, close } = await openMission("/m/mission/app", {
    missions: [
      mission("app", [
        leg("logo", "ask", "Which logo?", { answered: answeredAt }),
        leg("name", "ask", "Which name?"),
      ]),
      mission("calm", [leg("tone", "ask", "Which tone?", { answered: answeredAt })]),
    ],
    leads: { app: "idle", calm: "idle" },
    brief: "first",
  });
  const row = (slug: string) =>
    element.querySelector(`[aria-label='Missions menu'] [data-lead-of='${slug}']`);
  await expect.poll(() => row("calm"), { timeout: 10_000 }).not.toBeNull();
  // one ask open: red; every ask answered: not red, as a mission at work
  expect(row("app")?.className).toContain("text-signal-text");
  expect(row("calm")?.className).not.toContain("text-signal-text");
  expect(row("calm")?.className).toContain("text-foreground");
  // Blockers in the brief: the answered ask has a quiet check and a muted name; the open one stays red
  const blocker = (name: string) =>
    one(element, `section[aria-label='Blockers'] [data-ask='${name}'] [data-ask-leg]`);
  await expect.poll(() => blocker("logo").dataset.askLeg).toBe("answered");
  expect(blocker("logo").querySelector("svg.lucide-check")).not.toBeNull();
  expect(blocker("name").dataset.askLeg).toBe("open");
  expect(blocker("name").className).toContain("text-signal-text");

  await close();
});

test("answered, then a send of it fails: it waits on you again, red in the menu", async () => {
  const { element, close } = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("tone", "ask", "Which tone?", { answered: answeredAt })])],
    leads: { calm: "idle" },
    brief: "first",
  });
  const row = () => element.querySelector("[aria-label='Missions menu'] [data-lead-of='calm']");
  const box = () =>
    one<HTMLTextAreaElement>(element, "section[aria-label='Blockers'] [data-ask='tone'] textarea");
  await expect.poll(() => row(), { timeout: 10_000 }).not.toBeNull();
  expect(row()?.className).not.toContain("text-signal-text");
  // a text that ends "unsent" fails, as a lead out of reach
  box().value = "The warm one, unsent";
  await act(async () => box().form?.requestSubmit());
  await expect.poll(() => row()?.className).toContain("text-signal-text");

  await close();
});

test("an answer moves the leg back to its doer, then its send fails: the ask stays in each place, says why, and goes once it is sent", async () => {
  const given = {
    missions: [
      mission("app", [leg("logo", "ask", "Which logo?"), leg("build", "now")]),
      mission("calm", [leg("tone", "now")]),
    ],
    leads: { app: "idle", calm: "idle" },
    brief: "first" as const,
    answerMoves: "Make the logo",
  };
  const { element, router, write, answers, close } = await openMission("/m/mission/app", given);
  const row = () => element.querySelector("[aria-label='Missions menu'] [data-lead-of='app']");
  const blocker = () => element.querySelector("section[aria-label='Blockers'] [data-ask='logo']");
  const send = async (within: ParentNode, text: string) => {
    const box = one<HTMLTextAreaElement>(within, "textarea");
    box.value = text;
    await act(async () => box.form?.requestSubmit());
  };
  await expect.poll(blocker, { timeout: 10_000 }).not.toBeNull();

  // a text that ends "unsent" fails, as a lead out of reach; the leg is with its doer by then
  await send(one(element, "section[aria-label='Blockers']"), "The round one, unsent");
  const state = () => write.get().find((m) => m.slug === "app")?.legs[0]?.state;
  await expect.poll(state).toBe("now");
  await expect.poll(() => blocker()?.textContent).toContain("On the leg; not sent");
  expect(blocker()?.textContent).toContain("Which logo?");
  expect(one<HTMLTextAreaElement>(blocker() ?? element, "textarea").value).toBe(
    "The round one, unsent",
  );
  // over the composer and in the menu it waits on the human too
  expect(element.querySelector("[data-ask-bar] [data-ask='logo'] button")?.textContent).toBe(
    "logo waits on you · Answer",
  );
  expect(row()?.className).toContain("text-signal-text");

  // left and opened again after the send failed: the same ask, and why
  await act(async () => router.navigate({ to: "/" }));
  await expect.poll(blocker).toBeNull();
  await act(async () => router.history.push("/m/mission/app"));
  await expect.poll(() => blocker()?.textContent).toContain("On the leg; not sent");

  // the second try goes: the ask leaves
  await send(blocker() ?? element, "The round one");
  await expect.poll(blocker).toBeNull();
  await expect.poll(() => row()?.className).not.toContain("text-signal-text");
  expect(answers).toEqual(["logo: The round one, unsent", "logo: The round one"]);

  await close();
});

test("no ask: no bar over the composer", async () => {
  const { element, close } = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")])],
    leads: { calm: "idle" },
  });
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-composer]"), { timeout: 10_000 })
    .not.toBeNull();
  expect(element.querySelector("[data-ask-bar]")).toBeNull();
  expect(one(element, "[data-over-box]").checkVisibility()).toBe(false);

  await close();
});

test("one ask open at a time; a send that fails keeps its box and says why; the leg asked again has its box again", async () => {
  const { element, write, close } = await openMission("/m/mission/app", {
    missions: [
      mission("app", [leg("logo", "ask", "Which logo?"), leg("name", "ask", "Which name?")]),
    ],
    leads: { app: "idle" },
  });
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-ask-bar]"), { timeout: 10_000 })
    .not.toBeNull();
  const line = (name: string) =>
    one(element, `[data-chat-pane] [data-ask-bar] [data-ask='${name}']`);
  const summary = (name: string) => one(line(name), "button").textContent;
  const send = async (name: string, text: string) => {
    const box = one<HTMLTextAreaElement>(panel(line(name)), "textarea");
    box.value = text;
    await act(async () => box.form?.requestSubmit());
  };

  // one open at a time: opening the next shuts the one before, so the bar stays short
  await click(one(line("logo"), "button"));
  await click(one(line("name"), "button"));
  expect(panel(line("logo")).hidden).toBe(true);
  expect(panel(line("name")).hidden).toBe(false);

  // the send fails (the lead is out of reach): the answer is on the leg, so the ledger says answered; this tab keeps
  // the ask open, its box and why, for a second try (b-answered, hold 1)
  await send("name", "The short one, unsent");
  await expect.poll(() => panel(line("name")).textContent).toContain("not sent");
  await expect
    .poll(
      () =>
        write
          .get()
          .find((m) => m.slug === "app")
          ?.legs.find((l) => l.leg === "name")?.answered,
    )
    .toBe(answeredAt);
  expect(panel(line("name")).querySelector("textarea")).not.toBeNull();
  expect(panel(line("name")).querySelector("[data-answered]")).toBeNull();
  expect(summary("name")).toBe("name waits on you · Answer");
  // the second try goes: answered
  await send("name", "The short one");
  await expect.poll(() => summary("name")).toBe("name waits on the leadAnswered");

  // answered, then the leg asked again (a new since): its box comes back
  await click(one(line("logo"), "button"));
  await send("logo", "The round one");
  await expect.poll(() => summary("logo")).toBe("logo waits on the leadAnswered");
  // asked again: a new since, and the server's answered gone with it (hold 3): a new ask, not answered
  const again = leg("logo", "ask", "Which logo, now the name is in?", {
    since: "2026-12-12T10:00:00Z",
  });
  await act(async () => write.set(mission("app", [again, leg("name", "ask", "Which name?")])));
  await expect.poll(() => summary("logo")).toBe("logo waits on you · Answer");
  expect(panel(line("logo")).querySelector("textarea")).not.toBeNull();
  expect(line("logo").querySelector("[data-answered-mark]")).toBeNull();
  // and red again
  expect(one(line("logo"), "button [data-ask-leg]").dataset.askLeg).toBe("open");

  await close();
});

test("an answer to a linked lead leaves composer attachments out of the answer and ready for the draft", async () => {
  const sent: unknown[] = [];
  const screen = await openMission("/m/mission/app", {
    missions: [mission("app", [leg("logo", "ask", "Which logo?")])],
    farLeads: { app: "running" },
    calls: {
      sendAgentMessage: (args) => {
        sent.push(args);
        return undefined;
      },
    },
  });
  try {
    const agent = "far-app";
    const image = { mimeType: "image/png", data: "iVBORw0KGgo=" };
    const drafts = screen.tab.controller(pictures);
    drafts.set({ [agent]: [image] });
    const pane = screen.element;
    await expect.poll(() => pane.querySelector("[data-composer] [data-picture]")).not.toBeNull();

    const line = one(pane, "[data-ask-bar] [data-ask='logo']");
    await click(one(line, "button"));
    const box = one<HTMLTextAreaElement>(panel(line), "textarea");
    box.value = "The round one";
    await act(async () => box.form?.requestSubmit());
    await expect.poll(() => panel(line).querySelector("[data-answered]")).not.toBeNull();

    const text = "Answer to ask logo (on the leg as a human: note): The round one";
    await expect.poll(() => screen.routed).toContain("sendAgentMessage srv-far");
    expect({ sent, remaining: drafts.get()[agent] }).toEqual({
      sent: [
        [
          agent,
          text,
          {
            images: [],
            activeTurnBehavior: "steer",
            messageId: expect.stringMatching(/^mission-human-/),
          },
        ],
      ],
      remaining: [image],
    });
    expect(pane.querySelector("[data-composer] [data-picture]")).not.toBeNull();
  } finally {
    await screen.close();
  }
});

test("permission waits colour the mission and count it once, including an older doer and linked agents", async () => {
  const older = {
    slug: "pair",
    id: "old",
    status: "running",
    created: "2026-12-10T00:00:00Z",
    waits: true,
  };
  const newer = { ...older, id: "new", created: "2026-12-11T00:00:00Z", waits: false };
  const { element, tab, server, assignedNow, close } = await openMission("/m/mission/home", {
    missions: [
      mission("home", [leg("tone", "ask", "Done?", { answered: answeredAt })]),
      mission("pair", []),
      mission("far", [leg("build", "now")]),
      mission("remote", []),
      mission("both", [leg("review", "ask")]),
    ],
    leads: { home: "idle", pair: "running", both: "idle" },
    assigned: [older, newer, { ...older, slug: "both", id: "also" }],
    farLeads: { far: "idle", remote: "idle" },
    farAsks: {
      far: [
        {
          id: "ask",
          provider: "claude",
          kind: "tool",
          name: "Edit",
          title: "Review edit",
          detail: { type: "edit" },
        },
      ],
    },
    // The far copy of the local doer is behind. Its old permission cannot keep the row red.
    farAssigned: [
      { ...older, slug: "remote", id: "remote-old" },
      { ...newer, waits: true },
    ],
  });

  const row = (slug: string) =>
    element.querySelector(`[aria-label='Missions menu'] [data-lead-of='${slug}']`);
  const red = (slug: string) => row(slug)?.classList.contains("text-signal-text");
  const count = () =>
    element.querySelector("[data-group-of=mission] [data-count=waiting] > span")?.textContent;

  try {
    await expect.poll(() => red("home")).toBe(false);
    for (const slug of ["pair", "far", "remote", "both"]) {
      await expect.poll(() => red(slug)).toBe(true);
      expect(row(slug)?.textContent).toContain("waits on you");
    }

    const lead = server.resolve(agents.of({ id: "lead-home" })).get();
    const doer = server.resolve(agents.of({ id: "old" })).get();
    if (!lead || !doer) throw new Error("missing test pair");
    server.controller(agents).set({ ...lead, asks: doer.asks });
    await expect.poll(() => red("home")).toBe(true);

    await tab.run(foldGroup, {
      input: { project: "mission", folded: true, projects: ["mission"] },
    });
    await expect.poll(count).toBe("5");
    assignedNow([newer]);
    await expect.poll(count).toBe("3");
    await expect.poll(() => red("home")).toBe(false);
  } finally {
    await tab.run(foldGroup, {
      input: { project: "mission", folded: false, projects: ["mission"] },
    });
    await close();
  }
});

test("a linked permission clears on answer and a disconnected host cannot keep the menu red", async () => {
  const doer = {
    slug: "remote",
    id: "far-doer",
    status: "running",
    created: "2026-12-10T00:00:00Z",
    waits: true,
  };
  const { element, tab, farAssignedNow, farOut, close } = await openMission("/m/mission/home", {
    missions: [mission("home", [leg("work", "now")]), mission("remote", [])],
    leads: { home: "idle" },
    farAssigned: [doer],
  });

  const red = () =>
    element.querySelector("[data-lead-of=remote]")?.classList.contains("text-signal-text");
  // the row's waiting number: a zero stays in its place, faded (menu-groups.tsx Count)
  const waiting = () => element.querySelector("[data-group-of=mission] [data-count=waiting]");
  const count = () => waiting()?.querySelector("span")?.textContent;
  const fold = (folded: boolean) =>
    tab.run(foldGroup, { input: { project: "mission", folded, projects: ["mission"] } });

  try {
    await expect.poll(red).toBe(true);
    await expect.poll(count).toBe("1");
    farAssignedNow([{ ...doer, waits: false }]);
    await expect.poll(red).toBe(false);
    await expect.poll(count).toBe("0");
    expect(waiting()?.hasAttribute("data-zero")).toBe(true);

    farAssignedNow([doer]);
    await expect.poll(red).toBe(true);
    fold(true);
    await expect.poll(count).toBe("1");

    farOut();
    await expect.poll(count).toBe("0");
    fold(false);
    await expect.poll(red).toBe(false);
  } finally {
    fold(false);
    await close();
  }
});
