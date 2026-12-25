import { resource } from "@tinkered/core";

/** A part's style, flat. */
type Style = Record<string, unknown>;

/** Text at the top of its block, text inside text (it inherits its font), or no text. */
export type Kind = "root" | "nested" | "none";

/** The corners a style can round. */
const corners = [
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomLeftRadius",
  "borderBottomRightRadius",
  "borderTopStartRadius",
  "borderTopEndRadius",
  "borderBottomStartRadius",
  "borderBottomEndRadius",
] as const;

/**
 * Mission's look for one part's style, flat. A plugin (Generative UI, say) draws with its own corners (6 to 12 px) and
 * the system font; Mission has one corner, --radius, and its font tokens (brand/theme.css). A corner becomes --radius,
 * unless it makes a circle (a dot, a step's number) or is a hair; monospace becomes --font-mono; outer text with no font
 * gets --font-sans, and text inside text inherits it.
 */
export const dress = resource({
  label: "paseo.look.dress",
  factory: () => ({
    restyle: (style: Style, kind: Kind): Style => {
      const side = Math.min(
        ...[style.width, style.height].filter((value) => typeof value === "number"),
        Number.POSITIVE_INFINITY,
      );
      const rounded = Object.fromEntries(
        corners
          .filter((key) => key in style)
          .map((key) => {
            const value = style[key];
            const round = typeof value === "number" && value >= 2 && value * 2 < side;
            return [key, round ? "var(--radius)" : value];
          }),
      );

      // a plugin's code font: the word alone, or a list that ends in it (Generative UI 0.4)
      if (typeof style.fontFamily === "string" && /(^|,)\s*monospace$/.test(style.fontFamily)) {
        return { ...style, ...rounded, fontFamily: "var(--font-mono)" };
      }

      const sans = kind === "root" && style.fontFamily === undefined;
      return sans ? { ...style, ...rounded, fontFamily: "var(--font-sans)" } : { ...style, ...rounded };
    },
  }),
});
