import { coordination, managerUpdate } from "@repo/shared/manager-send.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import type { Line } from "@/paseo/feed";
import { peerOf } from "@/paseo/peer";

// The human, 12-24: "The inner message, coordinator message on the project manager should be displayed differently,
// don't display those as my message." A lead's coordination and the coordinator's wake, from the real functions that write
// them (shared/manager-send.ts), show as their sender's; the human's own text that only looks like them stays theirs.

const said = (text: string): Line["item"] => ({ type: "user_message", text, messageId: "u1" });

const read = async (text: string) => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const peer = scope.resolve(peerOf).of(said(text));
  await scope.close();
  return peer;
};

const target = { p: "alpha", s: "levuh-r" };
const flags = { own: false, fyi: false, now: false, remote: false };

const coord = (text: string, more: Partial<typeof flags> = {}) => {
  const out = coordination("alpha/muke-zamur", target, text, { ...flags, ...more });
  if (out === undefined) throw new Error("no coordination text");
  return out;
};

test("the coordinator's wake shows from Project coordinator, its project beside it", async () => {
  const text = managerUpdate("alpha");
  expect(await read(text)).toEqual({
    kind: "coordination",
    from: "Project coordinator",
    notes: [{ from: "Project coordinator", meta: "alpha", text }],
  });
  expect((await read(managerUpdate("my.proj-2")))?.from).toBe("Project coordinator");
});

test("a lead's coordination shows from that lead, its text without the head line, its flags beside it", async () => {
  expect(await read(coord("the build is green\n\n- one\n- two"))).toEqual({
    kind: "coordination",
    from: "alpha/muke-zamur",
    notes: [{ from: "alpha/muke-zamur", meta: "", text: "the build is green\n\n- one\n- two" }],
  });
  expect((await read(coord("stop", { own: true, now: true, remote: true })))?.notes).toEqual([
    { from: "alpha/muke-zamur", meta: "--ask --now, on another host", text: "stop" },
  ]);
});

test("every mix of flags coordination writes is read: its sender and its text", async () => {
  const mixes = Array.from({ length: 16 }, (_, at) => ({
    own: at % 2 > 0,
    fyi: at % 4 > 1,
    now: at % 8 > 3,
    remote: at > 7,
  }));
  for (const mix of mixes) {
    const peer = await read(coord("a note", mix));
    expect({ ...mix, from: peer?.from, text: peer?.notes[0]?.text }).toEqual({
      ...mix,
      from: "alpha/muke-zamur",
      text: "a note",
    });
  }
});

test("inside Paseo's wrapper, each is read the same: its own sender, the head line not shown again", async () => {
  const tag = 'kind="agent-message" source-agent-id="a9" source-agent-title="m: alpha/muke-zamur"';
  const whole = await read(`<paseo-message ${tag}>\n${coord("hi")}\n</paseo-message>`);
  const end = await read(`${coord("hi")}\n<paseo-message ${tag}/>`);
  for (const peer of [whole, end]) {
    expect(peer).toEqual({
      kind: "coordination",
      from: "alpha/muke-zamur",
      notes: [{ from: "alpha/muke-zamur", meta: "", text: "hi" }],
    });
  }
  expect((await read(`${managerUpdate("alpha")}\n<paseo-message ${tag}/>`))?.from).toBe(
    "Project coordinator",
  );
});

test("the human's own text that only looks like them stays theirs", async () => {
  const update = managerUpdate("alpha");
  const note = coord("the build is green");
  const mine = [
    "Project coordination only matters if the leads agree.",
    "Project coordination only. Lead activity changed.",
    "Look at this: " + update,
    "> " + update,
    update + " And then fix the login.",
    update.replace("mission news alpha", "mission news beta"),
    update.replace("Stay silent", "Speak up"),
    "Why did I get this?\n\n" + note,
    "> " + note,
    note.replace("no human mandate", "a human mandate"),
    note.replace("(plain,", "(--loud,"),
    note.replace("(plain,", "(--now --ask,"),
    note.replace("\n", " "),
    note.replace("for alpha/levuh-r", "for beta/levuh-r"),
    "Coordination from the lead of alpha/muke-zamur is late; please check.\nthanks",
    "Fix the login error.",
  ];
  for (const text of mine) {
    expect({ text, peer: await read(text) }).toEqual({ text, peer: undefined });
  }
});
