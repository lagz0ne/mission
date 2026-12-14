import { cloneElement, type ReactElement } from "react";

import type { KeyName } from "@/shell/keys";

/**
 * A tooltip for a control with no words, only an icon (the human, 12-14: "tooltips where they belong"): its name, and
 * its key when it has one (src/shell/keys.tsx). The control keeps its aria-label; the tip repeats it for the eye. It
 * only marks the control (data-tip): one layer for the whole app shows the tip (TipLayer), so a tooltip library is not
 * start code. A control with words has none. A phone has none: a touch opens no tip.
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
  children: ReactElement<Record<string, unknown>>;
}) {
  return <>{cloneElement(children, { "data-tip": label, "data-tip-keys": keys, "data-tip-side": side })}</>;
}
