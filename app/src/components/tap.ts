import { resource } from "@tinkered/core";

/** How far a finger can move and still tap. A swipe counts from the same distance (src/chats/swipe.ts). */
const still = 10;

/**
 * A button beside a text box that a finger presses for sure (the human, 12-28: "touching in the send button, the loose
 * focus win over the click"). A browser gives a tap its click only after the lift, at the finger's place: by then the
 * keyboard can be on its way down, and the button no longer there. So the button takes the lift itself, wherever it
 * stands by then, and the browser's later mouse events and click do not come: one press, and the box keeps the focus.
 *
 * Only for one finger that stayed where it went down (its place on the glass, not on the page, which moves with the
 * keyboard). For the rest the browser decides, as before: a slide, a scroll, a second finger, a tap the system takes, a
 * mouse, a pen, the keys, a screen reader. Give it to the button as its ref.
 */
export const tap = resource({
  label: "app.tap",
  factory: () => (button: HTMLButtonElement | null) => {
    if (!button) return;

    const start = (event: TouchEvent) => {
      const [finger] = event.touches;
      if (!finger || event.touches.length > 1 || button.disabled) return;

      // The button can leave the page under the finger (Send after this turn, when the turn ends): its form still sends.
      const { form } = button;
      const press = () => {
        if (button.isConnected) button.click();
        else if (form?.isConnected) form.requestSubmit();
      };

      // These end with this touch, not with the button.
      const over = new AbortController();
      const { signal } = over;
      const lift = (up: TouchEvent) => {
        const [last] = up.changedTouches;
        over.abort();
        if (!last || !up.cancelable || button.disabled) return;
        if (Math.hypot(last.screenX - finger.screenX, last.screenY - finger.screenY) > still)
          return;

        up.preventDefault();
        press();
      };
      button.addEventListener("touchend", lift, { signal });
      button.addEventListener("touchcancel", () => over.abort(), { signal });
      // a second finger, anywhere
      window.addEventListener("touchstart", () => over.abort(), { capture: true, signal });
    };
    button.addEventListener("touchstart", start, { passive: true });
    return () => button.removeEventListener("touchstart", start);
  },
});
