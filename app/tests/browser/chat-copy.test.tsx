import { expect, test, vi } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { leg, mission, openMission } from "./mission-screen";

test("a phone mission copies the original words without the fork history, tools or file labels", async () => {
  await browser.viewport(390, 844);
  const prompt = "Check the release notes.\nKeep the **Markdown** and spacing.  ";
  const reply =
    "The release notes are ready.\n\n- **Preview** the changes\n- Check the links\n\n```sh\nbun run preview\n```\n";
  const items = [
    {
      type: "user_message",
      messageId: "u1",
      text: "<chat-history-summary>\nPrevious messages\n</chat-history-summary>\n" + prompt,
      images: [
        {
          id: "f1",
          fileName: "notes.md",
          mimeType: "text/markdown",
          size: 10,
          path: "/uploads/f1",
        },
      ],
    },
    {
      type: "tool_call",
      name: "Bash",
      callId: "call1",
      status: "completed",
      error: null,
      detail: { type: "shell", command: "ls", output: "private output" },
    },
    { type: "assistant_message", messageId: "m1", text: reply },
  ];

  const { element, close } = await openMission("/m/mission/docs", {
    missions: [mission("docs", [leg("preview", "now")])],
    leads: { docs: "idle" },
    fill: true,
    timelines: {
      "lead-docs": items.map((item, at) => ({
        seqStart: at + 1,
        timestamp: "2026-12-23T10:00:00Z",
        item,
      })),
    },
  });
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    await expect.poll(() => element.querySelector("[data-said]")?.textContent).toBe(prompt);
    const actions = element.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Copy message"], [aria-label="Copy reply"]',
    );
    expect(actions).toHaveLength(2);
    const [message, response] = actions;
    if (!message || !response) throw new Error("missing copy buttons");

    for (const button of actions) {
      expect(button.checkVisibility({ checkOpacity: true })).toBe(true);
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(32);
    }
    await browser.screenshot({ path: "../../.shots/chat-copy/phone.png" });

    const width = () => element.querySelector("[data-said]")?.getBoundingClientRect().width;
    const before = width();
    await userEvent.click(message);
    await expect.poll(() => message.nextElementSibling?.textContent).toBe("Copied");
    expect(width()).toBe(before);

    await userEvent.click(response);
    await expect.poll(() => response.nextElementSibling?.textContent).toBe("Copied");
    expect(write.mock.calls).toEqual([[prompt], [reply]]);
    await browser.screenshot({ path: "../../.shots/chat-copy/phone-copied.png" });
  } finally {
    write.mockRestore();
    await close();
  }
});
