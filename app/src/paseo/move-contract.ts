import { z } from "zod/mini";

export const profileName = z
  .string()
  .check(z.regex(/^(?!sk[-_]|gh[pousr]_|github_pat_|eyJ|[a-f0-9]{32})[a-z0-9][a-z0-9_.-]{0,63}$/i));

export const missionKey = z.string().check(z.regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/));

const mark = z.string().check(z.regex(/^move:[0-9a-f]{12}$/));

export const moveRequest = z.union([
  z.strictObject({ kind: z.literal("list") }),
  z.strictObject({
    kind: z.literal("check"),
    mission: missionKey,
    part: z.literal("lead"),
    server: z.string(),
    agent: z.string(),
    from: profileName,
    to: profileName,
    fromMark: mark,
    toMark: mark,
  }),
]);

export type MoveRequest = z.infer<typeof moveRequest>;

export type MoveLogin = {
  mark: string;
  profile: string;
  name: string;
  room?: { left: number; at: string };
};

export type MoveRow = {
  mission: string;
  agent: string;
  server: string;
  machine: string;
  linked: boolean;
  reach?: string;
  model: string | null;
  vendor: string;
  current: MoveLogin;
  choices: MoveLogin[];
  doers: { vendor: string; login: MoveLogin; model: string | null }[];
  tools: string[];
};

export type MoveAnswer = {
  version: 1;
  mission: string;
  part: "lead";
  from: string;
  to: string;
  canMove: boolean;
  since: string;
  checkId: string;
  checks: { code: string; ok: boolean; message: string }[];
  stays: { kind: "workspace"; name: string; why: string }[];
};

export type MoveReply =
  | { kind: "list"; rows: MoveRow[] }
  | { kind: "check"; answer: MoveAnswer }
  | { kind: "unsupported" }
  | { kind: "unanswered" }
  | null;
