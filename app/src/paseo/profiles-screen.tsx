import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PlaceTitle } from "@/shell/top-bar";

import { AccountsSection } from "./accounts-tab";
import { HarnessesSection } from "./harnesses";

const panel = "min-h-0 flex-1 overflow-auto px-4 py-2 sm:px-6";

export function EnginesScreen() {
  return (
    <>
      <PlaceTitle>
        <h1 className="flex items-center text-sm font-medium">Engines</h1>
      </PlaceTitle>
      {/* A phone shows one part at a time (the human, 12-20: one long page was impractical there). */}
      <Tabs defaultValue="accounts" className="min-h-0 flex-1 gap-0">
        <div className="border-b px-4 py-2 sm:px-6">
          <TabsList className="mx-auto w-full max-w-2xl group-data-horizontal/tabs:h-10">
            <TabsTrigger value="accounts">Accounts</TabsTrigger>
            <TabsTrigger value="harnesses">Harnesses</TabsTrigger>
          </TabsList>
        </div>
        {/* each tab scrolls on its own; both lay list and detail side by side at 1024 px and up, so they take the width */}
        <TabsContent value="accounts" keepMounted className={panel}>
          <AccountsSection />
        </TabsContent>
        <TabsContent value="harnesses" keepMounted className={panel}>
          <HarnessesSection />
        </TabsContent>
      </Tabs>
    </>
  );
}
