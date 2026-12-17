import { act } from "react";
import { expect, test } from "vite-plus/test";

import { lines, type Line } from "@/paseo/feed";
import { launch } from "@/paseo/plugins";

import genui from "./genui/client.bundle.txt?raw";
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

test.each(["acknowledged", "unconfirmed"])(
  "a linked GenUI reply keeps streaming through one %s steering send",
  async (delivery) => {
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
        input: [{ id: "genui", clientBundle: genui, clientBundleHash: "0acb71c6" }],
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
      expect(send.disabled).toBe(true);
      const waiting = field.value;
      await act(async () => field.form?.requestSubmit());

      if (delivery === "acknowledged") ack.resolve();
      else ack.reject(new Error("No reply from the linked daemon"));
      await expect.poll(() => send.disabled).toBe(false);

      write.set(reply(3));
      await expect.poll(buttons).toEqual(expect.arrayContaining(labels));

      expect(send.isConnected).toBe(true);
      expect(attempts).toEqual([[agent, draft, { images: [], activeTurnBehavior: "steer" }]]);
      expect(screen.routed.filter((call) => call.startsWith("sendAgentMessage "))).toEqual([
        "sendAgentMessage srv-far",
      ]);
      expect(screen.sends).toEqual([]);
      expect(screen.stopped).toEqual([]);

      const alert = pane.querySelector("[data-composer] [role=alert]");
      expect(field.isConnected).toBe(true);
      expect(waiting).toBe(draft);
      if (delivery === "acknowledged") {
        expect(field.value).toBe("");
        expect(alert).toBeNull();
      } else {
        expect(field.value).toBe(draft);
        expect(alert?.textContent).toContain("Delivery unconfirmed");
        expect(alert?.textContent).toContain("No reply");
      }
    } finally {
      ack.resolve();
      await screen.close();
    }
  },
);
