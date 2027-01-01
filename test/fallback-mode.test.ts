// A lead or a chat that goes to an account of the other kind gets no more rights than its mode word gave. Codex with no
// mode has no sandbox of Mission's: its home's config decides, which can be full access with no question.
import { expect, test } from "bun:test";

import { doerMode, startMode } from "../shared/provider-mode.ts";

const port = { providerBases: async () => ({ spare: "codex", work: "claude" }) };
const MODES = ["auto", "auto-review", "read-only", "plan", "default", "acceptEdits", "bypassPermissions", "full-access"];
const said = async (provider: string, mode: string, fallback: boolean, other: boolean, on: typeof port | object = port): Promise<string> =>
  startMode(on, "", provider, mode, fallback, other).then((m) => m ?? "none", () => "refused");
const row = async (provider: string, fallback: boolean, other: boolean): Promise<Record<string, string>> =>
  Object.fromEntries(await Promise.all(MODES.map(async (m) => [m, await said(provider, m, fallback, other)] as const)));

const ON_CODEX = { auto: "auto-review", "auto-review": "auto-review", "read-only": "read-only", plan: "refused", default: "refused", acceptEdits: "refused", bypassPermissions: "full-access", "full-access": "full-access" };

test("to Codex, by a fallback or for its model: a mode with no more rights, or a refusal, never none", async () => {
  for (const provider of ["codex", "spare", "spare/gpt"]) for (const [fallback, other] of [[true, false], [false, true]] as const)
    expect([provider, fallback, await row(provider, fallback, other)]).toEqual([provider, fallback, ON_CODEX]);
  expect(startMode(port, "", "spare", "plan", true)).rejects.toThrow("mode plan has no equal or narrower mode on Codex (spare): not started");
});

test("to Claude: a fallback asks before it acts, plan stays plan; for a model the word is Claude's", async () => {
  expect(await row("work", true, false)).toEqual({ auto: "none", "auto-review": "none", "read-only": "plan", plan: "plan", default: "none", acceptEdits: "none", bypassPermissions: "none", "full-access": "none" });
  expect(await row("work", false, true)).toEqual({ auto: "auto", "auto-review": "auto", "read-only": "plan", plan: "plan", default: "default", acceptEdits: "acceptEdits", bypassPermissions: "bypassPermissions", "full-access": "bypassPermissions" });
});

test("an account whose kind does not read gets no mode here (the gate refuses the change to it); one that is neither keeps its own defaults", async () => {
  const lost = { providerBases: async () => { throw new Error("no answer"); } };
  for (const on of [lost, {}]) expect([await said("spare", "auto", true, false, on), await said("spare", "auto", false, true, on)]).toEqual(["none", "auto"]);
  expect(await said("pi", "auto", true, false)).toBe("none");
});

test("a start that is no fallback sends the mode as given, as before", async () => {
  expect(await row("work", false, false)).toEqual(Object.fromEntries(MODES.map((m) => [m, m])));
  expect(await row("spare", false, false)).toEqual({ ...Object.fromEntries(MODES.map((m) => [m, m])), auto: "auto-review" });
});

test("a doer's start always sends a mode of the cap, never none", async () => {
  for (const firstMode of MODES) {
    const got = await doerMode(port, "", { provider: "spare", firstMode, cap: MODES, key: "p/s" }, (line) => { throw new Error(line); });
    expect(got).toBe(firstMode === "auto" ? "auto-review" : firstMode);
  }
});
