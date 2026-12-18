import { expect, test } from "bun:test";
import { inspectClaude } from "../scripts/ops-claude.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";

const markers = { project: ["project-rule", "project-skill"], home: ["home-rule", "home-skill"], b: ["b-rule", "b-skill"] };
const local = "You are the lead of the mission ops/probe";
const turn = { host: "b", stage: "reload", prompt: "fresh", previous: "prior", answer: "answer" } as const;
const body = {
  model: "test", stream: true, system: [{ type: "text", text: linkedLeadSkill }],
  messages: [
    { role: "user", content: markers.project.join(" ") },
    { role: "assistant", content: [{ type: "text", text: turn.previous }] },
    { role: "user", content: turn.prompt },
  ],
};

test("the ordinary control needs both markers from its own home and no lead instructions", () => {
  const control = { ...turn, stage: "control" as const, previous: undefined };
  const ordinary = { ...body, system: markers.b.join(" ") };
  inspectClaude(ordinary, control, markers);
  for (const system of ["", markers.b[0], markers.home.join(" "), ordinary.system + local, ordinary.system + linkedLeadSkill]) {
    expect(() => inspectClaude({ ...body, system }, control, markers)).toThrow();
  }
});

test("Claude needs both project markers and only the right lead instructions", () => {
  inspectClaude(body, turn, markers);
  const trailing = { role: "system", content: "context" };
  inspectClaude({ ...body, messages: [...body.messages, trailing] }, turn, markers);
  expect(() => inspectClaude({ ...body, messages: [...body.messages.slice(0, -1), { ...trailing, content: turn.prompt }] }, turn, markers)).toThrow();
  inspectClaude({ ...body, system: local }, { ...turn, host: "home" }, markers);
  for (const system of ["", local, local + linkedLeadSkill]) {
    expect(() => inspectClaude({ ...body, system }, turn, markers)).toThrow();
  }
  for (const value of [...markers.home, ...markers.b]) {
    const leaked = { ...body, metadata: value };
    expect(() => inspectClaude(leaked, turn, markers)).toThrow();
  }
  for (const content of markers.project) {
    expect(() => inspectClaude({ ...body, messages: [{ role: "user", content }, ...body.messages.slice(1)] }, turn, markers)).toThrow();
  }
});

test("Claude reload requires the exact prior assistant reply and fresh final user prompt", () => {
  const [first, prior, last] = body.messages;
  for (const messages of [[first, last], [first, { ...prior, role: "user" }, last],
    [first, { ...prior, content: "prior extra" }, last], [first, last, prior], [first, prior, { ...last, content: "other" }]]) {
    expect(() => inspectClaude({ ...body, messages }, turn, markers)).toThrow();
  }
});
