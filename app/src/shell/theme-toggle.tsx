import { useData, useRun } from "@tinkered/react";
import { Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";

import { dark, toggleTheme } from "./state";

/** Light or dark: the button shows the look it switches to. */
export function ThemeToggle() {
  const isDark = useData(dark);
  const toggle = useRun(toggleTheme);
  return (
    <Button variant="ghost" size="icon-sm" aria-label={isDark ? "Light theme" : "Dark theme"} onClick={() => toggle.run()}>
      {isDark ? <Sun /> : <Moon />}
    </Button>
  );
}
