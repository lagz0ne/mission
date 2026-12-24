import { use, useDeferredValue } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";

import { chatPage } from "./chat-page";

test("a chat's newest rows can paint for several frames before its deferred first page", async () => {
  const history = Promise.withResolvers<void>();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    history.resolve();
    root.unmount();
    host.remove();
  });

  function Rows() {
    const ready = useDeferredValue(true, false);
    if (ready) use(history.promise);

    return (
      <div data-chat-column>
        {ready && <div data-at="541">First</div>}
        <div data-at="600">Newest</div>
      </div>
    );
  }

  root.render(<Rows />);
  await expect.poll(() => host.textContent).toBe("Newest");
  let settled = false;
  const page = chatPage(host, 541).then(() => {
    settled = true;
  });

  for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame);
  expect(settled).toBe(false);
  history.resolve();
  await page;
  expect(host.textContent).toBe("FirstNewest");
});
