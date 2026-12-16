import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";

import { Markdown } from "@/components/markdown";

// A reply parses block by block while it streams; the blocks are the parser's own top-level blocks, so a cut never
// falls inside a fence or a list.

/** Draws `text` as markdown and gives back the page's element. */
async function drawn(text: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Markdown>{text}</Markdown>));

  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, close };
}

test("a fence of four backticks holds a fence of three and a blank line", async () => {
  const page = await drawn(
    "````md\n```ts\nconst a = 1;\n```\n\nafter the inner fence\n````\n\nThe end.",
  );
  expect(page.host.querySelectorAll("pre")).toHaveLength(1);
  expect(page.host.querySelector("pre")?.textContent).toContain("after the inner fence");
  expect(page.host.querySelector("p")?.textContent).toBe("The end.");
  await page.close();
});

test("a backtick fence holds a tilde line and a blank line", async () => {
  const page = await drawn("```\nfirst\n~~~\n\nsecond\n```\n\nThe end.");
  expect(page.host.querySelectorAll("pre")).toHaveLength(1);
  expect(page.host.querySelector("pre")?.textContent).toBe("first\n~~~\n\nsecond\n");
  await page.close();
});

test("a loose list stays one list, and an ordered one counts on", async () => {
  const loose = await drawn("- one\n\n- two\n\n- three");
  expect(loose.host.querySelectorAll("ul")).toHaveLength(1);
  expect(loose.host.querySelectorAll("li")).toHaveLength(3);
  await loose.close();

  const ordered = await drawn("1. one\n\n1. two\n\n1. three");
  expect(ordered.host.querySelectorAll("ol")).toHaveLength(1);
  expect(ordered.host.querySelectorAll("li")).toHaveLength(3);
  await ordered.close();
});

test("a fence indented by two spaces keeps its indent", async () => {
  const page = await drawn("para\n\n  ```js\n  a\n  ```\n\nend");
  expect(page.host.querySelector("pre code")?.textContent).toBe("a\n");
  await page.close();
});

