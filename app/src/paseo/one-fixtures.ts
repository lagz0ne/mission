// Only the standalone sample has invented accounts. The app supplies its own records.
export type Account = {
  key: string;
  name: string;
  vendor: string;
  work: { mission: string; running: boolean }[];
  left?: number | null;
  service?: string;
  issue?: string;
  signIn?: boolean;
};
export type Snapshot = { accounts: Account[]; tools: string[] };

const search = { mission: "Search", running: false };
const launch = { mission: "Website", running: false };
const personal: Account = {
  key: "personal",
  name: "ann@example.com",
  vendor: "Claude",
  left: 63,
  work: [search, { ...search, running: true }, launch],
};
const others: Account[] = [
  { key: "work", name: "work@example.com", vendor: "Claude", left: 81, work: [] },
  {
    key: "codex",
    name: "ann@example.com",
    vendor: "Codex",
    left: 47,
    work: [{ mission: "Settings", running: false }],
  },
  { key: "git", name: "@ann", vendor: "GitHub", service: "Works", work: [search] },
  {
    key: "cloud",
    name: "work@example.com",
    vendor: "Cloudflare",
    service: "Expires in 9 days",
    work: [launch],
  },
];
const tools = ["Claude", "Codex", "GitHub", "Cloudflare"];
export const examples: Record<string, Snapshot & { label: string }> = {
  good: { label: "All good", tools, accounts: [personal, ...others] },
  low: { label: "One low", tools, accounts: [{ ...personal, left: 12 }, ...others] },
  dead: {
    label: "One dead",
    tools,
    accounts: [{ ...personal, left: null, issue: "Token expired", signIn: true }, ...others],
  },
};
