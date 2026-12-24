export const leadDuties = "Leads plan, review and accept work. Only registered Mission doers implement, validate and fix it. If a doer is missing or dispatch fails, record the blocker and ask for access. Never take over or use session subagents.";

// The setup file and the plugin share the introduction. The available tools differ.
export const missionIntro = `# Mission

A mission is one piece of work, key \`<project>/<slug>\`, held by one lead. Its road (legs: done, now, next, ask,
cut) and its ledger (streams with checks) are kept by the \`mission\` command.

${leadDuties}`;

export const linkedLeadSkill = `${missionIntro}

Use the mission tools in this session. If the lead rules are missing from your system prompt,
call mission_rules for your mission before you begin. Follow the rules for your assigned checkout.
Read mission_road and mission_ledger when you start or resume. They read the current state from home.`;
