import { resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";

const terminal = z.object({
  terminal: z.nullish(z.object({ id: z.string() })),
  error: z.nullish(z.string()),
});

const directory = z.object({ directoryPath: z.nullish(z.string()), error: z.nullish(z.string()) });

const opened = z.object({
  workspace: z.nullish(z.object({ id: z.string(), workspaceDirectory: z.string() })),
  error: z.nullish(z.string()),
});

/** Keep sign-in and status commands out of project folders. Share one background workspace
 * per daemon, including while several account checks are opening it. */
export const loginTerminal = resource({
  label: "paseo.login.terminal",
  depends: { link },
  factory: async ({ link }) => {
    const folder = async (server?: string) => {
      const name = ".mission-login-" + crypto.randomUUID();
      const made = directory.parse(
        await link.call("createProjectDirectory", [{ parentPath: "~", name }], server),
      );

      const dir = made.directoryPath;
      if (made.error || !dir?.startsWith("/") || !dir.endsWith("/" + name)) {
        throw new Error(made.error || "Paseo did not create the sign-in folder.");
      }
      return { dir, name };
    };

    const open = async (server?: string) => {
      const { dir, name } = await folder(server);
      const result = opened.parse(
        await link.call(
          "createWorkspace",
          [
            {
              source: { kind: "directory", path: dir },
              title: "Account sign-in",
              background: true,
              idempotencyKey: name,
            },
          ],
          server,
        ),
      );

      const space = result.workspace;
      if (result.error || !space?.id || space.workspaceDirectory !== dir) {
        throw new Error(result.error || "Paseo did not open the sign-in workspace.");
      }
      return { dir, workspaceId: space.id };
    };

    const spaces = new Map<string | undefined, ReturnType<typeof open>>();
    return async (server: string | undefined, title: string, args: string[]) => {
      const pending = spaces.get(server) ?? open(server);
      spaces.set(server, pending);
      try {
        const { dir, workspaceId } = await pending;
        const made = await link.call(
          "createTerminal",
          [dir, title, undefined, { workspaceId, command: "/bin/sh", args }],
          server,
        );
        const result = terminal.parse(made);
        if (!result.terminal?.id) throw new Error(result.error || "Paseo made no terminal.");
        return { id: result.terminal.id, dir };
      } catch (error) {
        if (spaces.get(server) === pending) spaces.delete(server);
        throw error;
      }
    };
  },
});
