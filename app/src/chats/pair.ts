import { topOf } from "@repo/shared/answers.ts";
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
 * The first line of words a person reads in a markdown text (the doer's line in its row and block): the first block
 * that has any (a paragraph, a heading, a list, a quote, a table's head, an indented code block), its first line, its
 * text and code in order, with no marks (stars, backticks, a heading's #, a link's address); spaces run together. A
 * rule, raw HTML, a link's definition ("[x]: y"), a picture and a fenced block (a ```ui or ```app block above all,
 * also one still open at the end) say nothing; a text with nothing else says nothing (""). Not markdown (an error's
 * message): the first line as written.
 */
export const plainLine = resource({
  label: "chats.plainLine",
  factory: () => {
    const parse = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };
    // blocks with no words a person reads; a fenced block is a code block that starts with its fence
    const silent = new Set(["thematicBreak", "html", "definition", "footnoteDefinition", "yaml"]);
    const fence = /^[ \t]*(```|~~~)/;
    // what goes between the parts of a block: a new line between the blocks in it, a space between a table's cells;
    // nothing between the words of one line
    const gaps = new Map([
      ["list", "\n"],
      ["listItem", "\n"],
      ["blockquote", "\n"],
      ["table", "\n"],
      ["tableRow", " "],
    ]);
    // the first line of a block's words, in order
    const lineOf = (block: Nodes) => {
      const words: string[] = [];
      const left: (Nodes | string)[] = [block];
      for (let node = left.pop(); node !== undefined; node = left.pop()) {
        if (typeof node === "string") {
          words.push(node);
          continue;
        }
        if (["text", "inlineCode", "code"].includes(node.type) && "value" in node) {
          words.push(node.value);
        }
        if (node.type === "break") words.push("\n");
        if ("children" in node) {
          const gap = gaps.get(node.type) ?? "";
          left.push(...node.children.toReversed().flatMap((one) => [one, gap]));
        }
      }
      const lines = words.join("").split("\n");
      return lines.map((one) => one.replace(/\s+/g, " ").trim()).find(Boolean);
    };

    return (said: string, markdown: boolean) => {
      if (!markdown) {
        return said
          .replace(/^(?:[ \t]*\r?\n)+/, "")
          .split(/\r?\n/, 1)
          .join("")
          .trim();
      }

      // the marks at a reply's top are for the app (shared/answers.ts); one with no end would hide the rest as HTML
      const { text } = topOf(said);
      const fenced = (node: Nodes) =>
        node.type === "code" && fence.test(text.slice(node.position?.start.offset ?? 0));
      const blocks = fromMarkdown(text, parse).children.filter(
        (one) => !silent.has(one.type) && !fenced(one),
      );
      return blocks.map(lineOf).find(Boolean) ?? "";
    };
  },
});
