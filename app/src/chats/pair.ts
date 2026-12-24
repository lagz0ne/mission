import { data, operation, resource } from "@tinkered/core";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { z } from "zod/mini";

// A mission's doer on the one mission screen (pair-phone; the human, 12-22 04:3x and 05:5x): the lead's chat fills the
// screen, and the doer's row over its box opens the doer in the lead's chat place, as on a phone (the human, 12-24:
// "It'll replace the current chat, and have a way to go back"): wide, beside the brief, with the lead on the strip of
// the agents at work to go back; on a phone, full screen with "‹ Lead" back. None kept: the lead's chat alone.

/**
 * How a mission's doer shows, by mission ("<project>/<slug>"), in the lead's chat place: full screen (a phone), or in the
 * main place beside the brief (wide); none: not shown. Each is the one place, drawn for its width.
 */
export const doerShown = data<Readonly<Record<string, { how: "full" | "main"; id: string }>>>({
  label: "chats.doerShown",
  initial: {},
});

/** Shows a mission's doer full screen or in the main place, or shuts it (""). */
export const showDoer = operation({
  label: "chats.showDoer",
  input: z.union([
    z.object({ key: z.string(), how: z.enum(["full", "main"]), id: z.string() }),
    z.object({ key: z.string(), how: z.literal("") }),
  ]),
  depends: { shown: doerShown.controller },
  run: ({ shown }, { input }) => {
    shown.update((all) => {
      const rest = Object.fromEntries(Object.entries(all).filter(([key]) => key !== input.key));
      return input.how === "" ? rest : { ...rest, [input.key]: { how: input.how, id: input.id } };
    });
    return input.how;
  },
});

/**
 * The first line of a markdown text as the words a person reads (the doer's line in its row and block): its text and code, in order,
 * with no marks (stars, backticks, a heading's #, a link's address); spaces run together. Raw HTML and a picture say
 * nothing. Not markdown (an error's message): the first line as written. A line whose marks say no words (a link's
 * definition, "[x]: y") is shown as written too.
 */
export const plainLine = resource({
  label: "chats.plainLine",
  factory: () => {
    const parse = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
    return (text: string, markdown: boolean) => {
      // the first line with words, its indent kept: four spaces make it code, which shows as written
      const line = text
        .replace(/^(?:[ \t]*\r?\n)+/, "")
        .split(/\r?\n/, 1)
        .join("");
      const first = line.trim();
      if (!markdown) return first;

      const words: string[] = [];
      const left: Nodes[] = [fromMarkdown(line, parse)];
      for (let node = left.pop(); node; node = left.pop()) {
        if (["text", "inlineCode", "code"].includes(node.type) && "value" in node) {
          words.push(node.value);
        }
        if ("children" in node) left.push(...node.children.toReversed());
      }
      return words.join("").replace(/\s+/g, " ").trim() || first;
    };
  },
});
