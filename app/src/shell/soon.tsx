import { Construction } from "lucide-react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

import { TopBar } from "./top-bar";

/** A place the road has not reached yet: its name in the bar, and the leg that builds it. */
export function Soon({ title, leg }: { title: string; leg: string }) {
  return (
    <>
      <TopBar>
        <span className="flex items-center border-b border-foreground text-sm font-medium">
          {title}
        </span>
      </TopBar>
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Construction />
          </EmptyMedia>
          <EmptyTitle>Not built yet</EmptyTitle>
          <EmptyDescription>The {leg} leg builds it.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </>
  );
}
