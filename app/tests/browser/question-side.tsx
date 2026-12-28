import { onTestFinished } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { chatLog } from "./chat-log";
import { leg, memoryStore, mission, openMission, type QuestionFiles } from "./mission-screen";

// A mission's screen on a server that keeps the human's questions, for their tests: the chat's lines, the server's files
// and the parts of the strip over the message box.

type Given = Parameters<typeof openMission>[1];
type Log = ReturnType<typeof chatLog>;

/** A chat that began an hour ago, long enough to scroll. */
export const chat = () => {
  const log = chatLog(Date.now() - 3_600_000);
  for (let at = 1; at <= 12; at++) {
    log.say(`Line ${at} of the chat, with a few more words in it.`, { turn: "t0" });
  }
  log.ends("t0");
  return log;
};

/** The server's files, from before the chat: all of it counts. */
export const kept = (): QuestionFiles => ({
  files: new Map([["since", JSON.stringify({ since: 1 })]]),
});

export const cache = "What does the cache keep after a restart?";
export const release = "When does release 48 go out?";

export async function openChat(
  log: Log,
  given: Partial<Given> = {},
  size: readonly [number, number] = [390, 844],
  path = "/m/mission/app",
) {
  await browser.viewport(...size);
  const screen = await openMission(path, {
    missions: [mission("app", [leg("menu", "now")])],
    leads: { app: "idle" },
    logs: { " lead-app": log },
    questions: kept(),
    store: memoryStore(),
    fill: true,
    ...given,
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await screen.close();
  };
  onTestFinished(close);

  const { element } = screen;
  const last = (selector: string, within: ParentNode = element) =>
    [...within.querySelectorAll<HTMLElement>(selector)].findLast((one) => one.checkVisibility());
  const chip = () => last("[data-question-chip]");
  const panel = () => last("[data-question-panel]:not([hidden])");
  const row = (words: string) =>
    [...(panel()?.querySelectorAll<HTMLElement>("[data-question-row]") ?? [])].find((one) =>
      one.textContent?.includes(words),
    );
  return {
    ...screen,
    close,
    last,
    chip,
    panel,
    row,
    /** What the chip says: whether it is a pin, and its words. */
    says: () => [chip()?.dataset.questionChip, chip()?.textContent],
    /** The rows of a list of the panel, by their words. */
    rows: (label: string) =>
      [
        ...(panel()?.querySelectorAll(
          `ol[aria-label="${label}"] [data-question-row] > button > .truncate`,
        ) ?? []),
      ].map((one) => one.textContent),
    button: (words: string, within: ParentNode | undefined = panel()) =>
      [...(within?.querySelectorAll<HTMLElement>("button") ?? [])].find(
        (one) => one.textContent?.trim() === words,
      ),
    /** The newest line of the chat reaches the tab that follows it, as Paseo sends it. */
    tell: (agent = "lead-app", type = "timeline") => {
      const entry = log.entries.at(-1);
      const event = {
        type,
        provider: "claude",
        turnId: entry?.turnId,
        item: type === "timeline" ? entry?.item : undefined,
      };
      screen.stream.get(agent)?.(
        JSON.parse(
          JSON.stringify({
            type: "agent_stream",
            payload: {
              agentId: agent,
              seq: log.state.seq,
              epoch: "e1",
              timestamp: entry?.timestamp,
              event,
            },
          }),
        ),
      );
    },
  };
}

export const wait = { timeout: 10_000 };

export const shot = async (name: string) => {
  if (!import.meta.env.VITE_SHOT) return;
  await document.fonts.ready;
  await Promise.all(
    document
      .getAnimations()
      .map((one) =>
        one.effect?.getComputedTiming().iterations === Infinity
          ? null
          : one.finished.catch(() => null),
      ),
  );
  await browser.screenshot({ path: `../../.shots/questions-${name}.png` });
};
