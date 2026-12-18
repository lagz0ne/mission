import { useData, useResource } from "@tinkered/react";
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
import type { RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { memo, use } from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type Options as Parse,
} from "react-markdown";
import rehypeHighlight, { type Options } from "rehype-highlight";
import remarkGfm from "remark-gfm";

import { ChatImage } from "@/components/chat-image";
import { Picture } from "@/components/picture";
import { Fence } from "@/components/road-fence";
import { homes } from "@/paseo/homes";
import { ChatLink, LinkFrom, nameLine } from "@/paseo/links";
import { withQueue } from "@/paseo/queue-links";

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

/** The parse's plugins, made once: a new array each draw would be a new parser for react-markdown. */
const remarkPlugins = [remarkGfm];

const rehypePlugins: Parse["rehypePlugins"] = [[rehypeHighlight, highlight]];

// a `mission road` fence draws as Mission's road (road-fence.tsx); any other stays code; a link Paseo makes or opens
// goes to its Mission page (src/paseo/links.tsx)
const components: Components = { img: MarkdownImage, pre: Fence, a: ChatLink };

/** Tool screenshots can arrive as file URLs outside Paseo's hashed attachments. A browser cannot open them. */
function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const agent = use(LinkFrom);
  if (!src || !/^file:/i.test(src)) return <Picture src={src} alt={alt} />;
  if (!agent) return <span data-image-unavailable>Image unavailable</span>;
  return <ChatImage agent={agent} src={src} alt={alt} />;
}

/** Only a chat block with an attachment needs to watch the agent's host. */
function AttachmentBlock({ text, agent }: { text: string; agent: string }) {
  const host = useData(homes, (byId) => (Object.hasOwn(byId, agent) ? byId[agent] : undefined));
  return <Block text={text} host={host} />;
}

type Source = { text: string; host?: string };

const Block = memo(function Block(props: Source) {
  return props.text.includes("hq-") || props.text.includes("/queue") ? (
    <QueueBlock {...props} />
  ) : (
    <Rendered {...props} />
  );
});

function QueueBlock(props: Source) {
  const plugins = useResource(withQueue);
  return <Rendered {...props} plugins={plugins} />;
}

function Rendered({
  text,
  host,
  plugins = remarkPlugins,
}: Source & { plugins?: Parse["remarkPlugins"] }) {
  return (
    <ReactMarkdown
      remarkPlugins={plugins}
      rehypePlugins={rehypePlugins}
      // A picture Paseo keeps for an agent's turn (file://…/paseo-attachments/…) comes through Mission's server, which
      // reads it from the daemon (src/paseo/attachment.server.ts); react-markdown would drop a file: URL.
      // A paseo: or file: link, or a file and its line ("a.ts:12", "Makefile:12"), stays for the link to place
      // (src/paseo/links.tsx); react-markdown would drop it.
      // A picture's path that does not decode (a bad %-escape) is no picture: its words stay, the chat still draws.
      urlTransform={(url) => {
        if (!(url.startsWith("file://") && url.includes("/paseo-attachments/"))) {
          return /^(paseo|file):/i.test(url) ||
            /^[^/:?#]+\.[^/:?#]*:\d/.test(url) ||
            nameLine.test(url)
            ? url
            : defaultUrlTransform(url);
        }
        try {
          const path = decodeURIComponent(new URL(url).pathname);
          const route = host ? `&host=${encodeURIComponent(host)}` : "";
          return `/api/attachment?path=${encodeURIComponent(path)}${route}`;
        } catch {
          return "";
        }
      }}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
}

/** The splitter's parse, with the extensions remark-gfm gives the renderer: a table or a footnote is one block. */
const parse = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };

/**
 * A closed fence: its last line a run of its own mark, at least as long as its opening. The opening run is taken whole
 * ((?!~) stops it giving back a tilde, so "~~~~~" is not closed by "~~~"); a backtick run cannot give one back, as
 * its info string has no backtick. That the block then ends at a blank line is checked where it is used.
 */
const closed = [
  /^ {0,3}(`{3,})[^`\n]*\n(?:[\s\S]*\n)? {0,3}\1`*[ \t]*\s*$/,
  /^ {0,3}(~{3,})(?!~)[^\n]*\n(?:[\s\S]*\n)? {0,3}\1~*[ \t]*\s*$/,
];

/**
 * The text the last draw split, where its blocks start, and after which blocks a parse may start again. A text that
 * grows from it parses again only from its second-to-last block on, and only when the block before that ended at a
 * blank line and is no code but a closed fence: a block that runs on to the next line, indented code, or a fence still
 * open can change what the lines after it are (a fuzz of the split found "    c\n-\n  - y\n" and ">\n\tt\n    c\n");
 * else the text parses whole. The draw
 * writes it, which is safe: what it holds is keyed by the text itself, so two replies drawn in turn, or a text that
 * changes other than at its end, only parse whole, and a draw that runs twice writes the same.
 */
const last: { text: string; starts: number[]; safe: boolean[] } = {
  text: "",
  starts: [],
  safe: [],
};

/**
 * Markdown as Mission draws it, its code fences coloured. No raw HTML: react-markdown leaves it out. It draws block by
 * block, as the Vercel AI SDK's memoised markdown does with marked's lexer: the blocks are the parser's own top-level
 * blocks (mdast-util-from-markdown with GFM, as react-markdown and remark-gfm parse), each from the start of its first
 * line, so a fence, a loose list or an html block is one block, and while a reply streams only its last block draws
 * again. A text that defines links or footnotes by name, at any depth, draws whole, since a block alone would lose them.
 */
export function Markdown({ children }: { children: string }) {
  const agent = use(LinkFrom);
  const count = last.starts.length;
  const keep = children.startsWith(last.text) && last.safe[count - 3] ? count - 2 : 0;
  const from = last.starts[keep] ?? 0;
  const tree = fromMarkdown(children.slice(from), parse);
  let level: RootContent[] = tree.children;
  let named = false;
  while (level.length) {
    named ||= level.some(
      (node) => node.type === "definition" || node.type === "footnoteDefinition",
    );
    level = level.flatMap((node): RootContent[] => ("children" in node ? node.children : []));
  }

  const fresh = tree.children.map((node) => ({
    start: from + (node.position?.start.offset ?? 0) - (node.position?.start.column ?? 1) + 1,
    code: node.type === "code",
  }));
  const starts = named ? [0] : [...last.starts.slice(0, keep), ...fresh.map((one) => one.start)];
  starts[0] = 0;
  const blocks = starts.map((start, at) => children.slice(start, starts[at + 1]));
  const safe = fresh.map((one, at) => {
    const text = blocks[keep + at] ?? "";
    const shut = closed.some((fence) => fence.test(text));
    return (!one.code || shut) && /\r?\n[ \t]*\r?\n$/.test(text);
  });
  last.text = children;
  last.starts = starts;
  last.safe = named ? [false] : [...last.safe.slice(0, keep), ...safe];
  return (
    <div className="text-sm leading-relaxed sm:text-base [&_a]:underline [&_a]:underline-offset-2 [&_code]:font-mono [&_code]:text-xs [&_li]:ml-4 [&_ol]:list-decimal [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-sm [&_pre]:bg-muted [&_pre]:p-2 [&_ul]:list-disc [&_img]:my-2 [&_img]:max-w-full [&_img]:rounded-sm [&_img]:border">
      {blocks.map((text, at) =>
        agent && text.includes("/paseo-attachments/") ? (
          <AttachmentBlock key={at} text={text} agent={agent} />
        ) : (
          <Block key={at} text={text} />
        ),
      )}
    </div>
  );
}
