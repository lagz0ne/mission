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
  age?: number;
  notice?: string;
};

export type Snapshot = { accounts: Account[]; tools: string[] };

const personal: Account = {
  key: "personal",
  name: "ann@example.com",
  vendor: "Claude",
  left: 63,
  age: 12,
  missions: 2,
};

const others: Account[] = [
  { key: "work", name: "work@example.com", vendor: "Claude", left: 81, age: 8, missions: 0 },
  {
    key: "codex",
    name: "ann@example.com",
    vendor: "Codex",
    left: 47,
    age: 2 * 1440,
    missions: 2,
  },
  { key: "git", name: "@ann", vendor: "GitHub", service: "Works", age: 25, missions: 3 },
  {
    key: "cloud",
    name: "work@example.com",
    vendor: "Cloudflare",
    age: 19,
    service: "Expires in 9 days",
    missions: 3,
  },
];

const tools = ["Claude", "Codex", "GitHub", "Cloudflare"];

export const examples: Record<string, Snapshot & { label: string }> = {
  good: { label: "All good", tools, accounts: [personal, ...others] },
  low: { label: "One low", tools, accounts: [{ ...personal, left: 12 }, ...others] },
  empty: { label: "One empty", tools, accounts: [{ ...personal, left: 0 }, ...others] },
  dead: {
    label: "One dead",
    tools,
    accounts: [{ ...personal, age: 180, issue: "Token expired" }, ...others],
  },
};

// Standalone preview only. No authentication endpoint or credential value is involved.
export const additions: Record<string, Account> = {
  Claude: { key: "new-claude", vendor: "Claude", name: "jo@example.com", left: 94, missions: 0 },
  token: {
    key: "new-token",
    vendor: "Claude",
    name: "Token 1",
    left: 74,
    missions: 0,
    notice: "Not on Loft yet",
  },
  Codex: { key: "new-codex", vendor: "Codex", name: "jo@example.com", left: 91, missions: 0 },
  GitHub: { key: "new-git", vendor: "GitHub", name: "@jo", service: "Works", missions: 0 },
  Cloudflare: {
    key: "new-cloud",
    vendor: "Cloudflare",
    name: "jo@example.com",
    service: "Works",
    missions: 0,
  },
};

export const sampleCode = "ABCD-EFGH";

// Phase 5. The sample describes the dependencies of each mission. No host, tool or login is contacted.
export const project = "Market";

export const defaults = {
  lead: "personal",
  doer: "personal",
  machine: "Loft",
  git: "git",
  cloud: "cloud",
};

export const work = [
  { name: "Orders", ...defaults, doer: "codex", data: true, running: true },
  { name: "Receipts", ...defaults, data: false, running: false },
  { name: "Stock", ...defaults, lead: "codex", doer: "codex", data: false, running: false },
];

export const machines = ["Loft", "Studio", "Cabin"];

export const serviceChoices: Account[] = [
  { key: "github-team", vendor: "GitHub", name: "@market-team", service: "Works", missions: 0 },
  {
    key: "cloud-team",
    vendor: "Cloudflare",
    name: "team@example.com",
    service: "Works",
    missions: 0,
  },
];
