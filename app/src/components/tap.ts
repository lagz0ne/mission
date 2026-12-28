import { resource } from "@tinkered/core";

/** How far a finger can move and still tap. A swipe counts from the same distance (src/chats/swipe.ts). */
const still = 10;

/** How long a finger can stay down and still tap, in ms. A longer press is a hold: the browser's. */
const held = 700;

/** How long, in ms, a question sheet's message box ignores its buttons after Send. */
export const tapWaits = resource({
  label: "app.tapWaits",
  factory: () => ({ guard: 350 }),
});

/**
 * A button beside a text box that a finger presses for sure (the human, 12-28: "touching in the send button, the loose
 * focus win over the click"). A browser gives a tap its click only after the lift, at the finger's place: by then the
 * keyboard can be on its way down, and the button no longer there. So the button takes the lift itself, wherever it
 * stands by then, and the browser's later mouse events and click do not come: one press, and the box keeps the focus.
 *
 * Only for one finger that stayed where it went down (its place on the glass, not on the page, which moves with the
 * keyboard), and not for long. For the rest the browser decides, as before: a slide, also one that comes back, a hold, a
 * scroll, a second finger, a tap the system takes, a mouse, a pen, the keys, a screen reader. Give it to the button as its ref.
 */
export const tap = resource({
  label: "app.tap",
  depends: { tapWaits },
  factory: ({ tapWaits }) => (button: HTMLButtonElement | null) => {
    if (!button) return;

    // After a Send in a question sheet the sheet folds and the message box's buttons come out under
    // the finger or the pointer. For tapWaits.guard ms no button of the message box takes a press.
    // One place for finger and mouse: the click on Send is dispatched at the button before React
    // folds the sheet (the finger's press() makes a click too). Keyboard and screen reader clicks
    // have detail 0 and keep working.
    const arm = () => {
      if (!button.closest("[data-question-sheet]")) return;
      const composer = button.closest("[data-over-box]")?.nextElementSibling;
      if (!composer?.matches("[data-composer]")) return;

      const stop = (event: Event) => {
        if (event instanceof MouseEvent && event.detail === 0) return;
        const target = event.target;
        if (!(target instanceof Element && target.closest("button"))) return;
        event.preventDefault();
        event.stopPropagation();
      };
      const guard = {
        capture: true,
        passive: false,
        signal: AbortSignal.timeout(tapWaits.guard),
      };
      composer.addEventListener("touchstart", stop, guard);
      composer.addEventListener("click", stop, guard);
    };
    const clicked = (event: MouseEvent) => {
      if (event.isTrusted && event.detail === 0) return;
      arm();
    };
    button.addEventListener("click", clicked);

    const start = (event: TouchEvent) => {
      const [finger] = event.touches;
      if (!finger || event.touches.length > 1 || button.disabled) return;

      // The button can leave the page under the finger (Send after this turn, when the turn ends): its form still sends,
      // by a copy of it, so the message still waits for the turn's end when another turn began before the lift.
      const { form, name, value } = button;
      const press = () => {
        if (button.isConnected) return button.click();
        if (!form?.isConnected) return;

        const same = Object.assign(document.createElement("button"), { name, value, hidden: true });
        form.append(same);
        form.requestSubmit(same);
        same.remove();
      };
      const away = (now: Touch) =>
        Math.hypot(now.screenX - finger.screenX, now.screenY - finger.screenY) > still;

      // These end with this touch, not with the button.
      const over = new AbortController();
      const { signal } = over;
      const lift = (up: TouchEvent) => {
        const [last] = up.changedTouches;
        over.abort();
        if (!last || !up.cancelable || button.disabled) return;
        const took = up.timeStamp - event.timeStamp;
        if (away(last) || took < 0 || took > held) return;

        up.preventDefault();
        press();
      };
      const move = ({ changedTouches: [now] }: TouchEvent) => {
        if (now && away(now)) over.abort();
      };
      button.addEventListener("touchmove", move, { passive: true, signal });
      button.addEventListener("touchend", lift, { signal });
      button.addEventListener("touchcancel", () => over.abort(), { signal });
      // a second finger, anywhere
      window.addEventListener("touchstart", () => over.abort(), { capture: true, signal });
    };
    button.addEventListener("touchstart", start, { passive: true });
    return () => {
      button.removeEventListener("click", clicked);
      button.removeEventListener("touchstart", start);
    };
  },
});
