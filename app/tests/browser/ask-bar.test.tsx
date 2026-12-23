import { act } from "react";
import { expect, test } from "vite-plus/test";

import { pictures } from "@/paseo/feed";

import { answeredAt, click, leg, mission, openMission } from "./mission-screen";

// The ask in the chat (b-ask-chat: the human could not find an ask from the chat view): over the composer, one line a
// leg that waits on the human; it opens to the question and a box; answered, it says it waits on the lead.

/** The one element `selector` names in `within`; none is a failure. */
const one = <T extends Element = HTMLElement>(within: ParentNode, selector: string) => {
  const found = within.querySelector<T>(selector);
  if (!found) throw new Error(`no ${selector}`);

  return found;
};

test("over the composer, one line an ask; it opens to the question and its box; answered, it waits on the lead", async () => {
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
  expect(one(line("logo"), "summary").textContent).toBe("logo waits on you · Answer");
  const composer = one(element, "[data-chat-pane] [data-composer]");
  expect(bar.compareDocumentPosition(composer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(bar.checkVisibility()).toBe(true);
  // flat: a rule over it, no card
  expect(getComputedStyle(bar).borderTopWidth).toBe("1px");
  expect(getComputedStyle(line("logo")).borderTopLeftRadius).toBe("0px");
  // no working line over the box (no turn, no sub-agents): the room for one under the asks is kept all the same, so the
  // line coming later moves nothing (b-foot-line, b-jobs-shift)
  expect(element.querySelector("[data-chat-pane] [data-work-line]")?.childElementCount).toBe(0);
  expect(getComputedStyle(one(element, "[data-chat-pane] [data-over-box]")).paddingBottom).toBe(
    "24px",
  );
  expect(bar.parentElement?.hasAttribute("data-over-box")).toBe(true);

  // a tap opens the question and the box to answer it
  await click(one(line("logo"), "summary"));
  expect(one(line("logo"), "[data-ask-text]").textContent).toContain("Which logo?");
  const box = one<HTMLTextAreaElement>(line("logo"), "textarea[aria-label='Answer logo']");
  box.value = "The round one";
  await act(async () => box.form?.requestSubmit());

  // answered: the leg keeps it; the line says Answered at its right end, and the box stays to answer again (b-answered)
  await expect.poll(() => answers).toEqual(["logo: The round one"]);
  await expect
    .poll(() => line("logo").querySelector("[data-answered]")?.textContent)
    .toBe("Answered, waits on the lead");
  expect(one(line("logo"), "summary").textContent).toBe("logo waits on the leadAnswered");
  const mark = one(line("logo"), "summary [data-answered-mark]");
  const chevron = mark.nextElementSibling;
  expect(chevron?.tagName.toLowerCase()).toBe("svg");
  expect(
    one(line("logo"), "summary").getBoundingClientRect().right - mark.getBoundingClientRect().right,
  ).toBeLessThan(48);
  expect(one<HTMLTextAreaElement>(line("logo"), "textarea").placeholder).toBe("Answer again");
  // answered is not red (red means it waits on you): a quiet check and a muted name; the open ask stays red
  const tone = (name: string) => {
    const said = one(line(name), "summary [data-ask-leg]");
    return [
      said.dataset.askLeg,
      getComputedStyle(said).color,
      said.querySelector("svg.lucide-check") !== null,
    ];
  };
  const muted = getComputedStyle(one(line("logo"), "summary")).color;
  expect(tone("logo")).toEqual(["answered", muted, true]);
  expect(tone("name")[0]).toBe("open");
  expect(tone("name")[1]).not.toBe(muted);
  expect(tone("name")[2]).toBe(false);
  // the answer under the question, labelled
  expect(one(line("logo"), "[data-answer-said] dt").textContent).toBe("Answer");
  expect(one(line("logo"), "[data-answer-said] dd").textContent).toBe("The round one");
  expect(one(line("name"), "summary").textContent).toBe("name waits on you · Answer");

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
  expect(one(line("logo"), "summary").textContent).toBe("logo waits on the leadAnswered");
  expect(one(line("name"), "summary").textContent).toBe("name waits on you · Answer");
  await click(one(line("logo"), "summary"));
  expect(one(line("logo"), "[data-answered]").textContent).toBe("Answered, waits on the lead");
  expect(one<HTMLTextAreaElement>(line("logo"), "textarea").placeholder).toBe("Answer again");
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

test("no ask: no bar over the composer", async () => {
  const { element, close } = await openMission("/m/mission/calm", {
    missions: [mission("calm", [leg("build", "now")])],
    leads: { calm: "idle" },
  });
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-composer]"), { timeout: 10_000 })
    .not.toBeNull();
  expect(element.querySelector("[data-ask-bar]")).toBeNull();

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
  const summary = (name: string) => one(line(name), "summary").textContent;
  const send = async (name: string, text: string) => {
    const box = one<HTMLTextAreaElement>(line(name), "textarea");
    box.value = text;
    await act(async () => box.form?.requestSubmit());
  };

  // one open at a time: opening the next shuts the one before, so the bar stays short
  await click(one(line("logo"), "summary"));
  await click(one(line("name"), "summary"));
  expect(one<HTMLDetailsElement>(line("logo"), "details").open).toBe(false);
  expect(one<HTMLDetailsElement>(line("name"), "details").open).toBe(true);

  // the send fails (the lead is out of reach): the answer is on the leg, so the ledger says answered; this tab keeps
  // the ask open, its box and why, for a second try (b-answered, hold 1)
  await send("name", "The short one, unsent");
  await expect.poll(() => line("name").textContent).toContain("not sent");
  await expect
    .poll(
      () =>
        write
          .get()
          .find((m) => m.slug === "app")
          ?.legs.find((l) => l.leg === "name")?.answered,
    )
    .toBe(answeredAt);
  expect(line("name").querySelector("textarea")).not.toBeNull();
  expect(line("name").querySelector("[data-answered]")).toBeNull();
  expect(summary("name")).toBe("name waits on you · Answer");
  // the second try goes: answered
  await send("name", "The short one");
  await expect.poll(() => summary("name")).toBe("name waits on the leadAnswered");

  // answered, then the leg asked again (a new since): its box comes back
  await click(one(line("logo"), "summary"));
  await send("logo", "The round one");
  await expect.poll(() => summary("logo")).toBe("logo waits on the leadAnswered");
  // asked again: a new since, and the server's answered gone with it (hold 3): a new ask, not answered
  const again = leg("logo", "ask", "Which logo, now the name is in?", {
    since: "2026-12-12T10:00:00Z",
  });
  await act(async () => write.set(mission("app", [again, leg("name", "ask", "Which name?")])));
  await expect.poll(() => summary("logo")).toBe("logo waits on you · Answer");
  expect(line("logo").querySelector("textarea")).not.toBeNull();
  expect(line("logo").querySelector("[data-answered-mark]")).toBeNull();
  // and red again
  expect(one(line("logo"), "summary [data-ask-leg]").dataset.askLeg).toBe("open");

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
    await click(one(line, "summary"));
    const box = one<HTMLTextAreaElement>(line, "textarea");
    box.value = "The round one";
    await act(async () => box.form?.requestSubmit());
    await expect.poll(() => line.querySelector("[data-answered]")).not.toBeNull();

    const text = "Answer to ask logo (on the leg as a human: note): The round one";
    expect(screen.routed).toContain("sendAgentMessage srv-far");
    expect({ sent, remaining: drafts.get()[agent] }).toEqual({
      sent: [[agent, text, { images: [], activeTurnBehavior: "steer" }]],
      remaining: [image],
    });
    expect(pane.querySelector("[data-composer] [data-picture]")).not.toBeNull();
  } finally {
    await screen.close();
  }
});
