import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { examples } from "@/paseo/one-fixtures";
import { plan, type Input } from "@/paseo/one-missions";
import { onePlace } from "@/shell/one-place";

test("off by default, including the empty token in the standalone examples", () => {
  expect(onePlace).toBe(false);
  expect(Object.keys(examples)).toEqual(["good", "low", "empty", "dead"]);
});

test("one destination for two missions, cancellation before and undo after the tap", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const accounts = examples.low?.accounts ?? [];
    const [source, spare, other, service] = accounts;
    if (!source || !spare || !other || !service) throw Error("missing example");

    const input = { accounts, source, action: "Move" as const };
    const choices = scope.run(plan, { input });
    expect(choices.step).toBe("choose");
    expect(choices.choices?.map((a) => a.name)).toEqual(["work@example.com", "ann@example.com"]);

    const cancel = scope.run(plan, { input: { ...input, action: "Cancel" } });
    expect(cancel.step).toBe("closed");
    expect(cancel.pending.size).toBe(0);

    const wrong = scope.run(plan, { input: { ...input, target: service.key } });
    expect(wrong.step).toBe("choose");
    expect(wrong.pending.size).toBe(0);

    const move = scope.run(plan, { input: { ...input, target: other.key } });
    expect(move.step).toBe("pending");
    expect(move.pending.get(source.key)).toEqual({ action: "Move", target: other.key });

    const closed = scope.run(plan, { input: { ...input, action: "Close", pending: move.pending } });
    expect(closed.step).toBe("closed");
    const reopened = scope.run(plan, {
      input: { ...input, action: "Move", pending: closed.pending },
    });
    expect(reopened.step).toBe("pending");

    const undo = scope.run(plan, {
      input: { ...input, action: "Undo", pending: reopened.pending },
    });
    expect(undo.step).toBe("closed");
    expect(undo.pending.size).toBe(0);
    expect(source.missions).toBe(2);
    expect(other.missions).toBe(2);
  } finally {
    await scope.close();
  }
});

test("removal needs a destination with work, explicit confirmation without, and supports undo", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const accounts = examples.good?.accounts ?? [];
    const [source, spare, , service] = accounts;
    if (!source || !spare || !service) throw Error("missing example");

    const input = { accounts, source, action: "Remove" as const };

    const pick = scope.run(plan, { input });
    expect(pick.step).toBe("choose");
    expect(pick.removing).toBe(true);

    const removal = scope.run(plan, { input: { ...input, target: spare.key } });
    expect(removal.pending.get(source.key)).toEqual({ action: "Remove", target: spare.key });

    const receiving = scope.run(plan, {
      input: { ...input, source: spare, pending: removal.pending },
    });
    expect(receiving.step).toBe("blocked");

    const noSpare = scope.run(plan, {
      input: { ...input, source: { ...service, vendor: "Only" } },
    });
    expect(noSpare.step).toBe("blocked");
    const blocked = scope.run(plan, {
      input: { ...input, source: { ...spare, otherWork: true }, target: "" },
    });
    expect(blocked.pending.size).toBe(0);

    const idle = scope.run(plan, { input: { ...input, source: spare } });
    expect(idle.step).toBe("confirm");
    expect(idle.pending.size).toBe(0);

    const confirm = scope.run(plan, { input: { ...input, source: spare, action: "Confirm" } });
    expect(confirm.step).toBe("pending");

    const undo = scope.run(plan, {
      input: { ...input, source: spare, action: "Undo", pending: confirm.pending },
    });
    expect(undo.pending.size).toBe(0);
  } finally {
    await scope.close();
  }
});

test("fake checks keep an old reading on failure, and the same sign-in only adds once", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const accounts = examples.dead?.accounts ?? [];
    const source = accounts[0];
    if (!source) throw Error("missing example");

    const run = (input: Input) => scope.run(plan, { input });
    expect(run({ accounts, source, action: "Check" }).step).toBe("checking");
    const checked = run({ accounts, source, action: "Checked" });
    expect(checked.added[0]).toMatchObject({ left: 63, age: 180, issue: "Sign-in expired" });

    const expired = run({ accounts, action: "Expired", target: "Codex" });
    expect(expired.step).toBe("service");
    expect(expired.message).toContain("expired");

    const wrong = run({ accounts, action: "Wrong", target: "Claude" });
    expect(wrong.step).toBe("token");
    expect(wrong.added).toEqual([]);

    const first = run({ accounts, action: "Finish", target: "Claude" });
    expect(first.added).toHaveLength(1);

    const again = run({
      accounts: [...accounts, ...first.added],
      added: first.added,
      action: "Finish",
      target: "Claude",
    });
    expect(again.added).toEqual(first.added);
    expect(again.key).toBe(first.key);
    expect(again.message).toBe("You already have this account");
  } finally {
    await scope.close();
  }
});
