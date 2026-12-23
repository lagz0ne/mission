import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/*
 * Mission keeps toasts for two things only: an undo (archive, retire) and a plugin notification.
 * The theme comes from the shell's dark cell, passed in; next-themes is not used.
 */
const toasterStyle: React.CSSProperties &
  Record<"--normal-bg" | "--normal-text" | "--normal-border" | "--border-radius", string> = {
  "--normal-bg": "var(--foreground)",
  "--normal-text": "var(--background)",
  "--normal-border": "var(--foreground)",
  "--border-radius": "var(--radius)",
};

const Toaster = ({ dark, ...props }: ToasterProps & { dark: boolean }) => {
  return (
    <Sonner
      theme={dark ? "dark" : "light"}
      className="toaster group"
      position="bottom-left"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={toasterStyle}
      toastOptions={{ classNames: { toast: "cn-toast" } }}
      {...props}
    />
  );
};

export { Toaster };
