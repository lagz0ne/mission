// Phase 1. All invented data lives here. Only examples feed the standalone client.
// Draft role profiles, cross-family rules, service details and check outcomes also
// appear (labelled) in the read-only app. No executable account operations.
import { resource } from "@tinkered/core";

import type { EnginesRead, Login, LoginPlace } from "./account-contract";

export type ProfileFields = { account: string; model: string; effort: string; permission: string };
export type RoleProfiles = { main: ProfileFields; fallback: ProfileFields[] };

// Future mission edits patch only the selected fields at each position.
export type MissionOverrides = Partial<
  Record<Role, { main?: Partial<ProfileFields>; fallback?: Record<number, Partial<ProfileFields>> }>
>;

export type Role = "Project manager" | "Lead" | "Doer";
export const roles: Role[] = ["Project manager", "Lead", "Doer"];

export const pairs = [
  ["claude-opus-5-6", "gpt-6.3-astra"],
  ["claude-sonnet-5-6", "gpt-6.2-sol"],
] as const;

const opus = { account: "Most room", model: pairs[0][0], effort: "high", permission: "auto" };
const astra = { account: "Codex", model: pairs[0][1], effort: "high", permission: "auto-review" };

export const defaults: Record<Role, RoleProfiles> = {
  "Project manager": {
    main: { ...opus, model: pairs[1][0], effort: "medium" },
    fallback: [{ ...astra, model: pairs[1][1], effort: "medium" }],
  },
  Lead: { main: opus, fallback: [astra] },
  Doer: { main: astra, fallback: [opus] },
};

export const cases = [
  ["Usage limit", "After the turn, try the next profile for each role."],
  ["Sign-in expired or token failed", "Flag it for you. Queue the next profile now."],
  ["Model missing", "Try its match here, then the next profile."],
  ["Vendor down", "Retry, then try the next profile."],
  ["Machine away", "Ask first. Work may still be running."],
  ["No room anywhere", "Wait, ask for help and resume after reset."],
  ["Main profile recovers", "Keep running work in place. Start new work on main."],
] as const;

export const services = [
  {
    key: "demo-git",
    name: "Juniper",
    vendor: "GitHub",
    status: "Works",
    uses: ["Release notes", "Review builds"],
    detail: "Scopes · Issues, pull requests",
  },
  {
    key: "demo-cf",
    name: "Daylight",
    vendor: "Cloudflare",
    status: "Expires in 9 days",
    uses: ["Preview site"],
    detail: "Zones · garden.example, docs.example",
  },
];

export const demoCheck = {
  summary: "Simulated result · Compare sign-ins and usage timestamps. No model request.",
  reachable: "Example records agree",
  away: "Unreachable · Try later",
};

export const states = {
  good: "All good",
  low: "One low",
  dead: "Dead token",
  away: "Machine away",
  unknown: "Unknown room",
  empty: "No accounts",
  loading: "Loading",
  failed: "Read failed",
};

export type Snapshot = {
  logins: Login[];
  machines: { server: string; name: string; note: string }[];
  tools: string[];
  settings?: Extract<EnginesRead, { kind: "read" }>;
  partial?: boolean;
};

export const examples = resource({
  label: "accounts.examples",
  factory: (_, { clock }): Record<string, Snapshot> => {
    const machines = ["Studio", "Garden", "Loft"].map((name) => ({ name, server: name, note: "" }));
    const now = clock.currentTimeMillis();
    const ago = new Date(now - 5 * 60000).toISOString();

    const work: LoginPlace["work"] = [
      "Atlas / Search",
      "Orchard / Launch",
      "Index the library",
      "Review shortcuts",
    ].map((name, i) => ({
      id: "example-" + i,
      name,
      role: i < 2 ? "lead" : "doer",
      project: "",
      mission: "",
      running: i === 1,
      model: opus.model,
      permission: "auto",
      effort: "high",
    }));

    const settings: Snapshot["settings"] = {
      kind: "read",
      lead: { provider: "claude", model: opus.model },
      mode: "auto",
      thinking: "high",
      ctxMax: 400000,
      doerModes: ["auto", "auto-review"],
      rotation: null,
      sources: {
        appOverride: true,
        appRolling: false,
        reporterThinking: "high",
        doer: "codex/" + astra.model,
        controller: {
          lead: "claude/claude-opus-5-5",
          thinking: "medium",
          mode: "auto",
          accounts: ["Cedar", "Linden"],
          fallback: ["Harbor"],
          switchAt: 95,
        },
      },
    };

    return Object.fromEntries(
      Object.keys(states).map((state) => {
        const away = state === "away";
        const dead = state === "dead";
        const unknown = state === "unknown";
        const logins: Login[] = ["Cedar", "Linden", "Harbor", "Empty tool"].map((name, i) => {
          const token = i === 0 && dead;
          const left =
            [unknown || dead ? null : state === "low" ? 12 : 63, 81, 47, null][i] ?? null;
          const places: LoginPlace[] = machines
            .slice(0, i === 0 && away ? 3 : 1)
            .map(({ server, name: serverName }, index) => {
              const assigned = () =>
                index > 0
                  ? []
                  : i === 0
                    ? work
                    : i === 2
                      ? [
                          {
                            ...work[2],
                            id: "other",
                            name: "Sketch settings",
                            role: "doer",
                            mission: "",
                            project: "",
                            model: astra.model,
                            effort: "high",
                            permission: "auto-review",
                            running: false,
                          },
                        ]
                      : [];
              const jobs = assigned();
              const missing = i === 3 || index === 2;

              return {
                server,
                serverName,
                provider: name,
                enabled: true,
                signedIn: missing || token ? null : true,
                leads: jobs.filter((job) => job.role === "lead").length,
                chats: jobs.filter((job) => job.role !== "lead").length,
                work: jobs,
                ...(missing
                  ? {}
                  : {
                      check: {
                        ok: !token,
                        why: token ? "Token rejected" : "",
                        by: "usage" as const,
                        at: Date.parse(ago),
                      },
                    }),
              };
            });

          const status = () =>
            left === null
              ? ("notchecked" as const)
              : left < 25
                ? ("low" as const)
                : ("ready" as const);
          const row = (): Login => ({
            key: name,
            name,
            harness: ["claude", "claude", "codex", "gemini"][i] || "other",
            kind: token ? "token" : "subscription",
            places,
            status: status(),
            room: {
              left,
              source: left === null ? "none" : "usage",
              at: ago,
              resetsAt: left === null ? "" : new Date(now + (i + 1) * 5400000).toISOString(),
              ...(token ? { failed: { why: "Token rejected", at: ago } } : {}),
            },
          });
          return row();
        });
        return [
          state,
          {
            logins: state === "empty" ? logins.slice(-1) : logins,
            machines: machines
              .slice(0, away ? 3 : 1)
              .map((one, i) => ({ ...one, note: i === 2 ? "Unreachable" : "" })),
            tools: ["Claude Code", "Codex", "Gemini"],
            settings: state === "empty" ? undefined : settings,
          },
        ];
      }),
    );
  },
});
