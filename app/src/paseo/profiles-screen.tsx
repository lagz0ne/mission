import { AccountsSection } from "./accounts-tab";
import { HarnessesSection } from "./harnesses";

// Accounts and Harnesses, each a place of its own with a menu and a detail, as Chats (the human, 12-22: "reuse
// missions' design pattern of master/detail to all"). They were the two tabs of Engines.

export function AccountsScreen() {
  return <AccountsSection />;
}

export function HarnessesScreen() {
  return <HarnessesSection />;
}
