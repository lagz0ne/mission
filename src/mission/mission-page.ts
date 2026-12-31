import { posix } from "node:path";

/** A handoff that holds the mission page itself (mediator-2: the first message puts the page at its top). */
export const INLINE = /^## (?:Done when|Each round)\b/m;

/** The mission page of slug: the handoff file itself when it holds the page, else the page it names ("Mission page: `docs/missions/x.md`").
 *  read: a file of the checkout by its path from the root of it, null for none. text: "" when it cannot be read; items: the first line of each item of its Done when. */
export function pageAt(slug: string, read: (path: string) => string | null | undefined): { path: string; text: string; items: string[] } {
  const hf = `docs/handoff/${slug}.md`, ho = read(hf) ?? "";
  const own = INLINE.test(ho), hit = own ? null : /Mission page: `([^`\n]*)`/.exec(ho);
  // a page in the checkout only: a path from the root of it, none that leaves it (the handoff file is a lead's text)
  const raw = hit?.[1] ?? "", norm = posix.normalize(raw), inside = raw !== "" && !raw.startsWith("/") && norm !== ".." && !norm.startsWith("../");
  const path = own ? hf : inside ? raw : "", text = own ? ho : path !== "" ? (read(path) ?? "") : "";
  const sec = (text.split(/^## Done when[^\n]*$/m)[1] ?? "").split(/^## /m)[0] ?? "";
  // the list items at the start of a line (- * 1. 1)), none in a fenced block
  const body = sec.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");
  const items = [...body.matchAll(/^(?:[-*] |\d+[.)] )(.*)$/gm)].map((x) => x[1] ?? "").filter((x) => !/^[-*_\s]*$/.test(x));
  return { path, text, items };
}
