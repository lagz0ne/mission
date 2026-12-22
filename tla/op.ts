// Tinker's scope does not run in tla-ts 0.0.24 (docs/handoff/tlats.md), so a model calls the body of a shipped op itself.

/** Runs an op's body with the deps a model gives it by hand. */
export const body = <O>(op: { run: (deps: never, ctx: never) => O }, deps: unknown, input: unknown): O => op.run(deps as never, { input } as never);
