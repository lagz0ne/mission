import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { LoginsRead } from "./account-contract";
import { bridge } from "./bridge";

// Accounts as logins, as a tab reads them (account-book.server.ts): each login once, with its servers.

/** The logins as last read; `loading` until the first read answers. */
export const loginBook = data<LoginsRead | { kind: "loading" }>({
  label: "accounts.logins",
  initial: { kind: "loading" },
});

/** Reads every server's logins through the server. */
export const readLogins = operation({
  label: "accounts.logins.read",
  input: z.object({}),
  depends: { read: bridge.api["accounts.book"], set: loginBook.controller },
  run: async ({ read, set }) => {
    const answer = await read
      .run({ input: {} })
      .catch(() => ({ kind: "failed", error: "Connection lost. Refresh to try again." }) as const);
    set.set(answer);
    return answer;
  },
});
