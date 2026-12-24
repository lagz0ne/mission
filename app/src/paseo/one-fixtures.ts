// Only the standalone sample has invented accounts. The app supplies its own records.
export type Account = {
  key: string;
  name: string;
  vendor: string;
  missions: number;
  otherWork?: boolean;
  left?: number | null;
  service?: string;
  issue?: string;
};
export type Snapshot = { accounts: Account[]; tools: string[] };

const personal: Account = {
  key: "personal",
  name: "ann@example.com",
  vendor: "Claude",
  left: 63,
  missions: 2,
};
const others: Account[] = [
  { key: "work", name: "work@example.com", vendor: "Claude", left: 81, missions: 0 },
  {
    key: "codex",
    name: "ann@example.com",
    vendor: "Codex",
    left: 47,
    missions: 1,
  },
  { key: "git", name: "@ann", vendor: "GitHub", service: "Works", missions: 1 },
  {
    key: "cloud",
    name: "work@example.com",
    vendor: "Cloudflare",
    service: "Expires in 9 days",
    missions: 1,
  },
];
const tools = ["Claude", "Codex", "GitHub", "Cloudflare"];
export const examples: Record<string, Snapshot & { label: string }> = {
  good: { label: "All good", tools, accounts: [personal, ...others] },
  low: { label: "One low", tools, accounts: [{ ...personal, left: 12 }, ...others] },
  dead: {
    label: "One dead",
    tools,
    accounts: [{ ...personal, left: null, issue: "Token expired" }, ...others],
  },
};
