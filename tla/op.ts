// Tinker's scope does not run in tla-ts 0.0.24 (docs/handoff/tlats.md), so a model makes the deps of a shipped op itself,
// from the op's own depends: the shipped resources and ops, down to the last one. A dep that
// reaches out of the process (a call, a host) or holds state (a cell) is given by hand.

interface Dep { depends?: unknown; run?: unknown; factory?: unknown }

export const depsOf = (x: Dep, given: Record<string, unknown> = {}): Record<string, unknown> =>
  Object.fromEntries(Object.entries((x.depends ?? {}) as Record<string, Dep>).map(([name, dep]) => [name, name in given ? given[name] : made(dep)]));

const made = (dep: Dep): unknown => {
  const deps = depsOf(dep);
  if (typeof dep.run === "function") { const run = dep.run; return { run: (ctx: unknown): unknown => run(deps, ctx) }; }
  if (typeof dep.factory === "function") return dep.factory(deps, {});
  throw new Error("a dep with no body of its own: give it by hand");
};

/** A shipped op as a plain function of its input, on its own shipped deps, but for the ones given. */
export const wired = <I, O>(op: { depends?: unknown; run: (deps: never, ctx: never) => O }, given?: Record<string, unknown>): ((input: I) => O) => {
  const deps = depsOf(op, given);
  return (input) => op.run(deps as never, { input } as never);
};
