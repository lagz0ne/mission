// The mark that says which question of the human a reply answers (shared/answers.ts): how words compare, and what a person
// reads of a reply that has one, a broken one, or half of one.
import { expect, test } from "bun:test";

import { names, topOf, wordsOf } from "../shared/answers.ts";

const says = (mark: string, question: string): boolean => names(wordsOf(mark), wordsOf(question));

test("words: small letters, letters with their accents and numbers, one space for each other sign", () => {
  expect(wordsOf("  Don't  STOP — v2.0, `now`?! ")).toBe("don t stop v2 0 now");
  expect(wordsOf("??")).toBe("");
  // the same word made of one sign or of two; an accent makes another word
  expect(wordsOf("m\u{e1}y")).toBe(wordsOf("ma\u{301}y"));
  expect(wordsOf("vi\u{1ec7}c")).toBe(wordsOf("vie\u{323}\u{302}c"));
  expect(wordsOf("ma")).not.toBe(wordsOf("m\u{e1}"));
});

test("a mark names a question by whole words from its start: 3 to 20, or all of it", () => {
  const long = "How do I move the app to the new host without a stop?";
  expect(says("how do i move the app to the", long)).toBe(true);
  expect(says("how do i", long)).toBe(true);
  expect(says("how do", long)).toBe(false);
  expect(says("how do i mov", long)).toBe(false);
  expect(says("do i move", long)).toBe(false);
  // fewer than 3 words: only the whole question
  expect(says("why", "Why?")).toBe(true);
  expect(says("why", "Why not?")).toBe(false);
  expect(says("", "??")).toBe(false);

  const many = Array.from({ length: 25 }, (_, at) => `w${at}`);
  expect(says(many.slice(0, 20).join(" "), many.join(" "))).toBe(true);
  expect(says(many.slice(0, 21).join(" "), many.join(" "))).toBe(false);
  expect(says(many.join(" "), many.join(" "))).toBe(false);
});

test("signs in the first words of a question do not matter, on either side", () => {
  const asked = `Is "a<b>" --> \`x\` right?`;
  expect(says("is a b x right", asked)).toBe(true);
  expect(says("isn't it", "Isn’t it?")).toBe(true);
});

const top = (text: string, writing = false) => {
  const { text: shown, marks, broken, quiet } = topOf(text, writing);
  return { shown, marks, broken, quiet };
};

test("right marks at the top are taken off, one for each line, after the quiet mark", () => {
  expect(top("<!-- answers: how do i -->\n<!-- answers: and why not -->\nLike this.")).toEqual({
    shown: "Like this.", marks: ["how do i", "and why not"], broken: false, quiet: false,
  });
  expect(top("<!-- quiet -->\r\n<!-- answers: how do i -->\r\nLike this.")).toEqual({
    shown: "Like this.", marks: ["how do i"], broken: false, quiet: true,
  });
  // the other way round: no mark shows, the answer counts, and the reply is not quiet
  expect(top("<!-- answers: how do i -->\n<!-- quiet -->\nLike this.")).toEqual({
    shown: "Like this.", marks: ["how do i"], broken: false, quiet: false,
  });
  expect(top("<!-- answers: how do i -->")).toMatchObject({ shown: "", marks: ["how do i"] });
});

test("a line like it lower down, in code or in a quote is text", () => {
  for (const text of [
    "Hello.\n<!-- answers: how do i -->",
    "```\n<!-- answers: how do i -->\n```",
    "> <!-- answers: how do i -->\nYes.",
    "\n<!-- answers: how do i -->\nYes.",
    "`<!-- answers: how do i -->` is the mark.",
    "<!-- a note -->\n<!-- answers: how do i -->",
  ]) expect(top(text)).toEqual({ shown: text, marks: [], broken: false, quiet: false });
});

test("a broken mark gives no match, shows no mark, and hides none of the agent's words", () => {
  const no = { marks: [], broken: true, quiet: false };
  expect(top("<!-- answers: how do i\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!-- answers: a b c --><!-- answers: d e f -->\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!-- answers: -->\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!-- answers:  -->\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!-- answers: ?! -->\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!-- Answers: how do i -->\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!--answers : how do i-->\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!-- answers:  how do i -->\nLike this.")).toEqual({ ...no, shown: "Like this." });
  expect(top("<!-- answers: how do i --> Like this.\nAnd so.")).toEqual({ ...no, shown: "Like this.\nAnd so." });
  // no end and a whole answer on the line: the answer stays
  const words = Array.from({ length: 21 }, (_, at) => `w${at}`).join(" ");
  expect(top(`<!-- answers: ${words}\nMore.`)).toEqual({ ...no, shown: `${words}\nMore.` });
  // a right one beside it still counts
  expect(top("<!-- answers: how do i -->\n<!-- answers: -->\nLike this.")).toEqual({ ...no, marks: ["how do i"], shown: "Like this." });
});

