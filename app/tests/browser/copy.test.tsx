import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { inspect } from "@/inspect";
import type { CopyLine } from "@/inspect/copy-contract";
import { inspectErrors } from "@/inspect/errors";
import { pictureOf } from "@/inspect/tab";

// The copy a tab writes of its view for the server to draw: what is in it, what never is, and that the browser gets its
// turns while it is written. The server's drawing of one is in tests/draw.test.ts.

type Add = Extract<CopyLine, { op: "add" }>;

/** A tab, a server that keeps its pieces ("full" from the piece `stop` on), and the elements `html` in its page. */
async function tabWith(html: string, stop = Number.POSITIVE_INFINITY) {
  const pieces: CopyLine[][] = [];
  const took = operation({
    label: "test.copy.piece",
    input: inspect.api["inspect.piece"].input,
    run: (_, { input }) => {
      pieces[input.at] = input.lines;
      return { kind: input.at < stop ? ("taken" as const) : ("full" as const) };
    },
  });
  const none = operation({
    label: "test.copy.draw",
    input: inspect.api["inspect.draw"].input,
    run: () => ({ kind: "none" as const, why: "" }),
  });
  const late = operation({
    label: "test.copy.answer",
    input: inspect.api["inspect.answer"].input,
    run: () => ({ kind: "late" as const }),
  });
  const implement = { "inspect.piece": took, "inspect.draw": none, "inspect.answer": late };
  const tab = await createScope({
    capsules: [exits({ store: localStorage }), inspectErrors, inspect.api({ implement })],
  }).ready;
  const host = document.createElement("div");
  host.id = "copy-host";
  host.innerHTML = html;
  document.body.append(host);

  const lines = () => pieces.flat();
  const adds = () => lines().filter((one): one is Add => one.op === "add");
  return {
    pieces,
    host,
    write: (filter = "") => tab.run(pictureOf, { input: { filter } }),
    lines,
    /** the line of the element with this id in the page, and its texts */
    of: (id: string) => adds().find((one) => one.attrs.id === id),
    attrs: (id: string) => adds().find((one) => one.attrs.id === id)?.attrs ?? {},
    textOf: (id: string) => {
      const at = adds().find((one) => one.attrs.id === id)?.id;
      return lines().flatMap((one) => (one.op === "text" && one.in === at ? [one.text] : []));
    },
    close: async () => {
      host.remove();
      await tab.close();
    },
  };
}

test("the copy holds what the view shows: fields as they are, a password as dots, the scroll places", async () => {
  await page.viewport(800, 600);
  const { host, write, lines, of, attrs, textOf, close } = await tabWith(`
    <h1 id="head" class="big" onclick="go()" data-kind="x">Hello</h1>
    <a id="link" href="https://example.com/secret-path">a link</a>
    <input id="name" /><input id="secret" type="password" value="hush" />
    <input id="off" type="hidden" value="hidden-value" />
    <input id="tick" type="checkbox" />
    <textarea id="area"></textarea>
    <select id="pick"><option id="one">one</option><option id="two">two</option></select>
    <div id="roll" style="height:50px;overflow:auto"><p style="height:400px">long</p></div>
    <p id="gone" style="display:none">not shown</p>
    <img id="photo" src="https://example.com/private.png" style="width:40px;height:30px" alt="A photo" />
    <canvas id="chart" width="60" height="20"></canvas>
    <svg id="mark" viewBox="0 0 8 8" width="8" height="8"><path id="line" d="M0 0L8 8" /></svg>
    <script id="code">globalThis.copied = true</script>`);
  const field = <T extends Element>(id: string) => {
    const found = host.querySelector<T>("#" + id);
    if (!found) throw new Error("no " + id);
    return found;
  };
  field<HTMLInputElement>("name").value = "Ann";
  field<HTMLInputElement>("secret").value = "hush-hush";
  field<HTMLInputElement>("tick").checked = true;
  field<HTMLTextAreaElement>("area").value = "typed text";
  field<HTMLSelectElement>("pick").value = "two";
  field("roll").scrollTop = 120;

  const said = await write();
  expect(said).toMatchObject({
    of: "view",
    view: { width: 800, height: 600, scale: devicePixelRatio, touch: false },
    wrote: { changed: false },
    left: { img: 1, canvas: 1 },
    facts: { path: location.pathname + location.search, errors: [] },
  });

  expect(attrs("head")).toEqual({ id: "head", class: "big", "data-kind": "x" });
  expect(textOf("head")).toEqual(["Hello"]);
  expect(attrs("link")).toEqual({ id: "link", href: "#" });
  expect(attrs("name").value).toBe("Ann");
  expect(attrs("secret").value).toBe("•••••••••");
  expect(attrs("tick").checked).toBe("");
  expect(textOf("area")).toEqual(["typed text"]);
  expect([attrs("one").selected, attrs("two").selected]).toEqual([undefined, ""]);
  expect(of("roll")?.scroll).toEqual([0, 120]);
  expect(textOf("gone")).toEqual([]);
  expect(attrs("photo").style).toContain("width:40px;height:30px");
  expect(of("line")).toMatchObject({ tag: "path", ns: "svg", attrs: { d: "M0 0L8 8" } });
  expect(of("code")).toBeUndefined();

  const whole = JSON.stringify(lines());
  for (const never of ["hush", "hidden-value", "example.com", "not shown", "copied = true"]) {
    expect(whole).not.toContain(never);
  }
  await close();
});

