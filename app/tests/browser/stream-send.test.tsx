import { act } from "react";
import { expect, test } from "vite-plus/test";

import { lines, type Line } from "@/paseo/feed";
import { launch } from "@/paseo/plugins";

import { genuis } from "./genui/bundles";
import { leg, mission, openMission } from "./mission-screen";

const agent = "far-build";
const time = "2026-12-17T12:34:00Z";
const fence = "```";
const draft = "Keep the current turn running.";

// The same reply grows across a send attempt. Exercise the shipped plugin's renderer with the line still streaming.
const labels = ["First update", "Still running", "Finished"];

function reply(count: number): Line {
  const text = labels
    .slice(0, count)
    .map((label) => [fence + "ui", `Card("Progress", [Button("${label}")])`, fence].join("\n"))
    .join("\n\n");
  return {
    agent,
    id: "1",
    at: 1,
    time,
    phase: count === labels.length ? "complete" : "streaming",
    item: { type: "assistant_message", text, messageId: "m1" },
  };
}

async function restoreOriginal(alert: HTMLElement | null, field: HTMLTextAreaElement) {
  if (!alert) throw new Error("The unconfirmed message has no alert");
  expect(alert.innerText).toContain("Could not confirm");
  expect(alert.querySelector<HTMLElement>("p")?.title).toContain("No reply");
  expect(alert.closest<HTMLElement>("[data-outgoing]")?.innerText).toContain(draft);

  const restore = alert.querySelector<HTMLButtonElement>("[data-edit]");
  if (!restore) throw new Error("No way to recover the original message");
  await act(async () => restore.click());
  await expect.poll(() => field.value).toBe(draft);
}

test.each(
  genuis.flatMap((genui) =>
    ["acknowledged", "unconfirmed"].map((delivery) => ({
      genui,
      version: genui.version,
      delivery,
    })),
  ),
)(
  "$version: a linked GenUI reply keeps streaming through one $delivery steering send",
  async ({ genui, delivery }) => {
    const ack = Promise.withResolvers<void>();
    const attempts: unknown[] = [];
    const screen = await openMission("/m/mission/build", {
      missions: [mission("build", [leg("code", "now")])],
      farLeads: { build: "running" },
      timelines: {
        [agent]: [
          { seqStart: 1, timestamp: time, item: { type: "assistant_message", text: "Starting" } },
        ],
      },
      calls: {
        sendAgentMessage: (args) => {
          attempts.push(args);
          return ack.promise;
        },
      },
    });
    try {
      await screen.tab.run(launch, {
        input: [{ id: "genui", ...genui }],
      });
      const pane = screen.element;
      await expect.poll(() => pane.textContent).toContain("Starting");

      const write = screen.tab.controller(lines);
      const buttons = () =>
        [...pane.querySelectorAll("button, [role=button]")].map((one) => one.textContent);
      write.set(reply(1));
      await expect.poll(buttons).toContain("First update");

      const field = pane.querySelector("[data-composer] textarea");
      const send = pane.querySelector('[data-composer] button[aria-label="Send"]');
      if (!(field instanceof HTMLTextAreaElement && send instanceof HTMLButtonElement)) {
        throw new Error("The linked chat has no composer");
      }
      await act(async () => {
        field.value = draft;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => send.click());
      await expect.poll(() => attempts.length).toBe(1);

      write.set(reply(2));
      await expect.poll(buttons).toContain("Still running");
      // the message stands in the chat, on its way; the box is empty and free, and sends nothing empty
      expect(field.value).toBe("");
      const pending = () =>
        pane.querySelector<HTMLElement>("[data-chat-column] [data-outgoing]:has([data-sending])");
      expect(pending()?.checkVisibility()).toBe(true);
      expect(pending()?.innerText).toContain(draft);
      await act(async () => field.form?.requestSubmit());

      if (delivery === "acknowledged") ack.resolve();
      else ack.reject(new Error("No reply from the linked daemon"));
      await expect.poll(pending).toBeNull();

      write.set(reply(3));
      await expect.poll(buttons).toEqual(expect.arrayContaining(labels));

      const alert = pane.querySelector<HTMLElement>(
        "[data-chat-column] [data-outgoing] [role=alert]",
      );
      expect(field.isConnected).toBe(true);
      if (delivery === "acknowledged") {
        expect(field.value).toBe("");
        expect(alert).toBeNull();
      } else {
        await restoreOriginal(alert, field);
      }

      expect(send.isConnected).toBe(true);
      expect(send.disabled).toBe(false);

      expect(attempts).toEqual([
        [
          agent,
          draft,
          {
            images: [],
            activeTurnBehavior: "steer",
            messageId: expect.stringMatching(/^mission-human-/),
          },
        ],
      ]);
      expect(screen.routed.filter((call) => call.startsWith("sendAgentMessage "))).toEqual([
        "sendAgentMessage srv-far",
      ]);
      expect(screen.sends).toEqual([]);
      expect(screen.stopped).toEqual([]);
    } finally {
      ack.resolve();
      await screen.close();
    }
  },
);
