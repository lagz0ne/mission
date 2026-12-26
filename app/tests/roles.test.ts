import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test, onTestFinished } from "vite-plus/test";

import { missionPage } from "@/board/page.server";
import { link, paseoServer } from "@/paseo/bridge.server";
import type { Patch, RoleRow, Role } from "@/paseo/roles-contract";
import { rolesRead, rolesSet } from "@/paseo/roles.server";

import { fakeLink } from "./browser/paseo-side";

const fileText =
  '{"lead":"mia/opus","doer":"codex/gpt","other":{"count":9007199254740993,"ratio":1.234567890123456789e-8},"thinking":"high","doerModes":["auto-review"]}';

const catalogue = ["mia", "codex"].map((provider) => ({
  provider,
  status: "ready",
  modes: ["auto", "plan", "auto-review", "full"].map((id) => ({ id })),
  models: (provider === "mia" ? ["opus", "sonnet", "quick"] : ["gpt", "mini"]).map((id) => ({
    id,
    thinkingOptions: (id === "quick" ? ["medium"] : ["high", "medium"]).map((id) => ({ id })),
  })),
}));

async function world(env: Record<string, string> = {}, agentProfiles: unknown[] = []) {
  const root = mkdtempSync(tmpdir() + "/role-");
  const file = root + "/settings";
  writeFileSync(file, fileText, { mode: 0o600 });
  const dir = root + "/.local/share/mission";
  mkdirSync(dir, { recursive: true });
  const support = (roleDefaults: string[]) =>
    writeFileSync(dir + "/.lead-mcp.json", JSON.stringify({ roleDefaults }));
  const config = { providers: { mia: { extends: "claude" } }, agentProfiles };
  const fake = fakeLink([], false, {
    call: async (method) =>
      method === "getProvidersSnapshot" ? { entries: catalogue } : { config },
  });
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      paseoServer({ url: "ws://test/ws" }),
      missionPage({
        env: { HOME: root, MISSION_CONFIG: file, ...env },
        ledgers: dir,
        host: hostOf({ backend: disk }),
      }),
    ],
    presets: [preset(link, async () => fake.link)],
  }).ready;
  onTestFinished(async () => {
    await scope.close();
    rmSync(root, { recursive: true, force: true });
  });

  const read = () => scope.run(rolesRead, { input: {} });
  const row = async (role: Role) => {
    const found = (await read())?.rows.find((r) => r.role === role);
    if (!found) throw Error("no row for " + role);
    return found;
  };
  const save = ({ role, was }: RoleRow, patch: Patch) =>
    scope.run(rolesSet, { input: { role, was, patch } });
  return { file, support, row, save, read, text: () => readFileSync(file, "utf8") };
}

test("one role saves atomically, keeps exact numbers and refuses a stale edit", async () => {
  const w = await world();
  const lead = await w.row("lead");
  const old = statSync(w.file);
  expect(await w.save(lead, { model: "sonnet", effort: "medium" })).toEqual({ kind: "saved" });
  expect(statSync(w.file).ino).not.toBe(old.ino);
  expect(statSync(w.file).mode).toBe(old.mode);
  expect(w.text()).toContain("9007199254740993");
  expect(w.text()).toContain("1.234567890123456789e-8");

  expect(JSON.parse(w.text())).toEqual({
    ...JSON.parse(fileText),
    lead: "mia/sonnet",
    thinking: "medium",
  });
  expect(await w.save(lead, { mode: "plan" })).toMatchObject({ kind: "refused", changed: true });
  expect(await w.row("reporter")).toMatchObject({ model: "sonnet", effort: "high" });
});

