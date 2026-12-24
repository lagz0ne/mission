import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { termNames } from "@/terms/name";

// One name for a terminal (src/terms/name.ts): the name given, else two words made from its id. The command line makes
// the same words (src/mission/term.ts): these ids and names are pinned in its test too.

const names = async () =>
  (await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready).resolve(
    termNames,
  );

test("the same id gives the same two words, on every call", async () => {
  const kit = await names();
  const pinned = {
    "f397eb6a-764e-4615-90df-1b15a8f84b07": kit.words("f397eb6a-764e-4615-90df-1b15a8f84b07"),
    "82a9ede2-611a-4530-ba07-1627cdc3871f": kit.words("82a9ede2-611a-4530-ba07-1627cdc3871f"),
    t1: kit.words("t1"),
  };
  expect(pinned).toEqual(PINNED);
  for (const [id, name] of Object.entries(pinned)) expect(kit.words(id)).toBe(name);
  expect(kit.words("t1")).toMatch(/^[a-z]+-[a-z]+$/);
});

test("a name given wins; one that says nothing does not count", async () => {
  const kit = await names();
  const id = "t1";
  const words = kit.words(id);

  expect(kit.of({ id, names: ["Approve faster release"] })).toBe("Approve faster release");

  // the owner record's first, then the lead's note, then Paseo's
  expect(kit.of({ id, names: ["", "Build", "Terminal 3"] })).toBe("Build");

  for (const none of ["For you: sudo true", "Terminal 6", "zsh", "-bash", "/bin/sh", "  ", ""]) {
    expect(kit.of({ id, names: [none] }), none).toBe(words);
  }

  // the command itself (the title the shell sets) is no name
  // a name stays as the shell's title moves: the title never names it, nor unnames it
  expect(kit.of({ id, names: [], paseo: "bun test", title: "bun test" })).toBe("bun test");
  expect(kit.of({ id, names: [], paseo: "bun test", title: "zsh" })).toBe("bun test");
  expect(kit.of({ id, names: [], title: "bun test" })).toBe(words);
  expect(kit.of({ id, names: ["Approve faster release"], paseo: "Build" })).toBe(
    "Approve faster release",
  );

  // an owner set keeps the name given, else Paseo's
  expect(kit.kept({ id, names: [], paseo: "Build", title: "bun test" })).toBe("Build");
  expect(kit.kept({ id, names: [] })).toBe("");
  expect(kit.kept({ id, names: ["Approve faster release"], paseo: "Build" })).toBe(
    "Approve faster release",
  );
  expect(kit.of({ id, names: [undefined, null] })).toBe(words);
});

test("what runs there: the title, else what the command line's name said; a long one cut in the middle", async () => {
  const kit = await names();

  expect(kit.command({ id: "t1", names: [], title: "bun test --watch" })).toBe("bun test --watch");
  // a shell's title says nothing; the command line's "For you:" name is a preview only (cut, its quotes gone)
  expect(kit.command({ id: "t1", names: ["For you: sudo true"], title: "zsh" })).toBe("");
  expect(kit.made({ id: "t1", names: ["For you: sudo true"], title: "zsh" })).toBe("sudo true");
  expect(kit.command({ id: "t1", names: ["Terminal 1"] })).toBe("");
  expect(kit.made({ id: "t1", names: ["Terminal 1"] })).toBe("");
  expect(kit.made({ id: "t1", names: [], paseo: "For you: sudo true" })).toBe("sudo true");
  // a command that ends in a shell's path is a command, not a shell
  expect(kit.command({ id: "t1", names: [], title: "docker exec -it app /bin/bash" })).toBe(
    "docker exec -it app /bin/bash",
  );
  expect(kit.command({ id: "t1", names: [], title: "/bin/zsh" })).toBe("");
  expect(kit.of({ id: "t1", names: ["ssh box /bin/sh"] })).toBe("ssh box /bin/sh");

  const long =
    "ssh -t deploy@example.invalid 'cd /srv/app && git pull && bun install && systemctl restart app'";
  const cut = kit.cut(long, 40);

  expect(cut).toHaveLength(40);
  expect(cut.startsWith("ssh -t deploy")).toBe(true);
  expect(cut.endsWith("restart app'")).toBe(true);
  expect(cut).toContain("…");
  expect(kit.cut("short", 40)).toBe("short");
});

/** Pinned: a change of the word lists or the hash is a change of every terminal's name, here and in the command line. */
const PINNED = {
  "f397eb6a-764e-4615-90df-1b15a8f84b07": "clever-newt",
  "82a9ede2-611a-4530-ba07-1627cdc3871f": "trusty-mole",
  t1: "honest-stork",
};

test("only generated twins get a piece, even when their last three characters match", async () => {
  const kit = await names();
  const first = { id: "t723abc", names: [] };
  const second = { id: "t820abc", names: [] };
  expect(kit.of(first)).toBe(kit.of(second));

  expect(kit.pieces([first, { ...second, names: [kit.of(first)] }]).size).toBe(0);
  expect(kit.pieces([first, { ...second, paseo: "Build" }]).size).toBe(0);
  expect(kit.pieces([first, second])).toEqual(new Map([[first.id, "3ab"], [second.id, "0ab"]]));
});
