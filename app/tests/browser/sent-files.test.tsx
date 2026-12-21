import { expect, test } from "vite-plus/test";

import { leg, mission, openMission } from "./mission-screen";

// The human, 12-21: "when we send a message with file upload, when it's sent, we expect to see indicator of a file
// upload as well". A sent message shows one chip for each file it carried, under the human's bubble.

const file = (id: string, fileName: string, mimeType: string) => ({
  id,
  fileName,
  mimeType,
  size: 10,
  path: `/uploads/${id}`,
});

const openChat = (items: Record<string, unknown>[]) =>
  openMission("/m/mission/design", {
    missions: [mission("design", [leg("build", "now")])],
    leads: { design: "running" },
    timelines: {
      "lead-design": items.map((item, at) => ({
        seqStart: at + 1,
        timestamp: "2026-12-21T00:00:00Z",
        item,
      })),
    },
  });

test("a sent message shows a chip for each file it carried; a plain message shows none", async () => {
  const long = `${"report-".repeat(20)}final.pdf`;
  const screen = await openChat([
    {
      type: "user_message",
      text: "Look at these",
      messageId: "u1",
      images: [
        file("f1", "shot.png", "image/png"),
        file("f2", long, "application/pdf"),
        file("f3", "", "image/jpeg"),
        file("f4", "", "text/plain"),
      ],
    },
    { type: "user_message", text: "Plain words", messageId: "u2" },
  ]);

  try {
    const chips = () => [...screen.element.querySelectorAll("[data-sent-file]")];
    await expect.poll(() => chips().length).toBe(4);

    expect(chips().map((one) => one.getAttribute("aria-label"))).toEqual([
      "Attached: shot.png",
      `Attached: ${long}`,
      "Attached: image",
      "Attached: file",
    ]);
    expect(chips().map((one) => one.getAttribute("data-sent-file"))).toEqual([
      "image",
      "file",
      "image",
      "file",
    ]);

    const plain = [...screen.element.querySelectorAll("[data-said]")].find(
      (one) => one.textContent === "Plain words",
    );
    expect(plain?.closest("[data-you]")?.querySelector("[data-sent-file]")).toBeNull();
  } finally {
    await screen.close();
  }
});
