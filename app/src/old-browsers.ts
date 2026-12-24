// Load before the router and Tinker. Safari before 17.4 lacks these methods.
function any(signals: AbortSignal[]) {
  const combined = new AbortController();
  for (const source of signals) {
    if (source.aborted) {
      combined.abort(source.reason);
      break;
    }
    // Abort removes the listeners on all the other sources too.
    source.addEventListener("abort", () => combined.abort(source.reason), {
      signal: combined.signal,
    });
  }
  return combined.signal;
}

function withResolvers<T>() {
  let resolve!: PromiseWithResolvers<T>["resolve"];
  let reject!: PromiseWithResolvers<T>["reject"];
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function groupBy<K, T>(items: Iterable<T>, keyOf: (item: T, index: number) => K) {
  const groups = new Map<K, T[]>();
  let index = 0;
  for (const item of items) {
    const key = keyOf(item, index++);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

AbortSignal.any ??= any;
Promise.withResolvers ??= withResolvers;
Map.groupBy ??= groupBy;

export {};
