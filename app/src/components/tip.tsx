import type { ReactElement } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { KeyCaps, type KeyName } from "@/shell/keys";

/**
 * A tooltip for a control with no words, only an icon (the human, 12-14: "tooltips where they belong"): its name, and
 * its key when it has one (src/shell/keys.tsx). The control keeps its aria-label; the tooltip repeats it for the eye
 * (WAI-ARIA's tooltip pattern). A control with words has none. A phone has none: a touch opens no tooltip.
 */
export function Tip({
  label,
  keys,
  side = "bottom",
  children,
}: {
  label: string;
  keys?: KeyName;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side}>
        {label}
        {keys ? <KeyCaps name={keys} /> : null}
      </TooltipContent>
    </Tooltip>
  );
}