test("an older controller uses real inheritance and cannot save unsupported fields", async () => {
  const w = await world();
  const project = await w.row("reporter");
  const doer = await w.row("doer");
  expect(project).toMatchObject({
    model: "opus",
    mode: "auto",
    fixed: { model: "From mission lead", mode: "From mission lead" },
  });
  expect(doer).toMatchObject({
    model: "gpt",
    effort: "high",
    mode: "auto-review",
    fixed: { effort: "From mission lead" },
  });
  expect((await w.save(doer, { mode: "auto-review" })).kind).toBe("refused");
  expect((await w.save(project, { model: "sonnet" })).kind).toBe("refused");
  expect((await w.save(doer, { effort: "medium" })).kind).toBe("refused");
  expect(w.text()).toBe(fileText);

  expect((await w.save(project, { effort: "medium" })).kind).toBe("saved");
  expect((await w.save(doer, { model: "mini" })).kind).toBe("saved");
  expect(JSON.parse(w.text())).toEqual({
    ...JSON.parse(fileText),
    reporterThinking: "medium",
    doer: "codex/mini",
  });
});

test("a capable controller still requires catalogue choices and the doer cap", async () => {
  const w = await world();
  w.support(["reporter", "reporterMode", "doerThinking", "doerMode"]);
  const doer = await w.row("doer");
  for (const patch of [{ mode: "full" }, { model: "elsewhere" }, { effort: "max" }]) {
    expect((await w.save(doer, patch)).kind).toBe("refused");
  }
  expect(w.text()).toBe(fileText);
  expect((await w.save(doer, { effort: "medium" })).kind).toBe("saved");
  const reporter = await w.row("reporter");
  expect((await w.save(reporter, { model: "sonnet", mode: "plan" })).kind).toBe("saved");
  expect(JSON.parse(w.text())).toEqual({
    ...JSON.parse(fileText),
    doerThinking: "medium",
    reporter: "mia/sonnet",
    reporterMode: "plan",
  });

  w.support([]);
  expect((await w.save(await w.row("doer"), { effort: "high" })).kind).toBe("refused");
});

test("effective environment and profile values cannot be overwritten from the page", async () => {
  const w = await world({
    MISSION_LEAD: "codex/mini",
    MISSION_THINKING: "medium",
    MISSION_MODE: "auto",
    MISSION_REPORTER_THINKING: "medium",
  });
  const lead = await w.row("lead");
  expect(lead).toMatchObject({
    provider: "codex",
    model: "mini",
    effort: "medium",
    mode: "auto-review",
    fixed: {
      model: "Set by environment",
      effort: "Set by environment",
      mode: "Set by environment",
    },
  });
  expect((await w.save(lead, { model: "gpt" })).kind).toBe("refused");
  expect((await w.save(await w.row("reporter"), { effort: "high" })).kind).toBe("refused");
  expect(w.text()).toBe(fileText);

  const other = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus", thinkingOptionId: "medium" },
  ]);
  expect((await other.save(await other.row("lead"), { effort: "high" })).kind).toBe("refused");
});

test("no write when the role file is unreadable or missing", async () => {
  const w = await world();
  const lead = await w.row("lead");
  writeFileSync(w.file, "{");
  expect(await w.read()).toBeNull();
  expect((await w.save(lead, { mode: "plan" })).kind).toBe("refused");
  expect(w.text()).toBe("{");

  rmSync(w.file);
  expect((await w.save(lead, { mode: "plan" })).kind).toBe("refused");
  expect(() => w.text()).toThrow();
});

test("a model with different effort levels needs a compatible choice in the same save", async () => {
  const w = await world();
  const lead = await w.row("lead");
  expect((await w.save(lead, { model: "quick" })).kind).toBe("refused");
  expect(w.text()).toBe(fileText);

  writeFileSync(w.file, fileText.replace("{", '{"reporterThinking":"medium",'));
  expect((await w.save(await w.row("lead"), { model: "quick", effort: "medium" })).kind).toBe(
    "saved",
  );
});

