import { useResource } from "@tinkered/react";
import { isValidElement, type ReactNode } from "react";

import { CopyBlock } from "@/components/copy";

import { BoardFence } from "./board-fence";
import { reportHead, reportText } from "./report-text";
import { RoadFence } from "./road-fence";

type Block = { children?: ReactNode; className?: string };

/** A reply's code block: a `mission road` or a `mission board` (no language named) draws as one; any other stays code,
 *  to copy. */
export function Fence(block: Block) {
  const code = isValidElement<{ children?: unknown; className?: string }>(block.children)
    ? block.children.props
    : {};
  const text = typeof code.children === "string" && !code.className ? code.children : "";
  return reportHead.test(text) ? <Report text={text} block={block} /> : <Code {...block} />;
}

/** What looks like a report, read: a road, a board, or code after all. */
function Report({ text, block }: { text: string; block: Block }) {
  const read = useResource(reportText);
  const road = read.road(text);
  if (road) return <RoadFence road={road} />;

  const board = read.board(text);
  return board ? <BoardFence board={board} /> : <Code {...block} />;
}

function Code({ children, className }: Block) {
  return (
    // past the block's own top margin (markdown.tsx: 0.5rem)
    <CopyBlock label="Copy code" top="top-3.5">
      <pre className={className}>{children}</pre>
    </CopyBlock>
  );
}
