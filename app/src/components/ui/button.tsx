import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

/*
 * Mission's button tones (canvas guidelines v4):
 * - plain: a hairline. Most buttons.
 * - pick: an ink outline. The recommended choice of a decision; Paseo's "primary" action maps here.
 * - primary: the ink fill. Only when the screen holds one decision; with several buttons, none is primary.
 * - danger: red text on a hairline. Paseo's "danger" action; the irreversible act in a confirm.
 * - ghost: icon buttons in bars and rows. link: inline text.
 * Sizes keep the 8 px steps: 24, 32, 40. Under 640 px a default button grows to 40 for the thumb.
 */
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,scale] duration-150 ease-out outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        plain:
          "border-border bg-background text-foreground hover:bg-accent aria-expanded:bg-accent",
        pick: "border-foreground bg-background text-foreground hover:bg-accent aria-expanded:bg-accent",
        primary: "border-primary bg-primary text-primary-foreground hover:bg-primary/85",
        danger: "border-border bg-background text-destructive hover:bg-accent",
        ghost:
          "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground",
        link: "h-auto border-transparent px-0 text-foreground underline underline-offset-4 hover:decoration-2",
      },
      size: {
        default: "h-8 px-3 max-sm:h-10",
        xs: "h-6 gap-1 px-2 [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-6 gap-1 px-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 px-4",
        icon: "size-8 max-sm:size-10",
        "icon-compact":
          "relative size-7 [&_svg:not([class*='size-'])]:size-3.5 max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:top-1/2 max-sm:after:h-10 max-sm:after:-translate-y-1/2",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-6",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "plain",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "plain",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      data-button-action={size?.startsWith("icon") || variant === "link" ? undefined : ""}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
