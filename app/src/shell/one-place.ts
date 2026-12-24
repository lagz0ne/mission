// Only the serving process selects the option. Bookmarks and query strings cannot turn it on.
export const onePlace = globalThis.document?.documentElement.dataset.onePlace === "1";