test("a wrapper with no box of its own (display: contents) shows what is in it; in a hidden part it stays out", async () => {
  await page.viewport(800, 600);
  const { write, attrs, textOf, close } = await tabWith(`
    <div id="wrap" style="display:contents">
      <div id="inner" style="display:contents"><p id="deep">deep</p></div>
      <p id="off" style="display:none">off</p>
    </div>
    <div id="hidden" style="display:none">
      <div id="lost" style="display:contents"><p id="never">never</p></div>
    </div>
    <details id="shut"><summary>more</summary>
      <div id="folded" style="display:contents"><p id="under">under</p></div>
    </details>`);
  await write();

  expect(attrs("inner")).toEqual({ id: "inner", style: "display:contents" });
  expect(textOf("deep")).toEqual(["deep"]);
  expect(textOf("off")).toEqual([]);
  expect(attrs("hidden").id).toBe("hidden");
  for (const id of ["lost", "never", "under"]) expect(textOf(id)).toEqual([]);

  await close();
});

test("a chat's picture keeps its address only when it is in the view, on the screen, and Mission's server has it", async () => {
  await page.viewport(800, 600);
  const src = (name: string) => "/api/attachment?path=" + encodeURIComponent("/x/" + name + ".png");
  const size = 'style="width:40px;height:30px"';
  const { host, write, lines, close } = await tabWith(`
    <img id="shown" src="${src("shown")}&host=srv-far" ${size} />
    <img id="whole" src="${location.origin + src("whole")}" ${size} />
    <img id="broken" src="${src("broken")}" ${size} />
    <img id="outside" src="https://example.com${src("outside")}" ${size} />
    <img id="other" src="/api/health?path=other" ${size} />
    <div style="display:none"><img id="other-chat" src="${src("other-chat")}" ${size} /></div>
    <img id="unseen" src="${src("unseen")}" style="width:40px;height:30px;visibility:hidden" />
    <div style="height:2000px"></div>
    <img id="below" src="${src("below")}" ${size} />`);
  // no server is here: each but the broken one stands as loaded
  for (const image of host.querySelectorAll("img")) {
    if (image.id === "broken") continue;
    Object.defineProperties(image, { complete: { value: true }, naturalWidth: { value: 80 } });
  }

  await write();
  await close();
  // each address in the copy; the one in the hidden part (another chat) is not in it at all
  const kept = lines().flatMap((one) =>
    one.op === "add" && one.tag === "img" ? [[one.attrs.id, one.attrs.src ?? "empty"]] : [],
  );
  expect(Object.fromEntries(kept)).toEqual({
    shown: src("shown") + "&host=srv-far",
    whole: src("whole"),
    broken: "empty",
    outside: "empty",
    other: "empty",
    unseen: "empty",
    below: "empty",
  });
});

test("rows out of the view are left out but keep their height; a part of the view is cut to its box", async () => {
  await page.viewport(800, 600);
  const rows = Array.from(
    { length: 200 },
    (_, at) => `<p id="r${at}" style="height:57px;margin:0">row ${at}</p>`,
  );
  const { host, write, of, attrs, textOf, close } = await tabWith(rows.join(""));
  host.style.cssText = "height:300px;overflow:auto";
  host.scrollTop = 57 * 100;

  expect(await write("#r101")).toMatchObject({ of: "#r101", view: { clip: { height: 57 } } });
  expect(textOf("r101")).toEqual(["row 101"]);
  expect(textOf("r3")).toEqual([]);
  expect(attrs("r3").style).toContain("height:57px");
  expect(of("copy-host")?.scroll).toEqual([0, 5700]);

  expect(await write("#r3")).toMatchObject({
    error: "It is not in the view.",
    facts: { errors: [] },
  });
  expect(await write("#none")).toEqual({ error: "no element for #none" });
  await close();
});

test("a large view goes in pieces, with turns for the browser between them, and says when the page changed", async () => {
  const words = "a word ".repeat(40);
  const cells = Array.from({ length: 6000 }, () => `<i title="${words}">.</i>`).join("");
  const { host, pieces, write, close } = await tabWith(
    `<div style="font-size:1px;line-height:1px">${cells}</div>`,
  );

  // a change the page makes at its first turn after the writing began
  setTimeout(() => host.setAttribute("data-late", "1"), 0);
  const said = await write();
  expect(said).toMatchObject({ pieces: pieces.length, wrote: { changed: true } });
  expect(pieces.length).toBeGreaterThan(20);
  expect(Math.max(...pieces.map((one) => JSON.stringify(one).length))).toBeLessThan(60_000);
  await close();

  const refused = await tabWith("<p>hello</p>", 0);
  expect(await refused.write()).toMatchObject({ error: "The server could not take the copy." });
  await refused.close();
});
