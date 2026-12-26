import { data, operation } from "@tinkered/core";

import { bridge } from "./bridge";
import type { CloudAsk, CloudBook } from "./cloudflare-contract";

export const cloudBook = data<CloudBook | null>({ label: "cloudflare.book", initial: null });

/** A submitted form lends its paste once. The mutation's retained variables and the public book never hold it. */
type Command =
  | Exclude<CloudAsk, { action: "save" }>
  | { action: "paste"; form: HTMLFormElement; id?: string };

export const cloudAction = operation({
  label: "cloudflare.action",
  depends: { call: bridge.api["accounts.cloudflare"], book: cloudBook.controller },
  run: async ({ call, book }, { input }: { input: Command }) => {
    const ask = (): CloudAsk => {
      if (input.action !== "paste") return input;
      const { form, id } = input;
      const fields = new FormData(form);
      const text = (name: string) => {
        const value = fields.get(name);
        return typeof value === "string" ? value : "";
      };

      const field = form.elements.namedItem("token");
      if (field instanceof HTMLInputElement) field.value = "";
      return {
        action: "save",
        id,
        token: text("token"),
        name: text("name"),
        owned: fields.has("owned"),
        accountId: text("accountId"),
      };
    };
    try {
      const result = await call.run({ input: ask() });
      if (!result.error || input.action === "list") book.set(result);
      return result.error;
    } catch {
      const error = "Couldn’t reach Mission. Check Accounts again.";
      if (!book.get()) book.set({ error, keys: [], projects: {} });
      return error;
    }
  },
});
