// Tinker's scope does not run in tla-ts 0.0.24 (docs/handoff/tlats.md), so a model makes the deps of a shipped op itself,
// from the op's own depends: the shipped resources and ops, down to the last one. A dep that must be made (a host, a
// cell) has no factory here: give such an op its deps by hand.

interface Dep { depends?: unknown; run?: unknown; factory?: unknown }

const depsOf = (x: Dep): Record<string, unknown> =>
  Object.fromEntries(Object.entries((x.depends ?? {}) as Record<string, Dep>).map(([name, dep]) => [name, made(dep)]));

const made = (dep: Dep): unknown => {
  const deps = depsOf(dep);
  if (typeof dep.run === "function") { const run = dep.run; return { run: (ctx: unknown): unknown => run(deps, ctx) }; }
  if (typeof dep.factory === "function") return dep.factory(deps, {});
  throw new Error("a dep with no body of its own: give it by hand");
};

/** A shipped op as a plain function of its input, on its own shipped deps. */
export const wired = <I, O>(op: { depends?: unknown; run: (deps: never, ctx: never) => O }): ((input: I) => O) => {
  const deps = depsOf(op);
  return (input) => op.run(deps as never, { input } as never);
};
