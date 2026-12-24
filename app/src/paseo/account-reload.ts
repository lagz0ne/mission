import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { reloadAsk, type OldPlace, type ReloadAsk } from "./account-reload-contract";
import { bridge } from "./bridge";

// The chats that still run on an account's old login, as a tab shows them (account-reload.server.ts). They reload only
// when the human presses the button.

/** The old chats by account and server; again: something may still change there, so it is read again while it shows. */
export const oldLogins = data<{ places: readonly OldPlace[]; again: boolean }>({
  label: "accounts.old.book",
  initial: { places: [], again: false },
});

/** Reads the old chats. A server that does not answer keeps the ones it had; a failed read keeps them all. */
export const readOld = operation({
  label: "accounts.old.load",
  input: z.object({}),
  depends: { read: bridge.api["accounts.old"], book: oldLogins.controller },
  run: async ({ read, book }) => {
    const said = await read.run({ input: {} }).catch(() => null);
    if (said?.kind !== "read") return { kind: "failed" } as const;

    const kept = book.get().places.filter((one) => said.silent.includes(one.server));
    const places = [...said.places, ...kept];
    book.set({ places, again: said.signing || said.silent.length > 0 || places.length > 0 });
    return { kind: "read" } as const;
  },
});

/** What one place's reload could not do, as lines: each chat that did not reload, by name. */
const reloadPlace = operation({
  label: "accounts.old.place",
  depends: { reload: bridge.api["accounts.reload"] },
  run: async ({ reload }, { input }: { input: ReloadAsk }): Promise<string[]> => {
    const said = await reload.run({ input }).catch(() => null);
    if (!said) return ["Connection lost. Try again."];
    if (said.kind === "refused") return [said.why];

    return said.failed.map((one) => `Could not reload ${one.name}: ${one.why}`);
  },
});

/** The button: the chats at rest on these places reload, then the line reads again. */
export const reloadOld = operation({
  label: "accounts.old.reload",
  input: z.object({ places: z.array(reloadAsk) }),
  depends: { reloadPlace, readOld },
  run: async ({ reloadPlace, readOld }, { input }) => {
    const failed: string[] = [];
    for (const { server, provider } of input.places) {
      failed.push(...(await reloadPlace.run({ input: { server, provider } })));
    }

    await readOld.run({ input: {} });
    return { kind: "done", failed } as const;
  },
});
