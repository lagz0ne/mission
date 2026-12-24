/** Ends the program once all it printed is out: a pipe holds 64 KB, and process.exit drops what its reader has not taken
 *  yet. A reader that went away ends the wait. In Bun only end waits: an empty write or writableLength says done at once. */
export async function quit(code: number): Promise<never> {
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise<void>((done) => { s.on("error", () => { done(); }); s.end(() => { done(); }); })));
  process.exit(code);
}
