import { data, resource } from "@tinkered/core";

// The human may let a lead take pictures of a tab (APP_LEAD_PICTURES, inspect.server.ts). Then each one says so in the
// tab: a small note (src/shell/lead-note-bar.tsx), once the view is written down.

/** Which picture the note is about, counted since the load; 0: no note shows. */
export const leadNote = data({ label: "inspect.leadNote", initial: 0 });

/** How long the note stays, once the tab shows. */
const stays = 6_000;

/** Says that a lead took a picture; a later one starts the note's time again. */
export const sayLead = resource({
  label: "inspect.leadNote.say",
  depends: { note: leadNote.controller },
  factory: ({ note }, { clock, closing }) => {
    const now = { count: 0, stop: new AbortController() };
    /** waits until the page shows: a note in a hidden tab was seen by nobody */
    const seen = () =>
      new Promise<void>((done) => {
        const look = () => {
          if (document.visibilityState === "visible") done();
        };
        document.addEventListener("visibilitychange", look, {
          signal: AbortSignal.any([now.stop.signal, closing]),
        });
        look();
      });

    return () => {
      now.stop.abort();
      now.stop = new AbortController();
      const signal = AbortSignal.any([now.stop.signal, closing]);

      note.set(++now.count);
      void seen()
        .then(() => clock.sleep(stays, signal))
        .then(() => {
          if (!signal.aborted) note.set(0);
        })
        .catch(() => undefined);
    };
  },
});
