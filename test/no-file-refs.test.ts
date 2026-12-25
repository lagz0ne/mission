import { expect, test } from "bun:test";
import { createScope } from "@tinkered/core";
import { SKILL_TEXT } from "../bin/setup-lib.ts";
import { INSTRUCTIONS, toolList } from "../cmds/mcp.ts";
import { compactText } from "../server/core/hooks.ts";
import { AGENT_USAGE, rulesLead, rulesReporter, USAGE } from "../server/core/texts.ts";
import { TOOLS as pluginTools } from "../server/tools.ts";
import { DOER_TOOLS } from "../server/lead-mcp.ts";
import { AGENT_USAGE as appAgentUsage, rulesLead as appLead, rulesReporter as appReporter, USAGE as appUsage } from "../src/mission/texts.ts";
import { DOER_ROLE } from "../shared/doer-brief.ts";
import { HTTP_TOOLS, LINK_TOOLS } from "../shared/lead-tools.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";

const tracking = /\bclaims?\b|mission[ _](?:who|free)\b/i;
test("generated lead, reporter, doer, setup, MCP and compact guidance stays free of file tracking", async () => {
  const live = createScope({});
  await live.ready;
  try {
    const input = { p: "p", s: "s", id: "a", dir: "/p", hd: "/p", wt: "/wt", br: "m-s", mail: 5 };
    const lead = await live.run(appLead, { input });
    expect(lead).toBe(rulesLead(input));
    expect(lead).toContain("git rebase origin/main");
    const reporter = await live.run(appReporter, { input: { ...input, s: "reporter" } });
    expect(reporter).toBe(rulesReporter({ ...input, s: "reporter" }));
    const compact = await compactText("p", "s", ([cmd]) => {
      expect(["road", "ledger", "rules", "pin"]).toContain(cmd);
      return { code: 0, stdout: cmd === "rules" ? lead : cmd! };
    });
    expect(compact).toContain("mission ledger");
    for (const text of [compact, lead, reporter, DOER_ROLE, linkedLeadSkill, SKILL_TEXT, INSTRUCTIONS]) expect(text).not.toMatch(tracking);
  } finally { await live.close(); }
});
test("all agent catalogs omit file tools, while both human CLIs still advertise them", () => {
  for (const usage of [AGENT_USAGE, appAgentUsage]) {
    expect(usage).toContain("mission road");
    expect(usage).not.toMatch(tracking);
  }
  for (const tools of [pluginTools.map(t => t.command), toolList, HTTP_TOOLS, LINK_TOOLS, DOER_TOOLS]) {
    const names = tools.map(t => typeof t === "string" ? t : t.name);
    expect(names).toContain("leg");
    for (const name of ["claim", "free", "who"]) expect(names).not.toContain(name);
    expect(JSON.stringify(tools)).not.toMatch(tracking);
  }
  for (const usage of [USAGE, appUsage]) {
    expect(usage).toContain("mission claim|free");
    expect(usage).toContain("mission who");
  }
});
