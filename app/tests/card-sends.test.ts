import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { cardCheck } from "@/paseo/card-sends";

import { fakeLink, joining } from "./browser/paseo-side";

test("a card check with no outbox row answers gone", async () => {
  const fake = fakeLink([], false, { call: async () => undefined });
  const { live } = await joining(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [
      paseo({ store: { getItem: () => "[]", setItem: () => undefined }, go: () => undefined }),
    ],
  });
  try {
    const answer = await live.run(cardCheck, { input: { agent: "lead-app", id: "missing" } });
    expect(answer).toEqual({ kind: "gone" });
  } finally {
    await live.close();
  }
});
