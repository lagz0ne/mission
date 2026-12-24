import { resource } from "@tinkered/core";

/**
 * One write of a server's config at a time. Paseo keeps a provider's env whole, so a write sends back every key it
 * read: read in the turn, never before it, or a write that ended meanwhile is undone (a token taken off comes back).
 */
export const configTurn = resource({
  label: "paseo.config.turn",
  factory: () => {
    const tails = new Map<string, Promise<unknown>>();
    return {
      run: <T>(at: string | undefined, work: () => Promise<T>): Promise<T> => {
        const next = (tails.get(at ?? "") ?? Promise.resolve()).then(work, work);
        tails.set(
          at ?? "",
          next.catch(() => undefined),
        );
        return next;
      },
    };
  },
});