test("a link defined by name inside a quote still links", async () => {
  const page = await drawn("> [a]: https://example.com/a\n\nSee [the link][a].");
  expect(page.host.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a");
  await page.close();
});

test("a reply drawn chunk by chunk ends as the whole reply drawn at once", async () => {
  const text =
    "# Title\n\nOne **bold** line.\n\n- a\n\n- b\n\n  more of b\n\n1. one\n\n1. two\n\n" +
    "````md\n```ts\nx\n```\n\ninside\n````\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\nThe end.";
  const once = await drawn(text);
  const whole = once.host.innerHTML;
  await once.close();

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  for (let at = 5; at < text.length + 5; at += 5) {
    await act(async () => root.render(<Markdown>{text.slice(0, at)}</Markdown>));
  }

  expect(host.innerHTML).toBe(whole);
  await act(async () => root.unmount());
  host.remove();
});

test("a text that grows after indented code or a tab-indented line splits as it does whole", async () => {
  for (const text of ["    c\n-\n  - y\n", ">\n\tt\n    c\n"]) {
    const once = await drawn(text);
    const whole = once.host.innerHTML;
    await once.close();

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    for (let at = 1; at <= text.length; at++) {
      await act(async () => root.render(<Markdown>{text.slice(0, at)}</Markdown>));
    }

    expect(host.innerHTML).toBe(whole);
    await act(async () => root.unmount());
    host.remove();
  }
});

test("a reply streams past a closed fence, and into a fence still open, as it draws whole", async () => {
  const texts = [
    "Intro.\n\n```ts\nconst a = 1;\n```\n\nAfter the fence.\n\nAnd more.",
    "Intro.\n\n````md\n```ts\nx\n```\n\nstill inside\n````\n\n- a\n\n- b",
    "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n\n- not a list\n\nmore",
  ];
  for (const text of texts) {
    const once = await drawn(text);
    const whole = once.host.innerHTML;
    await once.close();

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    for (let at = 1; at <= text.length; at++) {
      await act(async () => root.render(<Markdown>{text.slice(0, at)}</Markdown>));
    }

    expect(host.innerHTML).toBe(whole);
    await act(async () => root.unmount());
    host.remove();
  }
});

test("a tilde fence, an indented one, a longer close and a CRLF reply stream as they draw whole", async () => {
  const texts = [
    "a\n\n  ~~~\nx\n  ~~~~\n\nb\n\nc",
    "a\n\n~~~~~\nx\n~~~\n\nstill inside\n\nmore",
    "a\r\n\r\n```ts\r\nx\r\n```\r\n\r\nb\r\n\r\n- c\r\n\r\nd",
  ];
  const pres: number[] = [];
  for (const text of texts) {
    const once = await drawn(text);
    const whole = once.host.innerHTML;
    pres.push(once.host.querySelectorAll("pre").length);
    await once.close();

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    for (let at = 1; at <= text.length; at++) {
      await act(async () => root.render(<Markdown>{text.slice(0, at)}</Markdown>));
    }

    expect(host.innerHTML).toBe(whole);
    await act(async () => root.unmount());
    host.remove();
  }

  expect(pres).toEqual([1, 1, 1]);
});

test("two replies drawn in turn, and a text changed in its middle, draw as they do whole", async () => {
  const first = "One.\n\n- a\n\n- b\n\nTwo.\n\n```ts\nconst a = 1;\n```\n\nThree.";
  const second = "> quote\n\n1. one\n\n1. two\n\n    code\n\nEnd.";
  const wholes: string[] = [];
  for (const text of [first, second, first.replace("- b", "- changed")]) {
    const page = await drawn(text);
    wholes.push(page.host.innerHTML);
    await page.close();
  }

  const hosts = [document.createElement("div"), document.createElement("div")];
  hosts.forEach((one) => document.body.append(one));
  const roots = hosts.map((one) => createRoot(one));
  for (let at = 3; at < first.length + 3; at += 3) {
    await act(async () => roots[0]?.render(<Markdown>{first.slice(0, at)}</Markdown>));
    await act(async () => roots[1]?.render(<Markdown>{second.slice(0, at)}</Markdown>));
  }

  expect(hosts.map((one) => one.innerHTML)).toEqual([wholes[0], wholes[1]]);
  await act(async () => roots[0]?.render(<Markdown>{first.replace("- b", "- changed")}</Markdown>));
  expect(hosts[0]?.innerHTML).toBe(wholes[2]);
  await act(async () => roots.forEach((one) => one.unmount()));
  hosts.forEach((one) => one.remove());
});

test("paragraphs and a code block draw as written", async () => {
  const page = await drawn("One **bold**.\n\n```ts\nconst b = 2;\n```\n\nTwo.");
  expect([...page.host.querySelectorAll("p")].map((one) => one.textContent)).toEqual([
    "One bold.",
    "Two.",
  ]);
  expect(page.host.querySelector("pre code")?.textContent).toBe("const b = 2;\n");
  await page.close();
});

test("a code block has a copy button: it copies the code, says Copied, and copies without the clipboard API too", async () => {
  // the human, 12-16: "codeblock and meant to be copyable"
  const page = await drawn("Run it:\n\n```sh\nbun run check\n```\n\nThe end.");
  const button = page.host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']");
  if (!button) throw new Error("no copy button on the code block");

  // what it says goes to a screen reader beside the button, not inside its name
  const status = () => button.nextElementSibling;
  expect(status()?.getAttribute("role")).toBe("status");
  // the code stays the code: the button is beside it, not in it
  expect(page.host.querySelector("pre")?.textContent).toBe("bun run check\n");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await act(async () => button.click());
  await expect.poll(() => status()?.textContent).toBe("Copied");
  expect(button.textContent).toBe("Copied");
  expect(button.hasAttribute("data-copied")).toBe(true);
  expect(write).toHaveBeenCalledWith("bun run check");

  // a page the clipboard API refuses (plain http, no permission): the copy command, then focus back on the button
  write.mockRejectedValue(new Error("not allowed"));
  const copy = vi.spyOn(document, "execCommand").mockReturnValue(true);
  await act(async () => button.click());
  await expect.poll(() => copy.mock.calls.length).toBe(1);
  expect(copy).toHaveBeenCalledWith("copy");
  // said on the next frame (a second press clears it first, for a screen reader)
  await expect.poll(() => status()?.textContent).toBe("Copied");
  expect(document.activeElement).toBe(button);

  // neither works: it says so, and does not claim Copied
  copy.mockReturnValue(false);
  await act(async () => button.click());
  await expect.poll(() => status()?.textContent).toBe("Not copied");
  expect(button.hasAttribute("data-copied")).toBe(false);
  expect(button.hasAttribute("data-failed")).toBe(true);

  write.mockRestore();
  copy.mockRestore();
  await page.close();
});

test("a second press of copy starts its moment again: Copied is not cut short", async () => {
  const page = await drawn("```sh\nls\n```");
  const button = page.host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']");
  if (!button) throw new Error("no copy button on the code block");

  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await act(async () => button.click());
  await new Promise((done) => setTimeout(done, 1000));
  await act(async () => button.click());
  // past the first press's 1.5 s: the second's moment still runs
  await new Promise((done) => setTimeout(done, 700));
  expect(button.nextElementSibling?.textContent).toBe("Copied");
  await expect.poll(() => button.nextElementSibling?.textContent, { timeout: 3000 }).toBe("");

  write.mockRestore();
  await page.close();
});

test("a second press of copy clears its status, then says it again, so a screen reader hears it again", async () => {
  const page = await drawn("```sh\nls\n```");
  const button = page.host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']");
  const status = button?.nextElementSibling;
  if (!button || !status) throw new Error("no copy button or status");

  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await act(async () => button.click());
  await expect.poll(() => status.textContent).toBe("Copied");

  const said: string[] = [];
  const watch = new MutationObserver(() => said.push(status.textContent ?? ""));
  watch.observe(status, { childList: true, characterData: true, subtree: true });
  await act(async () => button.click());
  await expect.poll(() => said.at(-1)).toBe("Copied");
  expect(said.slice(-2)).toEqual(["", "Copied"]);

  watch.disconnect();
  write.mockRestore();
  await page.close();
});

test("two quick presses of copy say it once: the first frame is cancelled; the visible word is never blanked", async () => {
  const page = await drawn("```sh\nls\n```");
  const button = page.host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']");
  const status = button?.nextElementSibling;
  const shown = button?.querySelector("[data-copy-said]");
  if (!button || !status || !shown) throw new Error("no copy button, status or word");

  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const heard: string[] = [];
  const seen: string[] = [];
  const watch = new MutationObserver(() => heard.push(status.textContent ?? ""));
  watch.observe(status, { childList: true, characterData: true, subtree: true });
  const look = new MutationObserver(() => seen.push(shown.textContent ?? ""));
  look.observe(shown, { childList: true, characterData: true, subtree: true });

  await act(async () => {
    button.click();
    button.click();
  });
  await expect.poll(() => status.textContent).toBe("Copied");
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  expect(heard.filter((one) => one === "Copied")).toHaveLength(1);
  // a second press within the moment: the status is said again, the word on the button stays
  seen.length = 0;
  heard.length = 0;
  await act(async () => button.click());
  await expect.poll(() => heard.at(-1)).toBe("Copied");
  expect(heard.slice(-2)).toEqual(["", "Copied"]);
  expect(seen).not.toContain("");

  watch.disconnect();
  look.disconnect();
  write.mockRestore();
  await page.close();
});

test("with no clipboard API, copy runs the copy command inside the click, not after it", async () => {
  // a browser lets the copy command copy only in the click's own task: after an await it may refuse
  const page = await drawn("```sh\nls\n```");
  const button = page.host.querySelector<HTMLButtonElement>("button[aria-label='Copy code']");
  if (!button) throw new Error("no copy button on the code block");

  // a page on plain http has no navigator.clipboard
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  const copy = vi.spyOn(document, "execCommand").mockReturnValue(true);
  try {
    button.click();
    // no await between the click and this line: the command ran in the click
    expect(copy).toHaveBeenCalledWith("copy");
    await expect.poll(() => button.nextElementSibling?.textContent).toBe("Copied");
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
    copy.mockRestore();
  }
  expect(navigator.clipboard).toBeDefined();
  await page.close();
});
