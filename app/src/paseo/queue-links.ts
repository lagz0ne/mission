import { resource } from "@tinkered/core";
import type { Parent, Root, RootContent } from "mdast";
import type { Options as Parse } from "react-markdown";
import remarkGfm from "remark-gfm";

import { queuePieces } from "./links";

/** Work on parsed prose and single inline IDs. Leave fenced code, links and their labels intact. */
export const withQueue = resource({
  label: "markdown.queue",
  depends: { queuePieces },
  factory: ({ queuePieces }): NonNullable<Parse["remarkPlugins"]> => [
    remarkGfm,
    () => (tree: Root) => {
      const parents: Parent[] = [tree];
      for (const parent of parents) {
        parent.children = parent.children.flatMap((node): RootContent[] => {
          if (["link", "linkReference"].includes(node.type)) return [node];
          if ("children" in node) parents.push(node);
          if (node.type !== "text" && node.type !== "inlineCode") return [node];

          const parts = queuePieces(node.value);
          if (parts.length === 1) return [node];
          if (
            node.type === "inlineCode" &&
            parts.some((part) => part.text && part.text !== node.value)
          ) {
            return [node];
          }

          return parts.flatMap(({ text, href }): RootContent[] => {
            if (!text) return [];
            const child = { type: node.type, value: text };
            return href ? [{ type: "link", url: href, children: [child] }] : [child];
          });
        });
      }
    },
  ],
});
