import { z } from "zod/mini";

// The role prompts page: the server runs `mission rules --roles --json` and the answer crosses this schema once.
// A real answer is version 1 with all four roles; any other JSON is an error the page shows without a half page.

export const rolePromptRoles = ["manager", "lead", "doer", "reviewer"] as const;
export type RolePromptRole = (typeof rolePromptRoles)[number];

const given = z.enum(["system", "first-message"]);

export const rolePromptAnswer = z.object({
  version: z.literal(1),
  command: z.string().check(z.regex(/^[0-9a-f]{7,40}$/)),
  roles: z
    .array(
      z.object({
        role: z.enum(rolePromptRoles),
        given,
        text: z.string().check(z.minLength(1)),
      }),
    )
    .check(z.minLength(4))
    .check(z.maxLength(4)),
});

export type RolePrompt = z.infer<typeof rolePromptAnswer>["roles"][number];

export type RolePromptsRead =
  | { kind: "read"; command: string; roles: readonly RolePrompt[] }
  | { kind: "old" }
  | { kind: "failed" };
