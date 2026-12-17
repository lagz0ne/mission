// The disk of the cmd: the hash of an evidence file is that of its bytes, as sha256sum gives it.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { capsule, createScope, operation } from "@tinkered/core";

import { disk } from "../../server/disk.ts";

const sha = operation({ label: "test.sha", depends: { disk }, run: ({ disk }, { input }: { input: string }) => disk.sha256(input) });
const probe = capsule({ label: "probe", exports: { sha } });

test("sha256 hashes the bytes of a regular file, and nothing else", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-host-")), f = join(dir, "img.bin");
  const bytes = new Uint8Array(300).map((_, i) => (i * 151 + 7) % 256);
  writeFileSync(f, bytes);
  const p = probe();
  const live = await createScope({ capsules: [p] }).ready;
  expect(await live.run(p.sha, { input: f })).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
  expect(await live.run(p.sha, { input: dir })).toBeNull();
  expect(await live.run(p.sha, { input: join(dir, "none") })).toBeNull();
  await live.close();
});