test("while the reply is written, no part of a mark shows, at any sign", () => {
  const whole = "<!-- quiet -->\n<!-- answers: how do i -->\n<!-- answers: and why not -->\nLike this.";
  for (let at = 0; at <= whole.length; at++) {
    const { shown } = top(whole.slice(0, at), true);
    expect("Like this.".startsWith(shown), whole.slice(0, at)).toBe(true);
  }
  // what only looks like one shows as soon as it cannot be one
  // more words than a mark may have: it can still end, so it waits too
  const long = `<!-- answers: ${Array.from({ length: 25 }, (_, at) => `w${at}`).join(" ")}`;
  expect(top(long, true).shown).toBe("");
  expect(top(`${long} -->\nLike this.`).shown).toBe("Like this.");
  expect(top(long).shown).toContain("w0 w1");
  expect(top("<!-- a", true).shown).toBe("");
  expect(top("<!-- a note", true).shown).toBe("<!-- a note");
  expect(top("<", true).shown).toBe("");
  // the reply ended there: a sign alone is what the agent wrote
  expect(top("<").shown).toBe("<");
});

test("a quiet mark alone on the last line counts and comes off, and a middle one never shows", () => {
  expect(top("Working.\n\n<!-- quiet -->")).toEqual({
    shown: "Working.", marks: [], broken: false, quiet: true,
  });
  expect(top("Working.\n<!-- quiet -->\n")).toEqual({
    shown: "Working.", marks: [], broken: false, quiet: true,
  });
  expect(top("One.\n<!-- quiet -->\nTwo.")).toEqual({
    shown: "One.\nTwo.", marks: [], broken: false, quiet: false,
  });
  expect(top("<!-- quiet -->\nBody\n<!-- quiet -->")).toEqual({
    shown: "Body", marks: [], broken: false, quiet: true,
  });
});

test("a quiet mark in a code fence stays text and does not make the reply quiet", () => {
  expect(top("```\n<!-- quiet -->\n```")).toEqual({
    shown: "```\n<!-- quiet -->\n```", marks: [], broken: false, quiet: false,
  });
  expect(top("Text.\n~~~\n<!-- quiet -->\n~~~")).toEqual({
    shown: "Text.\n~~~\n<!-- quiet -->\n~~~", marks: [], broken: false, quiet: false,
  });
  expect(top("<!-- quiet -->\n```\n<!-- quiet -->\n```")).toEqual({
    shown: "```\n<!-- quiet -->\n```", marks: [], broken: false, quiet: true,
  });
});

test("while the reply is written, a half or full last-line mark never shows", () => {
  for (const text of [
    "Working.\n<!-- qui",
    "Working.\n<!-- quiet -->",
    "Working.\n<",
    "Working.\n<!-- a",
  ]) {
    const { shown } = top(text, true);
    expect(shown.includes("<!--"), text).toBe(false);
    expect(shown.startsWith("Working."), text).toBe(true);
  }
  expect(top("Working.\n<!-- qui", true).shown).toBe("Working.");
  expect(top("Working.\n<!-- quiet -->", true).shown).toBe("Working.");
  expect(top("Working.\n<!-- quiet -->").quiet).toBe(true);
  // In a fence it is still text while written.
  expect(top("```\n<!-- qui", true).shown).toBe("```\n<!-- qui");
});

test("return 1: a closing fence needs at most three spaces, and CRLF last mark leaves no carriage return", () => {
  const four = "```\n<!-- quiet -->\n    ```\n<!-- quiet -->";
  expect(top(four)).toEqual({
    shown: four, marks: [], broken: false, quiet: false,
  });
  expect(top("```\n<!-- quiet -->")).toEqual({
    shown: "```\n<!-- quiet -->", marks: [], broken: false, quiet: false,
  });
  expect(top("```\nline\n```\n<!-- qui", true).shown).toBe("```\nline\n```");
  expect(top("```\nline\n    ```\n<!-- qui", true).shown).toBe("```\nline\n    ```\n<!-- qui");
  expect(top("Working.\r\n<!-- quiet -->")).toEqual({
    shown: "Working.", marks: [], broken: false, quiet: true,
  });
  expect(top("Working.\r\n<!-- quiet -->\r\n")).toEqual({
    shown: "Working.", marks: [], broken: false, quiet: true,
  });
});
