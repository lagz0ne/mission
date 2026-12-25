import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { paseoLink } from "@repo/cmds/link.ts";
import { loadConfig } from "@repo/server/core/config.ts";
import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { mission } from "@repo/src/mission/index.ts";
import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

// What `mission` prints for a report, from the command itself: `mission road` and `mission board` run in a scope of
// their own over made-up ledgers in a temp folder and a made-up Paseo. No copied sample: a change of the printer changes
// this text (tests/report-drift.test.ts).

/** The time each run prints. */
const now = Date.parse("2026-12-25T05:00:00Z");

/** A time `minutes` before it, as a ledger holds it. */
const ago = (minutes) => new Date(now - minutes * 60_000).toISOString().replace(".000Z", "Z");

/** An agent's own files: the command reads its context from them. */
const agentFiles = ({ id, k }) => {
  const usage = { input_tokens: k * 1000 };
  const said = { type: "assistant", message: { model: "m", usage } };
  return {
    [`.paseo/agents/a/${id}.json`]: JSON.stringify({ id, persistence: { sessionId: `s-${id}` } }),
    [`.claude/projects/p/s-${id}.jsonl`]: JSON.stringify(said) + "\n",
  };
};

/** A mission's ledger, as its file holds it. */
const ledgerText = (lines) =>
  lines
    .map(({ min, ...line }) => JSON.stringify({ t: ago(min), by: "lead", ...line }) + "\n")
    .join("");

/** Puts a file in the temp home, written `min` minutes ago. */
const put = (home, path, text, min = 0) => {
  const at = now / 1000 - min * 60;
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
  utimesSync(join(home, path), at, at);
};

/** A mission's files on its agents: who has a place, its reviewer's place, and what the controller saw last. */
const crewFiles = ({ crews = {} }) =>
  Object.entries(crews).map(([key, { places, reviewer, seen }]) => {
    const [project, slug] = key.split("/");
    const text = (more) => JSON.stringify({ version: 1, mission: key, ...more }) + "\n";
    return {
      [`ledgers/${project}/.${slug}.crew`]: text({ places }),
      [`ledgers/${project}/.${slug}.strays`]: text(seen),
      ...(reviewer && { [`ledgers/${project}/.${slug}.reviewer`]: text({ places: reviewer }) }),
    };
  });

/** Puts a made-up world into a temp home. */
const settle = (home, { ledgers, names = {}, waits, agents = [], cards = {}, ...world }) => {
  const projects = [...new Set(Object.keys(ledgers).map((key) => key.split("/")[0]))];
  const files = {
    "config.json": JSON.stringify({
      projects: Object.fromEntries(projects.map((one) => [one, join(home, "work", one)])),
      ledgerDir: join(home, "ledgers"),
    }),
    "ledgers/names.json": JSON.stringify(names),
    ...(waits && { "ledgers/.account-waits.json": JSON.stringify(waits) }),
    ...Object.assign({}, ...agents.map(agentFiles), ...crewFiles(world)),
    ...Object.fromEntries(
      Object.entries(ledgers).map(([key, lines]) => [`ledgers/${key}.jsonl`, ledgerText(lines)]),
    ),
  };
  for (const project of projects) mkdirSync(join(home, "work", project), { recursive: true });
  for (const [path, text] of Object.entries(files)) put(home, path, text);
  for (const [path, min] of Object.entries(cards)) {
    const [project, name] = path.split("/");
    put(home, `ledgers/_reporter/${project}/decisions/${name}.md`, "# A card\n", min);
  }
};

/** Runs `mission <argv>` over a made-up world, and gives what it printed. */
export async function printed(world, ...argv) {
  const home = mkdtempSync(join(tmpdir(), "report-"));
  settle(home, world);

  const said = { out: "", err: "" };
  const host = resource({
    label: "test.report.host",
    depends: { disk },
    factory: ({ disk }) => ({
      ...disk,
      out: (text) => void (said.out += text),
      say: (line) => void (said.out += line + "\n"),
      err: (text) => void (said.err += text),
    }),
  });
  const agents = (world.agents ?? []).map(({ id, key, role, status }) => {
    const [project, slug] = key.split("/");
    return { id, status, labels: { role, project, mission: slug, gen: "1" }, createdAt: ago(600) };
  });
  const port = { agents: async () => structuredClone(agents) };
  const paseo = resource({
    label: "test.report.paseo",
    factory: () => ({ open: async () => ({ port, close: async () => undefined }) }),
  });
  const app = mission({
    cfg: {
      ...loadConfig({ HOME: home, MISSION_CONFIG: join(home, "config.json") }),
      cacheDir: join(home, "cache"),
    },
    host: hostOf({ backend: host }),
    paseo: paseoLink({ opener: paseo }),
  });
  const live = await createScope({
    clock: makeTestClock({ now }),
    capsules: [exits({ file: process.env.TINKER_EXITS }), app],
  }).ready;
  const code = await live.run(app.main, {
    input: { argv, agentId: "", taskActor: "", cwd: home, tty: true },
  });
  await live.close();
  rmSync(home, { recursive: true, force: true });
  if (code !== 0 || said.err) throw new Error(`mission ${argv.join(" ")}: ${code} ${said.err}`);
  return said.out;
}