test("changing a lead preserves the inherited doer engine and refuses an incompatible project manager", async () => {
  const w = await world();
  const before = JSON.stringify({ lead: "mia/opus", thinking: "high" });
  writeFileSync(w.file, before);
  const lead = await w.row("lead");
  expect(await w.save(lead, { model: "quick", effort: "medium" })).toMatchObject({
    kind: "refused",
    why: expect.stringContaining("Project manager"),
  });
  expect(w.text()).toBe(before);

  expect((await w.save(lead, { model: "sonnet" })).kind).toBe("saved");
  expect(JSON.parse(w.text())).toEqual({ lead: "mia/sonnet", thinking: "high", doer: "mia/opus" });
});

test("a model change writes the doer's old engine even when the lead was provider-only", async () => {
  const w = await world();
  writeFileSync(w.file, JSON.stringify({ lead: "mia" }));
  expect((await w.save(await w.row("lead"), { model: "sonnet" })).kind).toBe("saved");
  expect(JSON.parse(w.text()).doer).toBe("mia");
});

test("a shared effort cannot leave the doer unable to start", async () => {
  const w = await world();
  const before = JSON.stringify({ lead: "mia/opus", doer: "mia/quick", thinking: "medium" });
  writeFileSync(w.file, before);
  expect(await w.save(await w.row("lead"), { effort: "high" })).toMatchObject({
    kind: "refused",
    why: expect.stringContaining("Doer"),
  });
  expect(w.text()).toBe(before);
});

test("a stale lead form cannot change a role that began inheriting meanwhile", async () => {
  const w = await world();
  w.support(["reporterMode"]);
  const lead = await w.row("lead");

  w.support([]);
  expect(await w.save(lead, { mode: "plan" })).toMatchObject({ kind: "refused", changed: true });
  expect(w.text()).toBe(fileText);
});

test("a rolling profile that pins effort prevents a silently ignored edit", async () => {
  const w = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus" },
    { provider: "codex", id: "mission-codex", model: "gpt", thinkingOptionId: "high" },
  ]);
  const before = JSON.stringify({ lead: "mia", rotation: { accounts: ["codex"] } });
  writeFileSync(w.file, before);
  expect((await w.save(await w.row("lead"), { effort: "medium" })).kind).toBe("refused");
  expect(w.text()).toBe(before);
});

test("rolling starts use only the accounts that can be picked", async () => {
  const w = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus" },
    { provider: "codex", id: "mission-codex", model: "gpt" },
  ]);
  writeFileSync(w.file, JSON.stringify({ lead: "mia", rotation: { accounts: ["codex"] } }));
  const lead = await w.row("lead");
  expect((await w.save(lead, { model: "mini" })).kind).toBe("saved");
  expect(JSON.parse(w.text()).lead).toBe("mia/mini");
});

test("a controller with separate fields keeps the other starts unchanged", async () => {
  const w = await world();
  w.support(["reporter", "reporterMode", "doerThinking"]);
  writeFileSync(w.file, JSON.stringify({ lead: "codex/gpt", mode: "auto" }));
  const lead = await w.row("lead");

  expect((await w.save(lead, { model: "mini", mode: "full", effort: "medium" })).kind).toBe(
    "saved",
  );
  expect(JSON.parse(w.text())).toMatchObject({
    reporter: "codex/gpt",
    reporterMode: "auto",
    doer: "codex/gpt",
    doerThinking: "high",
  });
  expect(await w.row("reporter")).toMatchObject({ model: "gpt", mode: "auto-review" });
});

test("a rolling pin on just one account still prevents saving shared effort", async () => {
  const w = await world({}, [
    { provider: "mia", id: "mission-mia", model: "opus" },
    { provider: "codex", id: "mission-codex", model: "gpt", thinkingOptionId: "high" },
  ]);
  const before = JSON.stringify({ lead: "mia", rotation: { accounts: ["mia", "codex"] } });
  writeFileSync(w.file, before);

  expect((await w.save(await w.row("lead"), { effort: "medium" })).kind).toBe("refused");
  expect(w.text()).toBe(before);
});
