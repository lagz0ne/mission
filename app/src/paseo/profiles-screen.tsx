import { useParams } from "@tanstack/react-router";

import { onePlace } from "@/shell/one-place";

import { AccountsSection } from "./accounts-tab";
import { HarnessesSection } from "./harnesses";
import { OneAccount } from "./one-account";

// Accounts and Harnesses, each a place of its own with a menu and a detail, as Chats (the human, 12-22: "reuse
// missions' design pattern of master/detail to all"). They were the two tabs of Engines.

// With the one place on, one account opens as a page of Accounts (one-account.tsx), not beside the old list.
export function AccountsScreen() {
  const login = useParams({ strict: false }).login;
  return onePlace && login ? <OneAccount key={login} login={login} /> : <AccountsSection />;
}

export function HarnessesScreen() {
  return <HarnessesSection />;
}
