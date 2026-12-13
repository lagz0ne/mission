import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeHighlight, { type Options } from "rehype-highlight";
import remarkGfm from "remark-gfm";

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

/**
 * The languages a fence may name, highlighted as highlight.js does (rehype-highlight, through lowlight). Only a fence
 * that names one is coloured: no guessing, which costs a pass over every grammar on each reply.
 */
const highlight: Options = {
  detect: false,
  languages: {
    bash,
    css,
    diff,
    dockerfile,
    go,
    ini,
    javascript,
    json,
    markdown,
    python,
    rust,
    shell,
    sql,
    typescript,
    xml,
    yaml,
  },
  aliases: {
    bash: ["sh", "zsh", "console"],
    ini: ["toml"],
    javascript: ["js", "jsx", "mjs", "cjs"],
    typescript: ["ts", "tsx", "mts"],
    xml: ["html", "svg"],
    yaml: ["yml"],
  },
};

/**
 * A picture loads when it comes near the screen, not with the chat. A tap shows it whole over the screen, where a
 * phone can pinch it, with a link to it at full size (the human, 12-13: "not clickable to zoom and see").
 */
function Picture({ src, alt }: { src?: string; alt?: string }) {
  return (
    <Dialog>
      <DialogTrigger
        aria-label={alt ? `Open ${alt}` : "Open the picture"}
        className="block cursor-zoom-in"
      >
        <img src={src} alt={alt ?? ""} loading="lazy" decoding="async" />
      </DialogTrigger>
      <DialogContent data-picture className="w-auto max-w-[96vw] gap-2 p-2 sm:max-w-[96vw]">
        <DialogTitle className="sr-only">{alt || "Picture"}</DialogTitle>
        <img
          src={src}
          alt={alt ?? ""}
          className="max-h-[85dvh] max-w-full rounded-sm object-contain"
        />
        <a
          href={src}
          target="_blank"
          rel="noreferrer"
          className="text-xs text-muted-foreground underline underline-offset-2"
        >
          Full size
        </a>
      </DialogContent>
    </Dialog>
  );
}

/** Markdown as Mission draws it, its code fences coloured. No raw HTML: react-markdown leaves it out. */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="text-sm leading-relaxed sm:text-base [&_a]:underline [&_a]:underline-offset-2 [&_code]:font-mono [&_code]:text-xs [&_li]:ml-4 [&_ol]:list-decimal [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-sm [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:list-disc [&_img]:my-2 [&_img]:max-h-96 [&_img]:max-w-full [&_img]:rounded-sm [&_img]:border">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, highlight]]}
        // A picture Paseo keeps for an agent's turn (file://…/paseo-attachments/…) comes through Mission's server, which
        // reads it from the daemon (src/paseo/attachment.server.ts); react-markdown would drop a file: URL.
        urlTransform={(url) =>
          url.startsWith("file://") && url.includes("/paseo-attachments/")
            ? `/api/attachment?path=${encodeURIComponent(decodeURIComponent(new URL(url).pathname))}`
            : defaultUrlTransform(url)
        }
        components={{ img: Picture }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
