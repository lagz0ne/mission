// The panel's side of a reverse inspection (server/inspect.ts): it takes each ask for it while it is open and answers
// once, by a call. Read only: it reads its own state and, on the web, the elements it draws; it runs nothing it is sent.
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useMemo, useRef } from "react";
import { panelAnswer, panelAsks } from "../shared/contracts.ts";
import type { PanelAsk } from "../shared/contracts.ts";

/** One line of text, cut to `most` characters. */
const cut = (text: string, most: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > most ? line.slice(0, most) + "…" : line;
};

/**
 * What the panel draws, read from its root element: on the web (react-native-web) a View's ref is a DOM element, so its
 * lines of text and its buttons, each with its box. Elsewhere there is no DOM, and the answer says so.
 */
export function screenOf(root: unknown, filter: string): unknown {
  const node = Object(root);
  if (typeof Reflect.get(node, "innerText") !== "string" || typeof Reflect.get(node, "querySelectorAll") !== "function") {
    return { error: "no DOM here: only the web app draws elements; ask state instead" };
  }
  const needle = filter.toLowerCase();
  // the filter first, on the whole text; then the cut and the limit
  const lines = String(Reflect.get(node, "innerText")).split("\n").filter((one) => one.trim() !== "" && one.toLowerCase().includes(needle)).map((one) => cut(one, 300));
  const buttons = [...Reflect.apply(Reflect.get(node, "querySelectorAll"), node, ["[role=button]"]) as Iterable<unknown>].filter((one) => String(Reflect.get(Object(one), "innerText") ?? "").toLowerCase().includes(needle)).slice(0, 200).map((one) => {
    const el = Object(one), box = Object(Reflect.apply(Reflect.get(el, "getBoundingClientRect"), el, []));
    return {
      text: cut(String(Reflect.get(el, "innerText") ?? ""), 80),
      selected: Reflect.apply(Reflect.get(el, "getAttribute"), el, ["aria-selected"]) === "true",
      box: [box.x, box.y, box.width, box.height].map((n: unknown) => Math.round(Number(n))),
    };
  });
  return { lines: lines.slice(0, 400), buttons };
}

/** The answer to one ask: where the panel is, what it holds, or what it draws. */
export function answerOf(ask: PanelAsk, where: Record<string, unknown>, state: () => unknown, root: unknown): unknown {
  switch (ask.what) {
    case "where": return { ...where, at: new Date().toISOString() };
    case "state": return state();
    case "screen": return screenOf(root, ask.filter);
  }
}

/** Answers the plugin's asks while the panel is open. `where` and `state` are read at each ask. */
export function usePanelInspect(where: Record<string, unknown>, state: () => unknown) {
  // randomUUID is missing outside a secure context: the panel draws anyway
  const panel = useMemo(() => (typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`), []);
  const root = useRef<unknown>(null);
  const answer = useRpc(panelAnswer);
  const now = useRef({ where, state, answer });
  now.current = { where, state, answer };
  useSubscription(panelAsks, { panel }, (ask) => {
    const { where, state, answer } = now.current;
    let body: unknown;
    try { body = answerOf(ask, { panel, ...where }, state, root.current); } catch (err) { body = { error: String(err) }; }
    void answer({ panel, id: ask.id, body }).catch(() => undefined);
  });
  return root;
}
