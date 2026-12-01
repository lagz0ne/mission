/** The missions in the order the reader saw them: known ones stay in place, a new one comes first, a gone one leaves.
 *  So a line that a lead writes does not move the chips under the finger. */
export function keepOrder(seen: readonly string[], now: readonly string[]): string[] {
  const live = new Set(now), known = new Set(seen);
  return [...now.filter((k) => !known.has(k)), ...seen.filter((k) => live.has(k))];
}
