// Scratch-only Codex discovery. Both checkouts share project markers but have different personal ones.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function skill(root: string, name: string) {
  const dir = join(root, "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Scratch discovery marker\n---\nScratch only.\n`);
}

// checkout: the checkout of each host, which the human's personal config trusts.
export function codexFixture(executable: string, node: string, base: string, checkout: (host: string) => string = (host) => join(base, "ws", host)) {
  const hooks = (word: string) => JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo " + word + " >> " + join(base, "codex-hooks.log") }] }] } }) + "\n";
  const tag = crypto.randomUUID().slice(0, 12);
  const project = ["repo-rules-" + tag, "repo-skill-" + tag] as const;
  const personal = (host: string) => ["user-rules", "user-config", "user-skill", "codex-skill"].map(key => `${key}-${host}-${tag}`);
  const ancestor = ["ancestor-rules-" + tag, "ancestor-skill-" + tag] as const;
  const markers = [...project, ...personal("home"), ...personal("b"), ...ancestor];
  return {
    base,
    privateMarkers: [...personal("home"), ...personal("b"), ...ancestor],
    match(input: string) { return markers.filter(marker => input.includes(marker)); },
    verifyHandoff(found: unknown) {
      if (!Array.isArray(found) || found.some(value => !project.includes(value))) throw new Error("unexpected markers in the return handoff");
    },
    // A UserPromptSubmit hook appends one word to this log each turn: the checkout's and the personal one.
    hookLog: join(base, "codex-hooks.log"),
    seed(dir: string) {
      writeFileSync(join(dir, "AGENTS.md"), project[0]);
      mkdirSync(join(dir, ".codex"), { recursive: true });
      writeFileSync(join(dir, ".codex", "hooks.json"), hooks("project"));
      skill(join(dir, ".agents"), project[1]);
      const parent = join(base, "ws");
      skill(join(parent, ".agents"), ancestor[1]);
      writeFileSync(join(parent, "AGENTS.md"), ancestor[0]);
    },
    provider(host: string, home: string, daemon: string) {
      const codex = join(home, ".codex");
      const [rules, config, userSkill, codexSkill] = personal(host);
      skill(join(home, ".agents"), userSkill);
      skill(codex, codexSkill);
      writeFileSync(join(codex, "AGENTS.md"), rules);
      // The human trusted the checkout in personal config, so an ordinary Codex runs its project hooks.
      writeFileSync(join(codex, "config.toml"), `developer_instructions = "${config}"\n[projects."${checkout(host)}"]\ntrust_level = "trusted"\n`);
      writeFileSync(join(codex, "hooks.json"), hooks("personal"));
      // The npm Codex launcher uses env node. Supply just that runtime in the scratch provider PATH.
      const bin = join(daemon, "lead-homes", "bin");
      mkdirSync(bin, { recursive: true, mode: 0o700 });
      symlinkSync(node, join(bin, "node"));
      return { args: [JSON.stringify({ executable, base, host, markers })], env: { CODEX_HOME: codex } };
    },
    verify(label: string, found: unknown, control?: string) {
      const expected = control ? [...project, ...personal(control)] : project;
      if (Array.isArray(found) && ancestor.some(marker => found.includes(marker))) throw new Error(label + " read markers above the checkout");
      if (JSON.stringify(found) !== JSON.stringify(expected)) {
        const names = (v: unknown) => JSON.stringify(v).split("-" + tag).join("");
        throw new Error(label + " unexpected Codex prompt markers: found " + names(found) + ", expected " + names(expected));
      }
      return label + " Codex prompt excluded parent markers, kept both project markers and " + (control ? "all four personal markers" : "no personal markers");
    },
  };
}
