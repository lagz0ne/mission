import { Suspense, use } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";

import { usePainted } from "@/components/use-painted";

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

  // as ChatRows draws them: the newest first, the earlier ones after a paint, in their own Suspense
  function Earlier() {
    use(history.promise);
    return <div data-at="541">First</div>;
  }

  function Rows() {
    const ready = usePainted();

    return (
      <div data-chat-column>
        {ready && (
          <Suspense fallback={null}>
            <Earlier />
          </Suspense>
        )}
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
