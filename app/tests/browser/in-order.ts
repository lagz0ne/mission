/** A chat's line ids in order, from its `runs`: spaces part the lines, commas join the ids of a run of steps. */
export const inOrder = (runs: string) => runs.replaceAll("~", "");
