import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { inspect } from "@/inspect";
import { writeCopy } from "@/inspect/copy";
import { factsOf } from "@/inspect/facts";

import { attach } from "./feed";
import { drafts } from "./outbox";

// Show the lead what the human sees (12-25, the human: "making use of that to detect/taking images etc from the client
// side"): a picture of the view and a few facts, for the human to look at first; then they go in that chat's message
// box, and only the human sends them. The picture is the inspection's: the tab writes its view down, the server draws.

/**
 * What is about to be shown to a chat. text: the facts, as they go in the message; picture: behind a reader, so an
 * inspection of the cell does not print it; why: there is none. drawing: the server is still at it.
 */
export type Shown = {
  id: string;
  agent: string;
  text: string;
  drawing: boolean;
  picture?: () => string;
  why: string;
};

export const shown = data<Shown | null>({ label: "paseo.show", initial: null });

/** A time as the message says it: the day, the hour and the minute, UTC. */
const shortTime = operation({
  label: "paseo.show.time",
  input: z.string(),
  run: (_, { input }) => input.slice(5, 16).replace("T", " "),
});

/** The facts as a person reads them. */
const factsText = operation({
  label: "paseo.show.facts",
  depends: { factsOf, shortTime },
  run: ({ factsOf, shortTime }) => {
    const { at, path, build, size, errors } = factsOf.run();
    const where = [
      path,
      `${shortTime.run({ input: at })} UTC`,
      ...(build ? [`build ${build}`] : []),
      size,
    ].join(" · ");
    const failed = errors.map(
      (one) => `- ${shortTime.run({ input: one.at })} ${one.kind}: ${one.message}`,
    );
    return [
      "What I see: " + where,
      ...(failed.length ? ["Errors in this tab:", ...failed] : []),
    ].join("\n");
  },
});

/** Waits until the menu it was picked from is gone, half a second at most: it is no part of the view. */
const menuGone = operation({
  label: "paseo.show.menu",
  run: async () => {
    for (let look = 0; look < 30; look++) {
      if (!document.querySelector('[data-slot="dropdown-menu-content"]')) return;
      await new Promise((done) => setTimeout(done, 16));
    }
  },
});

/** The picture of the view, once the copy is written: `wrote` is called then, so a dialog can open. */
const viewPicture = operation({
  label: "paseo.show.picture",
  input: z.object({ wrote: z.custom<() => void>((one) => typeof one === "function") }),
  depends: { writeCopy, draw: inspect.api["inspect.draw"] },
  run: async ({ writeCopy, draw }, { input }) => {
    const copy = await writeCopy.run({ input: {} });
    input.wrote();
    if (copy.kind === "failed") return { why: copy.why };

    const { pieces, view } = copy;
    const drawn = await draw.run({ input: { copy: copy.copy, pieces, view } }).catch(() => null);
    if (!drawn) return { why: "The server did not answer." };

    return drawn.kind === "drawn" ? { why: "", picture: () => drawn.png } : { why: drawn.why };
  },
});

/** Takes the view for a chat: the dialog opens (show-lead.tsx) once the view is written down, then gets its picture. */
export const takeShown = operation({
  label: "paseo.show.take",
  input: z.object({ agent: z.string() }),
  depends: { shown: shown.controller, factsText, menuGone, viewPicture },
  run: async ({ shown, factsText, menuGone, viewPicture }, { input: { agent } }) => {
    await menuGone.run();

    const one: Shown = {
      id: crypto.randomUUID(),
      agent,
      text: factsText.run(),
      drawing: true,
      why: "",
    };
    const taken = await viewPicture.run({ input: { wrote: () => shown.set(one) } });
    // shut, or taken again, while the server drew it
    if (shown.get()?.id !== one.id) return { kind: "dropped" } as const;

    shown.set({ ...one, ...taken, drawing: false });
    return { kind: taken.why ? "facts" : "shown" } as const;
  },
});

/** Puts it away: nothing goes in the box. */
export const dropShown = operation({
  label: "paseo.show.drop",
  depends: { shown: shown.controller },
  run: ({ shown }) => {
    shown.set(null);
  },
});

/** Puts the picture and the facts in the chat's message box, after what is there. The human sends it, or not. */
export const putShown = operation({
  label: "paseo.show.put",
  depends: { shown: shown.controller, drafts: drafts.controller, attach },
  run: async ({ shown, drafts, attach }) => {
    const one = shown.get();
    if (!one) return { kind: "none" } as const;

    shown.set(null);
    const { agent, picture } = one;
    const text = picture ? one.text : `${one.text}\nNo picture: ${one.why}`;
    const now = drafts.get().get(agent)?.() ?? { text: "" };
    const next = { ...now, text: now.text.trim() ? `${now.text.trimEnd()}\n\n${text}` : text };
    drafts.set(new Map([...drafts.get(), [agent, () => next]]));
    if (picture) {
      const bytes = Uint8Array.from(atob(picture()), (sign) => sign.charCodeAt(0));
      await attach.run({
        input: { agent, files: [new File([bytes], "view.png", { type: "image/png" })] },
      });
    }
    return { kind: "put" } as const;
  },
});
