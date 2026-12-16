import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { LeadName } from "@/board/mission-row";
import { AgentName } from "@/components/agent-name";

import "@/style.css";

// A lead's or an agent's state in the menus, by its name's colour and weight, not a dot (the human, 12-16: "get loose
// of dot (for example the leads work), most of the time it is the wrong thing to do, and it should be implicit using
// color and typography"): at work, the foreground in medium; waiting on you, the signal colour; failed, destructive;
// at rest, muted. A screen reader still hears the state. Light and dark.

/** The colour and weight a class gives, as the browser computes them. */
const styleOf = (className: string) => {
  const probe = document.createElement("span");
  probe.className = className;
  document.body.append(probe);

  const { color, fontWeight } = getComputedStyle(probe);
  probe.remove();
  return { color, fontWeight };
};

const render = async (children: React.ReactNode) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(children));

  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, close };
};

/** What a named line looks like: its colour and weight, and what a reader hears. */
const seen = (host: Element, selector: string) => {
  const one = host.querySelector(selector) ?? document.body;
  const { color, fontWeight } = getComputedStyle(one);
  return { color, fontWeight, said: one.textContent };
};

test("a mission's key says its lead's state by colour and weight, with no dot; a reader hears it", async () => {
  const { host, close } = await render(
    <>
      <LeadName slug="build" status="running" state="now" />
      <LeadName slug="review" status="idle" state="ask" />
      <LeadName slug="docs" status="idle" state="done" />
      <LeadName slug="broken" status="error" state="now" />
      <LeadName slug="plain" status="" state="now" />
    </>,
  );

  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);

    expect(seen(host, "[data-lead='running']")).toEqual({
      ...styleOf("text-foreground font-medium"),
      said: "build, lead running",
    });
    expect(seen(host, "[data-lead-of='review']")).toEqual({
      ...styleOf("text-signal font-medium"),
      said: "review, waits on you",
    });

    expect(seen(host, "[data-lead-of='docs']")).toEqual({
      ...styleOf("text-muted-foreground font-normal"),
      said: "docs",
    });
    expect(seen(host, "[data-lead='error']")).toEqual({
      ...styleOf("text-destructive font-normal"),
      said: "broken, lead error",
    });

    expect(seen(host, "[data-lead-of='plain']")).toEqual({
      ...styleOf("text-foreground font-normal"),
      said: "plain",
    });
  }
  document.documentElement.classList.remove("dark");

  // no dot, no turning ring
  expect(host.querySelector(".rounded-full, svg")).toBeNull();
  await close();
});

test("an agent's name in the chats and agents lists says its state by colour and weight, with no dot", async () => {
  const { host, close } = await render(
    <>
      <AgentName agent={{ title: "works", status: "running", attention: false }} />
      <AgentName agent={{ title: "asks", status: "idle", attention: true }} />
      <AgentName agent={{ title: "rests", status: "idle", attention: false }} />
      <AgentName agent={{ title: "", status: "error", attention: false }} />
    </>,
  );

  expect(seen(host, "[data-agent-state='running']")).toEqual({
    ...styleOf("text-foreground font-medium"),
    said: "works, working",
  });
  expect(seen(host, "[data-agent-state='attention']")).toEqual({
    ...styleOf("text-signal font-medium"),
    said: "asks, waits on you",
  });
  expect(seen(host, "[data-agent-state='idle']")).toEqual({
    ...styleOf("text-muted-foreground font-normal"),
    said: "rests",
  });
  expect(seen(host, "[data-agent-state='error']")).toEqual({
    ...styleOf("text-destructive font-normal"),
    said: "Untitled, failed",
  });
  expect(host.querySelector(".rounded-full")).toBeNull();
  await close();
});
