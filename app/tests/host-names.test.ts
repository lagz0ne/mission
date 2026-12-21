import { joinHosts, type HostWords, type PaseoHost } from "@repo/server/host-list.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { hostNames } from "@/paseo/far-names.server";

// The board finds a ledger's host by the name `mission start --host` took (bugee xr2 item 8). The page cannot load the
// CLI's host list (it reads the disk), so the app has its own copy of the naming rule: this holds the two the same.

const word = (key: string, serverId = ""): HostWords => ({ key, serverId, port: 0, projects: {} });

const row = (serverId: string, label = "", online = true): PaseoHost => ({
  label,
  serverId,
  online,
});

const cases: [string, HostWords[], PaseoHost[]][] = [
  ["no config: each by its label, else its server id", [], [row("s1", "far"), row("s2")]],
  ["a key that names a server id", [word("studio", "s1")], [row("s1", "far"), row("s2", "near")]],
  ["a key that is a label", [word("far")], [row("s1", "far"), row("s2", "near")]],
  ["a key that is a server id", [word("s2")], [row("s1", "far"), row("s2", "near")]],
  [
    "a config name another host's label takes",
    [word("far", "s2")],
    [row("s1", "far"), row("s2", "off", false)],
  ],
  ["two hosts with one label", [], [row("s1", "far"), row("s2", "far"), row("s3", "s1")]],
  [
    "an entry for a host not listed, and one that fits none",
    [word("gone", "s9"), word("odd")],
    [row("s1", "a")],
  ],
];

test.each(cases)("each listed host's name is the CLI's: %s", async (_, words, rows) => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const ours = scope.run(hostNames, { input: { words, rows } });
  const cli = joinHosts(words, rows).filter((one) => one.listed);
  expect(Object.fromEntries(ours)).toEqual(
    Object.fromEntries(cli.map((one) => [one.serverId, one.name])),
  );
  await scope.close();
});
