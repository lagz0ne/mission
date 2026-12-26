import { useParams } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { onePlace } from "@/shell/one-place";

import { AccountsSection } from "./accounts-tab";
import { CloudAccount } from "./cloudflare-accounts";
import { GithubAccount } from "./github-account";
import { HarnessesSection } from "./harnesses";
import { OneAccount } from "./one-account";
import { OneLive as Live, OneMission as Mission } from "./one-live";
import { OneMore } from "./one-more";

// Accounts and a mission in it load with the same file as one account and More: one chunk, not a few shared ones,
// so the start code's list of chunks to load stays short.
export function OneLive() {
  return <Live />;
}

export function OneMission(props: ComponentProps<typeof Mission>) {
  return <Mission {...props} />;
}

// Accounts and Harnesses, each a place of its own with a menu and a detail, as Chats (the human, 12-22: "reuse
// missions' design pattern of master/detail to all"). They were the two tabs of Engines.

// With the one place on, one account opens as a page of Accounts (one-account.tsx), not beside the old list, and
// /accounts/manage is the More page (one-more.tsx).
export function AccountsScreen() {
  const login = useParams({ strict: false }).login;
  if (!onePlace) return <AccountsSection />;
  if (!login) return <OneMore />;
  if (login.startsWith("cloudflare:")) return <CloudAccount key={login} id={login.slice(11)} />;

  // a GitHub login is named by its sign; an AI account's key never starts so
  return login.startsWith("@") ? (
    <GithubAccount key={login} login={login} />
  ) : (
    <OneAccount key={login} login={login} />
  );
}

export function HarnessesScreen() {
  return <HarnessesSection />;
}
