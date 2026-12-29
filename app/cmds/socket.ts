import { linkNoteEvent, socketEvent } from "@/shell/connection";

/** The tab's socket, kept for wake.ts and the page's link record. */
export type Wire = { current?: EventTarget; generation: number; dialedHidden?: boolean };

type Dialed = EventTarget;

/**
 * Makes one socket for Tinker's ws client and wires its notes. hidden is this dial's own fact: a dial made while the
 * tab was hidden and dropped by wake.ts on the show closes while the page is visible, and is not a failed handshake.
 * A close while the page stays hidden is still a failed handshake, pausing reads as before; the show resumes them. A
 * close of an older socket is not the current one's.
 */
export const openSocket = <S extends Dialed>(
  url: string,
  wire: Wire,
  handshakes: EventTarget,
  hidden: boolean,
  make: (url: string) => S,
): S => {
  const socket = make(url);
  let opened = false;
  const began = Date.now();

  const note = (detail: string) =>
    window.dispatchEvent(new CustomEvent(linkNoteEvent, { detail }));
  const wireEvent = (open: boolean) =>
    window.dispatchEvent(new CustomEvent(socketEvent, { detail: open }));

  note(`dial ${hidden ? "hidden" : "shown"}`);
  wireEvent(false);

  socket.addEventListener("open", () => {
    opened = true;
    note(`socket open +${Date.now() - began} ms`);
    if (wire.current !== socket) return;

    handshakes.dispatchEvent(new Event("open"));
    wireEvent(true);
  });

  const closeNote = (event: Event, neverOpened: boolean) => {
    const close = event instanceof CloseEvent ? event : null;
    const how = `${close?.code ?? 0}${close?.reason ? ` ${close.reason}` : ""}`;
    const never = neverOpened ? ", never open" : "";

    return `socket closed ${how} +${Date.now() - began} ms${never}`;
  };

  socket.addEventListener("close", (event) => {
    note(closeNote(event, !opened));
    if (wire.current !== socket) return;

    wireEvent(false);
    const droppedOnShow = hidden && document.visibilityState === "visible";
    if (!opened && !droppedOnShow) handshakes.dispatchEvent(new Event("failed"));
  });

  wire.current = socket;
  wire.generation += 1;
  wire.dialedHidden = hidden;
  return socket;
};
