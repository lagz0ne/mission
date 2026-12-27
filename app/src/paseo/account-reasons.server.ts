import { REFUSED } from "@repo/src/mission/accounts.ts";
import { resource } from "@tinkered/core";

import { UNPAID, unpaidWords } from "./account-contract";
import type { AccountCheck } from "./contract";

/** Judge on the server. A provider's sentence can contain a private path or login. */
export const accountReasons = resource({
  label: "accounts.reasons",
  factory: () => {
    const refused =
      /^(?:expired|rejected|signed out|not logged in|login refused|token expired|invalid api key|unauthorized|(?:HTTP )?401)$/i;
    // "Run ... to refresh it" alone does not mean the login was refused.
    const legacy =
      /^Login (?:rejected \(HTTP 40[13]\)\.|expired (?:just now|\d+[mhd] ago)\. Sign in again\.$)/;
    const unknown = "No answer from its last check";

    return {
      unknown,
      rejected: (text: string) =>
        [legacy, refused, REFUSED, unpaidWords].some((pattern) => pattern.test(text.trim())),

      reason(text: string, limited = false) {
        const why = text.replace(/^heartbeat failed: /, "").trim();
        if (unpaidWords.test(why)) return UNPAID;
        if (this.rejected(why) || /login refused|sign in again|token expired/i.test(why)) {
          return "Sign in again";
        }
        return limited ? "Limit reached" : unknown;
      },
      check(one: AccountCheck) {
        return { ...one, why: one.ok === false ? this.reason(one.why) : "" };
      },
    };
  },
});
