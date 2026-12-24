import { expect } from "vite-plus/test";

/** ChatRows paints the newest runs first. Wait for this page's oldest row in this chat,
 * then let the prepend paint and the scroll anchor settle before measuring or moving it. */
export async function chatPage(chat: Element, first = 1) {
  await expect
    .poll(() => chat.querySelector(`[data-chat-column] [data-at="${first}"]`))
    .not.toBeNull();
  await new Promise<void>((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  );
}
